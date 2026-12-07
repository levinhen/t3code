// Pairs with a T3 server through a one-time link and keeps a DPoP-bound session that renews itself.
const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";
const BOOTSTRAP_TOKEN_TYPE = "urn:t3:params:oauth:token-type:environment-bootstrap";
/** The extension only hosts preview tabs, so it asks for nothing else. */
const SCOPE = "preview:operate";
// Access tokens last an hour; an expired one still renews while the session lives (30 days,
// extended by each renewal), so renewing near expiry keeps the extension paired.
const RENEW_BEFORE_MS = 5 * 60 * 1000;
const AUTH_KEY = "auth";

export interface StoredAuth {
  readonly origin: string;
  readonly accessToken: string;
  readonly expiresAt: number;
}

export class AuthRejectedError extends Error {}

export function parsePairingLink(text: string): { origin: string; credential: string } | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const credential =
    new URLSearchParams(url.hash.slice(1)).get("token")?.trim() ||
    url.searchParams.get("token")?.trim();
  if (!credential) return null;
  // Links from the hosted app name the backend in `host`.
  const host = url.searchParams.get("host")?.trim();
  try {
    return { origin: host ? new URL(host).origin : url.origin, credential };
  } catch {
    return null;
  }
}

export const loadAuth = async (): Promise<StoredAuth | null> =>
  ((await chrome.storage.local.get(AUTH_KEY))[AUTH_KEY] as StoredAuth | undefined) ?? null;

export const clearAuth = () => chrome.storage.local.remove(AUTH_KEY);

const encoder = new TextEncoder();
const base64Url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const encodeSegment = (value: unknown) => base64Url(encoder.encode(JSON.stringify(value)));

function openKeyStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("t3-chrome", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function keyStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const database = await openKeyStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(database.transaction("keys", mode).objectStore("keys"));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

/** The private key cannot leave this browser; a copied token is useless without it. */
async function proofKey(): Promise<CryptoKeyPair> {
  const existing = await keyStore<CryptoKeyPair | undefined>("readonly", (store) =>
    store.get("dpop"),
  );
  if (existing) return existing;
  const created = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  await keyStore("readwrite", (store) => store.put(created, "dpop"));
  return created;
}

const resetProofKey = () => keyStore("readwrite", (store) => store.delete("dpop"));

async function proof(method: string, url: string, accessToken?: string): Promise<string> {
  const { privateKey, publicKey } = await proofKey();
  const jwk = await crypto.subtle.exportKey("jwk", publicKey);
  const target = new URL(url);
  target.hash = "";
  target.search = "";
  const header = encodeSegment({
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
  });
  const payload = encodeSegment({
    htm: method,
    htu: target.toString(),
    jti: crypto.randomUUID(),
    iat: Math.floor(Date.now() / 1000),
    ...(accessToken
      ? { ath: base64Url(await crypto.subtle.digest("SHA-256", encoder.encode(accessToken))) }
      : {}),
  });
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encoder.encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64Url(signature)}`;
}

async function exchange(
  origin: string,
  subjectToken: string,
  subjectType: string,
  fields: Record<string, string>,
) {
  const url = `${origin}/oauth/token`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      dpop: await proof("POST", url),
    },
    body: new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT,
      subject_token: subjectToken,
      subject_token_type: subjectType,
      requested_token_type: ACCESS_TOKEN_TYPE,
      ...fields,
    }),
  });
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new AuthRejectedError(`The T3 server refused the extension (${response.status}).`);
  }
  if (!response.ok) throw new Error(`The T3 server answered ${response.status}.`);
  const body = (await response.json()) as { access_token: string; expires_in: number };
  const auth: StoredAuth = {
    origin,
    accessToken: body.access_token,
    expiresAt: Date.now() + body.expires_in * 1000,
  };
  await chrome.storage.local.set({ [AUTH_KEY]: auth });
  return auth;
}

export async function pair(origin: string, credential: string): Promise<StoredAuth> {
  // A new pairing gets a new key, so an older session's token can never be replayed with it.
  await resetProofKey();
  return exchange(origin, credential, BOOTSTRAP_TOKEN_TYPE, {
    scope: SCOPE,
    client_label: "Chrome extension",
    client_device_type: "desktop",
  });
}

export async function renewIfDue(auth: StoredAuth): Promise<StoredAuth> {
  if (auth.expiresAt - Date.now() > RENEW_BEFORE_MS) return auth;
  // A renewal keeps the session's scope; naming one is an error.
  return exchange(auth.origin, auth.accessToken, ACCESS_TOKEN_TYPE, {});
}

export async function mintSocketUrl(auth: StoredAuth, path: string): Promise<string> {
  const url = `${auth.origin}/api/auth/websocket-ticket/media`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `DPoP ${auth.accessToken}`,
      dpop: await proof("POST", url, auth.accessToken),
    },
  });
  if (response.status === 401 || response.status === 403) {
    throw new AuthRejectedError("The T3 server no longer accepts this extension. Pair it again.");
  }
  if (!response.ok) throw new Error(`The T3 server answered ${response.status}.`);
  const { ticket } = (await response.json()) as { ticket: string };
  const socket = new URL(path, auth.origin);
  socket.protocol = socket.protocol === "https:" ? "wss:" : "ws:";
  socket.searchParams.set("wsTicket", ticket);
  return socket.toString();
}

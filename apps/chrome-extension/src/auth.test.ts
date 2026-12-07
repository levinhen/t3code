import { describe, expect, it } from "vite-plus/test";

import { parsePairingLink } from "./auth.ts";

describe("parsePairingLink", () => {
  it("reads the token from the hash of a server's pairing link", () => {
    expect(parsePairingLink(" http://127.0.0.1:3773/pair#token=abc ")).toEqual({
      origin: "http://127.0.0.1:3773",
      credential: "abc",
    });
  });

  it("reads a query token and the backend a hosted link names", () => {
    expect(
      parsePairingLink("https://app.t3.codes/pair?host=https%3A%2F%2Fbox.example.ts.net&token=xyz"),
    ).toEqual({ origin: "https://box.example.ts.net", credential: "xyz" });
  });

  it("rejects text that is not a pairing link", () => {
    expect(parsePairingLink("abc")).toBeNull();
    expect(parsePairingLink("http://127.0.0.1:3773/pair")).toBeNull();
    expect(parsePairingLink("chrome://extensions#token=abc")).toBeNull();
  });
});

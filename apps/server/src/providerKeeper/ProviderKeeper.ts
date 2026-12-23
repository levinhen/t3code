// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - sockets and the keeper process implement the spawner boundary, as in ProcessLauncher.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStringDecoder from "node:string_decoder";
import * as NodeURL from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import {
  holdProcessGroup,
  releaseProcessGroup,
  signalProcessGroup,
} from "@t3tools/provider-core/server/processGroup";
import * as ProcessKeeper from "@t3tools/provider-core/server/ProcessKeeper";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as RestartLog from "../observability/RestartLog.ts";
import {
  type HandoffLaunch,
  type HandoffProtocol,
  type HandoffShim,
  handoffProtocols,
} from "./handoffProtocol.ts";
import {
  KEEPER_PROTOCOL_VERSION,
  type KeeperAttach,
  type KeeperFd,
  type KeeperReply,
  type KeeperRequest,
} from "./keeperWorker.ts";

// Carries keeper inputs through the native spawner, which only passes command, args and options.
// It never reaches the agent.
const SPAWN_ENV_KEY = "__T3_KEEPER_SPAWN";
const HOT_SWAP_FILE = "hot-swap";
const MCP_CREDENTIALS_FILE = "mcp-credentials.json";
const CONNECT_ATTEMPTS = 100;
const CONNECT_RETRY_MS = 50;
const REQUEST_TIMEOUT_MS = 10_000;
/** As long as the keeper gives an agent it stops. */
const STOP_GRACE_MS = 2_000;
// macOS sun_path holds 104 bytes; deep worktree state dirs would not fit.
const MAX_SOCKET_PATH = 100;

const keeperDirectory = (stateDir: string) => NodePath.join(stateDir, "provider-keeper");

export const keeperSocketPath = (stateDir: string) => {
  const name = `keeper-v${KEEPER_PROTOCOL_VERSION}.sock`;
  const inState = NodePath.join(keeperDirectory(stateDir), name);
  if (Buffer.byteLength(inState) <= MAX_SOCKET_PATH) return inState;
  const hash = NodeCrypto.createHash("sha256").update(stateDir).digest("hex").slice(0, 16);
  const inTmp = NodePath.join(NodeOS.tmpdir(), `t3-keeper-${hash}-${name}`);
  if (Buffer.byteLength(inTmp) <= MAX_SOCKET_PATH) return inTmp;
  return NodePath.join("/tmp", `t3-k-${hash}-${KEEPER_PROTOCOL_VERSION}.sock`);
};

const hotSwapRequestPath = (stateDir: string) =>
  NodePath.join(keeperDirectory(stateDir), HOT_SWAP_FILE);

export const mcpCredentialsPath = (stateDir: string) =>
  NodePath.join(keeperDirectory(stateDir), MCP_CREDENTIALS_FILE);

const connectSocket = (socketPath: string) =>
  new Promise<NodeNet.Socket>((resolve, reject) => {
    const socket = NodeNet.connect(socketPath);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

type KeeperResponse = Exclude<KeeperReply, { readonly t: "exit" }>;
type WithoutRid<T> = T extends { readonly rid: number } ? Omit<T, "rid"> : never;

class KeeperConnection {
  private nextRid = 0;
  private readonly waiting = new Map<number, (reply: KeeperResponse) => void>();
  private readonly earlyExits = new Map<string, Extract<KeeperReply, { t: "exit" }>>();
  readonly children = new Map<string, KeptChild>();
  readonly socket: NodeNet.Socket;
  readonly socketPath: string;
  closed = false;

  constructor(socket: NodeNet.Socket, socketPath: string) {
    this.socket = socket;
    this.socketPath = socketPath;
    let pending = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      pending += chunk;
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.length > 0) this.onReply(JSON.parse(line) as KeeperReply);
        newline = pending.indexOf("\n");
      }
    });
    socket.on("error", () => {});
    socket.once("close", () => this.onClose());
    socket.unref();
  }

  request(request: WithoutRid<Exclude<KeeperRequest, { readonly t: "signal" }>>) {
    return new Promise<KeeperResponse>((resolve) => {
      if (this.closed) {
        resolve({ t: "error", rid: -1, error: { message: "The provider keeper is gone." } });
        return;
      }
      const rid = ++this.nextRid;
      const timer = setTimeout(() => {
        this.waiting.delete(rid);
        resolve({ t: "error", rid, error: { message: "The provider keeper did not answer." } });
      }, REQUEST_TIMEOUT_MS);
      timer.unref();
      this.waiting.set(rid, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.socket.write(`${JSON.stringify({ ...request, rid })}\n`);
    });
  }

  send(request: Extract<KeeperRequest, { readonly t: "signal" }>) {
    if (!this.closed) this.socket.write(`${JSON.stringify(request)}\n`);
  }

  register(child: KeptChild, id: string) {
    this.children.set(id, child);
    const exit = this.earlyExits.get(id);
    this.earlyExits.delete(id);
    if (exit !== undefined) child.onExit(exit.code, exit.signal);
  }

  private onReply(reply: KeeperReply) {
    if (reply.t === "exit") {
      const child = this.children.get(reply.id);
      if (child === undefined) this.earlyExits.set(reply.id, reply);
      else child.onExit(reply.code, reply.signal);
      return;
    }
    const resolve = this.waiting.get(reply.rid);
    this.waiting.delete(reply.rid);
    resolve?.(reply);
  }

  private onClose() {
    this.closed = true;
    for (const resolve of this.waiting.values()) {
      resolve({ t: "error", rid: -1, error: { message: "The provider keeper is gone." } });
    }
    this.waiting.clear();
    for (const child of this.children.values()) child.onKeeperLost();
  }
}

/** An agent that runs in the keeper, presented to the native spawner as a Node ChildProcess. */
class KeptChild
  extends NodeEvents.EventEmitter
  implements NodeChildProcessSpawner.SpawnedChildProcess, ProcessKeeper.ProcessKeeperChildProcess
{
  pid: number | undefined;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin: NodeStream.Writable;
  readonly stdout: NodeStream.Readable;
  readonly stderr: NodeStream.Readable;
  readonly stdio: Array<NodeStream.Readable | NodeStream.Writable | null>;
  readonly started: Promise<void>;
  id: string | undefined;
  shim: HandoffShim;
  adopted = false;
  /** Set when the keeper held an agent for this session that cannot serve this server. */
  takeoverRefused: string | undefined;
  /** Stops all traffic while a hold is being negotiated. */
  frozen = false;
  /** Handed to the next server: this one only sees it exit. */
  held = false;
  exited = false;
  /** Bytes written to the keeper's stdin connection. */
  stdinBytes = 0;
  /** Absolute offset of the first agent byte not yet consumed. */
  stdoutPosition = 0;
  private ready = false;
  private pendingKill: NodeJS.Signals | undefined;
  private resolveStarted!: () => void;
  private readonly sockets: Array<NodeNet.Socket | undefined> = [];
  private preStartClientLines: Array<string> = [];
  private agentWrites: Array<string> = [];
  private frozenOutput: Array<Buffer> = [];
  private stdoutPending: Buffer = Buffer.alloc(0);
  private readonly clientDecoder = new NodeStringDecoder.StringDecoder("utf8");
  private clientPending = "";
  private readonly ended = { stdout: false, stderr: false };

  readonly connection: KeeperConnection;
  readonly spawn: KeptSpawn;
  private readonly protocol: HandoffProtocol;

  constructor(connection: KeeperConnection, spawn: KeptSpawn, protocol: HandoffProtocol) {
    super();
    this.setMaxListeners(0);
    this.connection = connection;
    this.spawn = spawn;
    this.protocol = protocol;
    this.started = new Promise<void>((resolve) => {
      this.resolveStarted = resolve;
    });
    this.shim = protocol.make(this.shimInput());
    this.stdout = new NodeStream.Readable({ read: () => this.sockets[1]?.resume() });
    this.stderr = new NodeStream.Readable({ read: () => this.sockets[2]?.resume() });
    this.stdin = new NodeStream.Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        this.clientPending += this.clientDecoder.write(chunk);
        let newline = this.clientPending.indexOf("\n");
        while (newline !== -1) {
          const line = this.clientPending.slice(0, newline);
          this.clientPending = this.clientPending.slice(newline + 1);
          if (this.held) this.refuse(line);
          else if (!this.ready) this.preStartClientLines.push(line);
          else this.route(this.shim.fromClient(line));
          newline = this.clientPending.indexOf("\n");
        }
        const socket = this.sockets[0];
        if (
          socket === undefined ||
          socket.destroyed ||
          this.frozen ||
          this.exited ||
          !socket.writableNeedDrain
        ) {
          callback();
          return;
        }
        let called = false;
        const done = () => {
          if (called) return;
          called = true;
          callback();
        };
        socket.once("drain", done);
        socket.once("close", done);
      },
      final: (callback) => {
        if (this.held) setImmediate(() => this.emulateExit("SIGTERM"));
        else this.sockets[0]?.end();
        callback();
      },
    });
    this.stdin.on("error", () => {});
    this.stdio = [this.stdin, this.stdout, this.stderr];
  }

  start(input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly options: NodeChildProcess.SpawnOptions;
  }) {
    const cwd = typeof input.options.cwd === "string" ? input.options.cwd : process.cwd();
    const launch: HandoffLaunch = { command: input.command, args: input.args, cwd };
    const run = async () => {
      let reply: KeeperResponse | undefined;
      if (this.spawn.sessionKey !== undefined) {
        const key = keeperKey(this.spawn.protocol, this.spawn.sessionKey);
        const held = await this.heldAgent(key);
        reply = await this.connection.request({
          t: "adopt",
          key,
          command: input.command,
          args: input.args,
          cwd,
          ...(this.protocol.matchArgs === false ? { matchArgs: false } : {}),
        });
        if (reply.t === "none" && held !== undefined) {
          this.takeoverRefused = held === "running" ? "launch-changed" : "exited";
        }
        if (reply.t === "adopted" && !this.takeOver(reply, launch)) {
          this.connection.send({ t: "signal", id: reply.id, signal: "SIGKILL" });
          reply = undefined;
        }
      }
      if (reply === undefined || reply.t !== "adopted") {
        this.shim = this.protocol.make({ ...this.shimInput(), launch });
        const env = { ...(input.options.env ?? process.env) };
        reply = await this.connection.request({
          t: "spawn",
          command: input.command,
          args: input.args,
          cwd,
          env,
          ...(typeof input.options.shell === "boolean" || typeof input.options.shell === "string"
            ? { shell: input.options.shell }
            : {}),
        });
      }
      if (reply.t === "error") {
        this.emit("error", Object.assign(new Error(reply.error.message), reply.error));
        return;
      }
      if (reply.t !== "spawned" && reply.t !== "adopted") {
        this.emit("error", new Error("The provider keeper gave an unexpected answer."));
        return;
      }
      if (reply.t === "adopted") {
        releaseProcessGroup(reply.pid);
        this.adopted = true;
        this.stdoutPosition = reply.stdoutOffset;
      }
      this.id = reply.id;
      this.pid = reply.pid;
      this.connection.register(this, reply.id);
      if (this.pendingKill !== undefined) {
        this.connection.send({ t: "signal", id: reply.id, signal: this.pendingKill });
      }
      const [stdin, stdout, stderr] = await Promise.all([
        this.attach(0),
        this.attach(1, this.stdoutPosition),
        this.attach(2, this.adopted ? undefined : 0),
      ]);
      this.wire(stdin, stdout, stderr);
      this.emit("spawn");
    };
    run()
      .catch((cause: unknown) => {
        if (this.id !== undefined)
          this.connection.send({ t: "signal", id: this.id, signal: "SIGKILL" });
        this.emit("error", cause instanceof Error ? cause : new Error(String(cause)));
      })
      .finally(() => this.resolveStarted());
  }

  private shimInput() {
    return {
      threadId: this.spawn.threadId,
      sessionKey: this.spawn.sessionKey,
      handOffIdle: this.spawn.handOffIdle,
    };
  }

  /**
   * The agent the keeper holds for `key`. Its answer to an adopt does not tell a session it never
   * held from one it stopped because the agent had exited or would now be launched differently.
   */
  private async heldAgent(key: string): Promise<"running" | "exited" | undefined> {
    const reply = await this.connection.request({ t: "list" });
    if (reply.t !== "list") return undefined;
    const held = reply.processes.find((kept) => kept.held && kept.keys.includes(key));
    if (held === undefined) return undefined;
    try {
      process.kill(held.pid, 0);
      return "running";
    } catch {
      return "exited";
    }
  }

  /** Builds the successor shim; false when the held process speaks another protocol or is incompatible. */
  private takeOver(
    reply: Extract<KeeperResponse, { readonly t: "adopted" }>,
    launch: HandoffLaunch,
  ) {
    const held = reply.snapshot as { readonly protocol?: unknown; readonly state?: unknown } | null;
    if (held === null || held.protocol !== this.spawn.protocol) return false;
    if (this.protocol.compatible?.(held.state, launch) === false) {
      this.takeoverRefused = "launch-changed";
      return false;
    }
    try {
      this.shim = this.protocol.make({ ...this.shimInput(), snapshot: held.state, launch });
      return true;
    } catch {
      // The shim refused: the held agent cannot serve what this server asked for.
      this.takeoverRefused = "shim-refused";
      return false;
    }
  }

  private async attach(fd: KeeperFd, offset?: number) {
    const socket = await connectSocket(this.connection.socketPath);
    const header: KeeperAttach = {
      t: "attach",
      id: this.id!,
      fd,
      ...(offset === undefined ? {} : { offset }),
    };
    socket.write(`${JSON.stringify(header)}\n`);
    return socket;
  }

  private wire(stdin: NodeNet.Socket, stdout: NodeNet.Socket, stderr: NodeNet.Socket) {
    this.sockets[0] = stdin;
    this.sockets[1] = stdout;
    this.sockets[2] = stderr;
    this.ready = true;
    for (const socket of [stdin, stdout, stderr]) socket.on("error", () => {});
    stdout.on("data", (chunk: Buffer) => {
      if (this.frozen) this.frozenOutput.push(chunk);
      else this.consume(chunk);
    });
    stdout.once("end", () => this.endOutput("stdout"));
    stderr.on("data", (chunk: Buffer) => {
      if (!this.frozen && !this.stderr.push(chunk)) stderr.pause();
    });
    stderr.once("end", () => this.endOutput("stderr"));
    const earlyClient = this.preStartClientLines;
    this.preStartClientLines = [];
    for (const line of earlyClient) {
      if (this.held) this.refuse(line);
      else this.route(this.shim.fromClient(line));
    }
    const queued = this.agentWrites;
    this.agentWrites = [];
    for (const text of queued) this.writeAgent(text);
  }

  private consume(chunk: Buffer) {
    this.stdoutPending =
      this.stdoutPending.length === 0 ? chunk : Buffer.concat([this.stdoutPending, chunk]);
    let newline = this.stdoutPending.indexOf(10);
    while (newline !== -1) {
      const line = this.stdoutPending.subarray(0, newline).toString("utf8");
      this.stdoutPending = this.stdoutPending.subarray(newline + 1);
      this.stdoutPosition += Buffer.byteLength(line) + 1;
      this.route(this.shim.fromAgent(line));
      newline = this.stdoutPending.indexOf(10);
    }
  }

  private route(output: {
    readonly toClient: ReadonlyArray<string>;
    readonly toAgent: ReadonlyArray<string>;
  }) {
    for (const line of output.toAgent) this.writeAgent(`${line}\n`);
    for (const line of output.toClient) {
      if (!this.stdout.push(`${line}\n`)) this.sockets[1]?.pause();
    }
  }

  /**
   * The agent belongs to the next server now. Requests this one still sends while shutting down
   * (a session close) fail at once rather than waiting out their timeouts.
   */
  private refuse(line: string) {
    if (this.ended.stdout) return;
    for (const answer of this.shim.refuse(line)) this.stdout.push(`${answer}\n`);
  }

  private writeAgent(text: string) {
    const socket = this.sockets[0];
    if (socket === undefined || this.frozen) {
      this.agentWrites.push(text);
      return;
    }
    if (this.held || this.exited) return;
    this.stdinBytes += Buffer.byteLength(text);
    socket.write(text);
  }

  private endOutput(stream: "stdout" | "stderr") {
    if (this.frozen || this.held || this.ended[stream]) return;
    this.ended[stream] = true;
    if (stream === "stdout") {
      if (this.stdoutPending.length > 0) this.stdout.push(this.stdoutPending);
      this.stdoutPending = Buffer.alloc(0);
      this.stdout.push(null);
    } else {
      this.stderr.push(null);
    }
  }

  onExit(code: number | null, signal: NodeJS.Signals | null) {
    if (this.exited || this.held) return;
    this.exited = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdin.destroy();
    this.emit("exit", code, signal);
  }

  onKeeperLost() {
    if (this.held) return;
    // Its stdio went with the keeper, so an agent left running would work on unobserved, beside
    // the one this server starts for the same thread.
    const pid = this.pid;
    if (!this.exited && pid !== undefined) {
      const signal = (name: NodeJS.Signals) => {
        try {
          signalProcessGroup(pid, name);
        } catch {}
      };
      signal("SIGTERM");
      setTimeout(() => signal("SIGKILL"), STOP_GRACE_MS).unref();
    }
    this.endOutput("stdout");
    this.endOutput("stderr");
    this.onExit(null, "SIGKILL");
  }

  /** What this server sees of a held agent when it stops it: an exit, while the agent runs on. */
  emulateExit(signal: NodeJS.Signals) {
    if (this.exited) return;
    this.exited = true;
    this.signalCode = signal;
    this.stdin.destroy();
    if (!this.ended.stdout) this.stdout.push(null);
    if (!this.ended.stderr) this.stderr.push(null);
    this.ended.stdout = true;
    this.ended.stderr = true;
    this.emit("exit", null, signal);
  }

  /** Undefined once the keeper holds the agent, else why it does not. */
  async hold(
    threads: ReadonlySet<string>,
  ): Promise<ProcessKeeper.HoldBlocker | "exited" | "keeper-refused" | undefined> {
    if (this.exited || this.held) return "exited";
    if (this.id === undefined || this.pid === undefined) return "starting";
    const blocker = this.shim.holdBlocker(threads);
    if (blocker !== undefined) return blocker;
    this.frozen = true;
    const keys = new Set(this.shim.sessionIds());
    if (this.spawn.sessionKey !== undefined) keys.add(this.spawn.sessionKey);
    const reply = await this.connection.request({
      t: "hold",
      id: this.id,
      stdinBytes: this.stdinBytes,
      stdoutOffset: this.stdoutPosition,
      keys: [...keys].map((key) => keeperKey(this.spawn.protocol, key)),
      snapshot: { protocol: this.spawn.protocol, state: this.shim.snapshot() },
    });
    if (reply.t !== "held") {
      this.frozen = false;
      const output = this.frozenOutput;
      this.frozenOutput = [];
      for (const chunk of output) this.consume(chunk);
      const writes = this.agentWrites;
      this.agentWrites = [];
      for (const text of writes) this.writeAgent(text);
      return "keeper-refused";
    }
    this.held = true;
    this.agentWrites = [];
    this.frozenOutput = [];
    for (const socket of this.sockets) socket?.destroy();
    holdProcessGroup(this.pid, (signal) => this.emulateExit(signal));
    return undefined;
  }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    if (this.exited) return false;
    const name = typeof signal === "number" ? "SIGTERM" : signal;
    this.killed = true;
    if (this.id === undefined) {
      this.pendingKill = name;
      return true;
    }
    if (this.held) {
      setImmediate(() => this.emulateExit(name));
      return true;
    }
    this.connection.send({ t: "signal", id: this.id, signal: name });
    return true;
  }

  ref(): void {
    for (const socket of this.sockets) socket?.ref();
  }

  unref(): void {
    for (const socket of this.sockets) socket?.unref();
  }
}

interface KeptSpawn {
  readonly protocol: ProcessKeeper.ProcessKeeperProtocol;
  readonly sessionKey: string | undefined;
  readonly threadId: string | undefined;
  readonly handOffIdle?: boolean | undefined;
}

// Protocols never share a key, so a server only ever takes over an agent that speaks its protocol.
const keeperKey = (protocol: ProcessKeeper.ProcessKeeperProtocol, sessionKey: string) =>
  `${protocol}:${sessionKey}`;

export interface ProviderKeeperShape {
  readonly processKeeper: ProcessKeeper.ProcessKeeperShape;
  /** True once, when someone asked this server to hand its running turns to the next one. */
  readonly takeHotSwapRequest: Effect.Effect<boolean>;
  /** Hands the running ACP turns of these threads to the keeper. Returns how many it now holds. */
  readonly holdRunningAgents: (threadIds: ReadonlySet<string>) => Effect.Effect<number>;
}

export class ProviderKeeper extends Context.Service<ProviderKeeper, ProviderKeeperShape>()(
  "t3/providerKeeper/ProviderKeeper",
) {}

const keeperArguments = Effect.fn("ProviderKeeper.keeperArguments")(function* () {
  if (yield* HostProcess.IsExecutable) return ["__provider-keeper"];
  const fromSource = import.meta.url.endsWith(".ts");
  const entry = new URL(
    fromSource ? "../provider-keeper.ts" : "./provider-keeper.mjs",
    import.meta.url,
  );
  return [...(fromSource ? ["--experimental-strip-types"] : []), NodeURL.fileURLToPath(entry)];
});

/** Agents stay direct children of the server. */
const disabled: ProviderKeeperShape = {
  processKeeper: {
    spawner: (input) => input.fallback,
    prepareChildSpawner: () => Effect.undefined,
    continueInFlightPrompt: () => Effect.succeed(false),
    inFlightPromptUuid: () => Effect.undefined,
  },
  takeHotSwapRequest: Effect.succeed(false),
  holdRunningAgents: () => Effect.succeed(0),
};

export const make = Effect.fn("ProviderKeeper.make")(function* () {
  const platform = yield* HostProcess.Platform;
  const enabled =
    (yield* Config.String("T3CODE_PROVIDER_KEEPER").pipe(
      Config.withDefault("1"),
      Effect.orElseSucceed(() => "1"),
    )) !== "0";
  // Linux contains agents in cgroups and Windows has no process groups; both stay direct children.
  if (platform !== "darwin" || !enabled) return disabled;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const executablePath = yield* HostProcess.ExecutablePath;
  const args = yield* keeperArguments();
  const socketPath = keeperSocketPath(stateDir);
  const directory = keeperDirectory(stateDir);

  const launchKeeper = () => {
    NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true, mode: 0o700 });
    const child = NodeChildProcess.spawn(executablePath, [...args, socketPath], {
      cwd: "/",
      detached: true,
      stdio: "ignore",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        ELECTRON_RUN_AS_NODE: "1",
      },
    });
    child.on("error", () => {});
    child.unref();
  };

  const open = async (): Promise<KeeperConnection> => {
    let socket: NodeNet.Socket | undefined;
    for (let attempt = 0; attempt < CONNECT_ATTEMPTS && socket === undefined; attempt++) {
      try {
        socket = await connectSocket(socketPath);
      } catch {
        if (attempt === 0) launchKeeper();
        await delay(CONNECT_RETRY_MS);
      }
    }
    if (socket === undefined) throw new Error("The provider keeper did not start.");
    socket.write(`${JSON.stringify({ t: "hello", rid: 0, v: KEEPER_PROTOCOL_VERSION })}\n`);
    const connection = new KeeperConnection(socket, socketPath);
    return connection;
  };

  let current: Promise<KeeperConnection | undefined> | undefined;
  const connection = () => {
    if (current === undefined) {
      current = open().then(
        (opened) => {
          opened.socket.once("close", () => {
            current = undefined;
          });
          return opened;
        },
        () => {
          current = undefined;
          return undefined;
        },
      );
    }
    return current;
  };
  const children = new Map<number, KeptChild>();
  const restartLog = yield* RestartLog.RestartLog;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const pendingStarts = new Set<Promise<void>>();

  const launchKeptChild = (
    opened: KeeperConnection,
    spawn: KeptSpawn,
    command: string,
    commandArgs: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ): KeptChild => {
    const child = new KeptChild(opened, spawn, handoffProtocols[spawn.protocol]);
    const tracked = child.started.finally(() => {
      pendingStarts.delete(tracked);
    });
    pendingStarts.add(tracked);
    child.once("spawn", () => {
      children.set(child.pid!, child);
      if (child.takeoverRefused === undefined) return;
      runFork(
        restartLog.record({
          event: "takeover-refused",
          protocol: spawn.protocol,
          ...(spawn.threadId === undefined ? {} : { threadId: spawn.threadId }),
          reason: child.takeoverRefused,
        }),
      );
    });
    child.once("exit", () => {
      if (child.pid !== undefined && children.get(child.pid) === child) children.delete(child.pid);
    });
    const signal = options.signal;
    if (signal !== undefined) {
      if (signal.aborted) {
        child.kill("SIGTERM");
      } else {
        const onAbort = () => child.kill("SIGTERM");
        signal.addEventListener("abort", onAbort, { once: true });
        const cleanup = () => signal.removeEventListener("abort", onAbort);
        child.once("exit", cleanup);
        child.once("error", cleanup);
      }
    }
    child.start({ command, args: commandArgs, options });
    return child;
  };

  const spawnKept = (
    opened: KeeperConnection,
    command: string,
    commandArgs: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ): NodeChildProcessSpawner.SpawnedChildProcess => {
    const { [SPAWN_ENV_KEY]: encoded, ...env } = options.env ?? process.env;
    const spawn = JSON.parse(encoded!) as KeptSpawn;
    return launchKeptChild(opened, spawn, command, commandArgs, { ...options, env });
  };

  const withStartedChildren = <A>(read: () => A): Effect.Effect<A> =>
    pendingStarts.size === 0
      ? Effect.sync(read)
      : Effect.promise(async () => {
          await Promise.all(pendingStarts);
          return read();
        });

  let opened: KeeperConnection | undefined;
  const hosted = Context.get(
    yield* Layer.build(
      NodeChildProcessSpawner.layerWithSpawn((command, commandArgs, options) =>
        spawnKept(opened!, command, commandArgs, options),
      ),
    ),
    ChildProcessSpawner.ChildProcessSpawner,
  );

  const joinWatchers = new Map<string, Deferred.Deferred<boolean>>();
  const processKeeper: ProcessKeeper.ProcessKeeperShape = {
    spawner: (input) =>
      ChildProcessSpawner.make((command) =>
        Effect.flatMap(
          Effect.promise(() => connection()),
          (connected) => {
            if (connected === undefined || command._tag !== "StandardCommand") {
              return input.fallback.spawn(command);
            }
            opened = connected;
            const spawn: KeptSpawn = {
              protocol: input.protocol,
              sessionKey: input.sessionKey,
              threadId: input.threadId,
              handOffIdle: input.handOffIdle,
            };
            return hosted.spawn(
              ChildProcess.make(command.command, command.args, {
                ...command.options,
                env: { ...command.options.env, [SPAWN_ENV_KEY]: JSON.stringify(spawn) },
              }),
            );
          },
        ),
      ),
    prepareChildSpawner: (input) =>
      Effect.map(
        Effect.promise(() => connection()),
        (connected) =>
          connected === undefined
            ? undefined
            : (options: ProcessKeeper.ProcessKeeperChildSpawnOptions) =>
                launchKeptChild(
                  connected,
                  {
                    protocol: input.protocol,
                    sessionKey: input.sessionKey,
                    threadId: input.threadId,
                  },
                  options.command,
                  options.args,
                  {
                    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
                    ...(options.env === undefined ? {} : { env: options.env }),
                    ...(options.signal === undefined ? {} : { signal: options.signal }),
                  },
                ),
      ),
    continueInFlightPrompt: (sessionId) =>
      withStartedChildren(() => {
        const joined = [...children.values()].some((child) =>
          child.shim.continueInFlightPrompt(sessionId),
        );
        const watcher = joinWatchers.get(sessionId);
        joinWatchers.delete(sessionId);
        if (watcher !== undefined) Deferred.doneUnsafe(watcher, Exit.succeed(joined));
        return joined;
      }),
    watchJoin: (sessionId) =>
      Deferred.make<boolean>().pipe(
        Effect.tap((watcher) => Effect.sync(() => joinWatchers.set(sessionId, watcher))),
        Effect.map(Deferred.await),
      ),
    inFlightPromptUuid: (sessionId) =>
      withStartedChildren(() => {
        for (const child of children.values()) {
          const uuid = child.shim.inFlightPromptUuid?.(sessionId);
          if (uuid !== undefined) return uuid;
        }
        return undefined;
      }),
  };

  const takeHotSwapRequest = Effect.gen(function* () {
    const expiresAt = yield* Effect.sync(() => {
      const path = hotSwapRequestPath(stateDir);
      try {
        const text = NodeFS.readFileSync(path, "utf8");
        NodeFS.rmSync(path, { force: true });
        return Number(text.trim());
      } catch {
        return Number.NaN;
      }
    });
    return Number.isFinite(expiresAt) && (yield* Clock.currentTimeMillis) < expiresAt;
  });

  const holdRunningAgents = Effect.fn("ProviderKeeper.holdRunningAgents")(function* (
    threadIds: ReadonlySet<string>,
  ) {
    const agents = yield* Effect.forEach(
      [...children.values()],
      (child) =>
        Effect.promise(async () => ({
          threadIds: child.shim.threadIds(),
          blocker: await child.hold(threadIds),
        })),
      { concurrency: "unbounded" },
    );
    for (const threadId of threadIds) {
      const own = agents.filter((agent) => agent.threadIds.includes(threadId));
      const held = own.some((agent) => agent.blocker === undefined);
      yield* restartLog.record({
        event: "handover",
        threadId,
        ...(held
          ? { outcome: "held" }
          : { outcome: "cold", reason: own[0]?.blocker ?? "no-kept-agent" }),
      });
    }
    const held = agents.filter((agent) => agent.blocker === undefined).length;
    if (held > 0) yield* Effect.logInfo("Provider keeper holds running agents", { held });
    return held;
  });

  // Leaving stops every agent this server did not hand over.
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => (await current)?.socket.destroy()).pipe(Effect.ignore),
  );
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return { processKeeper, takeHotSwapRequest, holdRunningAgents } satisfies ProviderKeeperShape;
});

const layerKeeper: Layer.Layer<
  ProviderKeeper,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.effect(ProviderKeeper, make());

export const layer: Layer.Layer<
  ProviderKeeper | ProcessKeeper.ProcessKeeper,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.effect(
  ProcessKeeper.ProcessKeeper,
  Effect.gen(function* () {
    return (yield* ProviderKeeper).processKeeper;
  }),
).pipe(Layer.provideMerge(layerKeeper));

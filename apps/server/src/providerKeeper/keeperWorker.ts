// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - the keeper loads only Node builtins, starts in milliseconds and outlives the server that started it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

/**
 * Bumped on any incompatible change. The socket name carries it, so a server only ever talks to a
 * keeper that speaks its protocol; a newer app starts its own keeper and the old one drains.
 */
export const KEEPER_PROTOCOL_VERSION = 1;

export type KeeperFd = 0 | 1 | 2;

export interface KeeperSpawnRequest {
  readonly t: "spawn";
  readonly rid: number;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly shell?: boolean | string;
}

export interface KeeperAdoptRequest {
  readonly t: "adopt";
  readonly rid: number;
  readonly key: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  /** Defaults to true; protocols whose resume relaunches with different flags check compatibility in the shim. */
  readonly matchArgs?: boolean | undefined;
}

export interface KeeperHoldRequest {
  readonly t: "hold";
  readonly rid: number;
  readonly id: string;
  /** Every byte the server wrote to stdin; the keeper forwards exactly these before freezing. */
  readonly stdinBytes: number;
  /** The first stdout byte the server did not consume. The next owner reads from here. */
  readonly stdoutOffset: number;
  readonly keys: ReadonlyArray<string>;
  readonly snapshot: unknown;
}

export type KeeperRequest =
  | { readonly t: "hello"; readonly rid: number; readonly v: number }
  | KeeperSpawnRequest
  | KeeperAdoptRequest
  | KeeperHoldRequest
  | { readonly t: "signal"; readonly id: string; readonly signal: NodeJS.Signals }
  | { readonly t: "list"; readonly rid: number };

export interface KeeperSpawnError {
  readonly message: string;
  readonly code?: string | undefined;
  readonly errno?: number | undefined;
  readonly syscall?: string | undefined;
  readonly path?: string | undefined;
}

export type KeeperReply =
  | { readonly t: "hello"; readonly rid: number; readonly v: number; readonly pid: number }
  | { readonly t: "spawned"; readonly rid: number; readonly id: string; readonly pid: number }
  | {
      readonly t: "adopted";
      readonly rid: number;
      readonly id: string;
      readonly pid: number;
      readonly stdoutOffset: number;
      readonly snapshot: unknown;
    }
  | { readonly t: "none"; readonly rid: number }
  | { readonly t: "held"; readonly rid: number }
  | { readonly t: "error"; readonly rid: number; readonly error: KeeperSpawnError }
  | {
      readonly t: "list";
      readonly rid: number;
      readonly processes: ReadonlyArray<{
        readonly id: string;
        readonly pid: number;
        readonly held: boolean;
        readonly keys: ReadonlyArray<string>;
      }>;
    }
  | {
      readonly t: "exit";
      readonly id: string;
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    };

export interface KeeperAttach {
  readonly t: "attach";
  readonly id: string;
  readonly fd: KeeperFd;
  readonly offset?: number;
}

export interface KeeperOptions {
  /** How long a held process waits for a new server before it is stopped. */
  readonly holdTimeoutMs?: number;
  /** How long the keeper stays up with no server and no process. */
  readonly idleExitMs?: number;
  /** Stdout bytes kept after they were sent, so a hold can rewind to what the server consumed. */
  readonly retainBytes?: number;
  /** Unread stdout of a held process; beyond it the keeper stops reading and the agent blocks. */
  readonly heldBufferBytes?: number;
  readonly onIdleExit?: () => void;
  readonly onProcessExit?: (pid: number) => void;
}

const DEFAULT_HOLD_TIMEOUT_MS = 10 * 60 * 1_000;
const DEFAULT_IDLE_EXIT_MS = 30 * 1_000;
const DEFAULT_RETAIN_BYTES = 16 * 1024 * 1024;
const DEFAULT_HELD_BUFFER_BYTES = 64 * 1024 * 1024;
const STOP_GRACE_MS = 2_000;
const HOLD_STDIN_WAIT_MS = 2_000;

/** One output stream of a kept process, addressed by absolute byte offset. */
class OutputLog {
  chunks: Array<Buffer> = [];
  start = 0;
  end = 0;
  ended = false;
  reader: NodeNet.Socket | undefined;
  readonly source: NodeJS.ReadableStream;
  readonly limits: { readonly retain: number; readonly held: number };

  constructor(
    source: NodeJS.ReadableStream,
    limits: { readonly retain: number; readonly held: number },
  ) {
    this.source = source;
    this.limits = limits;
  }

  append(chunk: Buffer, held: boolean): void {
    this.chunks.push(chunk);
    this.end += chunk.length;
    if (this.reader !== undefined) {
      if (!this.reader.write(chunk)) {
        this.source.pause();
        this.reader.once("drain", () => this.source.resume());
      }
      this.trim(this.end - this.limits.retain);
    } else if (this.end - this.start > (held ? this.limits.held : this.limits.retain)) {
      // Unattached output past the limit blocks the agent rather than losing bytes.
      this.source.pause();
    }
  }

  trim(before: number): void {
    while (this.chunks.length > 0 && this.start + this.chunks[0]!.length <= before) {
      this.start += this.chunks.shift()!.length;
    }
  }

  attach(reader: NodeNet.Socket, offset: number): boolean {
    if (offset < this.start || offset > this.end) return false;
    this.trim(offset);
    this.reader = reader;
    let position = this.start;
    for (const chunk of this.chunks) {
      reader.write(position >= offset ? chunk : chunk.subarray(offset - position));
      position += chunk.length;
    }
    this.source.resume();
    if (this.ended) reader.end();
    reader.once("close", () => {
      if (this.reader === reader) this.reader = undefined;
    });
    return true;
  }

  detach(): void {
    const reader = this.reader;
    this.reader = undefined;
    reader?.destroy();
  }

  finish(): void {
    this.ended = true;
    this.reader?.end();
  }
}

interface Owner {
  readonly socket: NodeNet.Socket;
  readonly processes: Set<Kept>;
}

interface Kept {
  readonly id: string;
  readonly child: NodeChildProcess.ChildProcess;
  readonly pid: number;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly stdout: OutputLog;
  readonly stderr: OutputLog;
  owner: Owner | undefined;
  stdin: NodeNet.Socket | undefined;
  /** Bytes forwarded to the child's stdin across every owner. */
  stdinForwarded: number;
  /** Bytes the current owner sent on its stdin connection; set back to 0 on adoption. */
  stdinFromOwner: number;
  stdinLimit: number | undefined;
  held:
    | {
        readonly keys: ReadonlyArray<string>;
        readonly snapshot: unknown;
        readonly stdoutOffset: number;
        readonly timer: NodeJS.Timeout;
      }
    | undefined;
  exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
  stopTimer: NodeJS.Timeout | undefined;
}

const toSpawnError = (cause: unknown): KeeperSpawnError => {
  const error = cause as Partial<NodeJS.ErrnoException> | undefined;
  return {
    message: typeof error?.message === "string" ? error.message : String(cause),
    code: error?.code,
    errno: error?.errno,
    syscall: error?.syscall,
    path: error?.path,
  };
};

const sameArgs = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** Reads one JSON header line, then hands the socket and any bytes after it to `onHeader`. */
const readHeader = (
  socket: NodeNet.Socket,
  onHeader: (header: unknown, rest: Buffer) => void,
): void => {
  let pending = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    const newline = pending.indexOf(10);
    if (newline === -1) {
      if (pending.length > 1024 * 1024) socket.destroy();
      return;
    }
    socket.off("data", onData);
    socket.pause();
    let header: unknown;
    try {
      header = JSON.parse(pending.subarray(0, newline).toString("utf8"));
    } catch {
      socket.destroy();
      return;
    }
    onHeader(header, pending.subarray(newline + 1));
  };
  socket.on("data", onData);
};

export interface KeeperHandle {
  readonly server: NodeNet.Server;
  readonly processes: () => ReadonlyArray<{ readonly pid: number; readonly held: boolean }>;
  readonly close: () => void;
}

export function startKeeper(
  socketPath: string,
  options: KeeperOptions = {},
): Promise<KeeperHandle> {
  const holdTimeoutMs = options.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS;
  const idleExitMs = options.idleExitMs ?? DEFAULT_IDLE_EXIT_MS;
  const limits = {
    retain: options.retainBytes ?? DEFAULT_RETAIN_BYTES,
    held: options.heldBufferBytes ?? DEFAULT_HELD_BUFFER_BYTES,
  };
  const processes = new Map<string, Kept>();
  const owners = new Set<Owner>();
  let nextId = 0;
  let idleTimer: NodeJS.Timeout | undefined;

  const syncIdle = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
    if (owners.size > 0 || processes.size > 0) return;
    idleTimer = setTimeout(() => {
      server.close();
      options.onIdleExit?.();
    }, idleExitMs);
    idleTimer.unref();
  };

  const send = (owner: Owner | undefined, reply: KeeperReply) => {
    if (owner === undefined || owner.socket.destroyed) return;
    owner.socket.write(`${JSON.stringify(reply)}\n`);
  };

  const signalGroup = (kept: Kept, signal: NodeJS.Signals) => {
    try {
      process.kill(-kept.pid, signal);
    } catch {
      try {
        kept.child.kill(signal);
      } catch {}
    }
  };

  /** Ends a process nobody will read: TERM to its group, then KILL after a grace. */
  const stop = (kept: Kept) => {
    if (kept.held !== undefined) clearTimeout(kept.held.timer);
    kept.held = undefined;
    if (kept.exit !== undefined) {
      forget(kept);
      return;
    }
    if (kept.stopTimer !== undefined) return;
    signalGroup(kept, "SIGTERM");
    kept.stopTimer = setTimeout(() => signalGroup(kept, "SIGKILL"), STOP_GRACE_MS);
    kept.stopTimer.unref();
  };

  const forget = (kept: Kept) => {
    if (kept.stopTimer !== undefined) clearTimeout(kept.stopTimer);
    if (kept.held !== undefined) clearTimeout(kept.held.timer);
    processes.delete(kept.id);
    kept.owner?.processes.delete(kept);
    // An ended reader still flushes what was written to it.
    if (!kept.stdout.ended) kept.stdout.detach();
    if (!kept.stderr.ended) kept.stderr.detach();
    kept.stdin?.destroy();
    syncIdle();
  };

  const detachOwner = (kept: Kept) => {
    kept.owner?.processes.delete(kept);
    kept.owner = undefined;
    kept.stdout.detach();
    kept.stderr.detach();
    kept.stdin?.destroy();
    kept.stdin = undefined;
  };

  const launch = (owner: Owner, request: KeeperSpawnRequest) => {
    let child: NodeChildProcess.ChildProcess;
    try {
      child = NodeChildProcess.spawn(request.command, [...request.args], {
        cwd: request.cwd,
        env: request.env,
        // Its own group, so neither the server's group signals nor the app's quit reach it.
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        ...(request.shell === undefined ? {} : { shell: request.shell }),
      });
    } catch (cause) {
      send(owner, { t: "error", rid: request.rid, error: toSpawnError(cause) });
      return;
    }
    child.once("error", (cause) => {
      if (child.pid === undefined)
        send(owner, { t: "error", rid: request.rid, error: toSpawnError(cause) });
    });
    child.once("spawn", () => {
      const id = `${process.pid}-${++nextId}`;
      const kept: Kept = {
        id,
        child,
        pid: child.pid!,
        command: request.command,
        args: request.args,
        cwd: request.cwd,
        stdout: new OutputLog(child.stdout!, limits),
        stderr: new OutputLog(child.stderr!, limits),
        owner,
        stdin: undefined,
        stdinForwarded: 0,
        stdinFromOwner: 0,
        stdinLimit: undefined,
        held: undefined,
        exit: undefined,
        stopTimer: undefined,
      };
      processes.set(id, kept);
      owner.processes.add(kept);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      child.stdout!.on("data", (chunk: Buffer) =>
        kept.stdout.append(chunk, kept.held !== undefined),
      );
      child.stderr!.on("data", (chunk: Buffer) =>
        kept.stderr.append(chunk, kept.held !== undefined),
      );
      child.stdout!.once("end", () => kept.stdout.finish());
      child.stderr!.once("end", () => kept.stderr.finish());
      child.stdin!.on("error", () => {});
      child.once("exit", (code, signal) => {
        kept.exit = { code, signal };
        // Helpers the agent left in its group (MCP servers, jobs) end with it, as under the server.
        try {
          process.kill(-kept.pid, "SIGKILL");
        } catch {}
        if (kept.stopTimer !== undefined) clearTimeout(kept.stopTimer);
        kept.stopTimer = undefined;
        send(kept.owner, { t: "exit", id, code, signal });
        options.onProcessExit?.(kept.pid);
      });
      // A held process that exits stays until its hold ends, so the next server learns why.
      child.once("close", () => {
        if (kept.held === undefined) forget(kept);
      });
      send(owner, { t: "spawned", rid: request.rid, id, pid: kept.pid });
    });
  };

  const adopt = (owner: Owner, request: KeeperAdoptRequest) => {
    for (const kept of processes.values()) {
      const held = kept.held;
      if (held === undefined || !held.keys.includes(request.key)) continue;
      clearTimeout(held.timer);
      kept.held = undefined;
      // A different command line means the new app would start this agent differently: stop it.
      if (
        kept.exit !== undefined ||
        kept.command !== request.command ||
        kept.cwd !== request.cwd ||
        (request.matchArgs !== false && !sameArgs(kept.args, request.args))
      ) {
        stop(kept);
        break;
      }
      kept.owner = owner;
      kept.stdinFromOwner = 0;
      kept.stdinLimit = undefined;
      owner.processes.add(kept);
      send(owner, {
        t: "adopted",
        rid: request.rid,
        id: kept.id,
        pid: kept.pid,
        stdoutOffset: held.stdoutOffset,
        snapshot: held.snapshot,
      });
      return;
    }
    send(owner, { t: "none", rid: request.rid });
  };

  const hold = (owner: Owner, request: KeeperHoldRequest) => {
    const kept = processes.get(request.id);
    if (kept === undefined || kept.owner !== owner || kept.exit !== undefined) {
      send(owner, {
        t: "error",
        rid: request.rid,
        error: { message: "The process is not running under this server." },
      });
      return;
    }
    if (request.stdoutOffset < kept.stdout.start || request.stdoutOffset > kept.stdout.end) {
      send(owner, {
        t: "error",
        rid: request.rid,
        error: { message: "The keeper no longer has the output this server did not read." },
      });
      return;
    }
    const finish = () => {
      clearTimeout(wait);
      kept.stdin?.off("data", onLate);
      kept.stdinLimit = request.stdinBytes;
      kept.stdin?.destroy();
      kept.stdin = undefined;
      kept.stdout.detach();
      kept.stderr.detach();
      kept.stdout.trim(request.stdoutOffset);
      const timer = setTimeout(() => stop(kept), holdTimeoutMs);
      timer.unref();
      kept.held = {
        keys: request.keys,
        snapshot: request.snapshot,
        stdoutOffset: request.stdoutOffset,
        timer,
      };
      send(owner, { t: "held", rid: request.rid });
    };
    // Stdin bytes the server wrote before asking may still be in flight on their own socket.
    const onLate = () => {
      if (kept.stdinFromOwner >= request.stdinBytes) finish();
    };
    const wait = setTimeout(finish, HOLD_STDIN_WAIT_MS);
    kept.stdinLimit = request.stdinBytes;
    if (kept.stdinFromOwner >= request.stdinBytes || kept.stdin === undefined) finish();
    else kept.stdin.on("data", onLate);
  };

  const attachStdin = (kept: Kept, socket: NodeNet.Socket, rest: Buffer) => {
    kept.stdin?.destroy();
    kept.stdin = socket;
    const forward = (chunk: Buffer) => {
      const limit = kept.stdinLimit;
      const allowed =
        limit === undefined ? chunk : chunk.subarray(0, Math.max(0, limit - kept.stdinFromOwner));
      kept.stdinFromOwner += chunk.length;
      if (allowed.length === 0 || kept.exit !== undefined) return;
      kept.stdinForwarded += allowed.length;
      if (!kept.child.stdin!.write(allowed)) {
        socket.pause();
        kept.child.stdin!.once("drain", () => socket.resume());
      }
    };
    socket.on("data", forward);
    socket.on("error", () => {});
    if (rest.length > 0) forward(rest);
    socket.resume();
  };

  const onAttach = (socket: NodeNet.Socket, header: KeeperAttach, rest: Buffer) => {
    const kept = processes.get(header.id);
    if (kept === undefined || kept.owner === undefined || kept.held !== undefined) {
      socket.destroy();
      return;
    }
    if (header.fd === 0) {
      attachStdin(kept, socket, rest);
      return;
    }
    socket.on("error", () => {});
    const log = header.fd === 1 ? kept.stdout : kept.stderr;
    log.detach();
    if (!log.attach(socket, header.offset ?? log.end)) socket.destroy();
  };

  const onControl = (socket: NodeNet.Socket, first: KeeperRequest, rest: Buffer) => {
    const owner: Owner = { socket, processes: new Set() };
    owners.add(owner);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    socket.on("error", () => {});
    socket.once("close", () => {
      owners.delete(owner);
      // A server that left without holding a process takes it down, as a direct child would.
      for (const kept of owner.processes) {
        if (kept.held !== undefined) {
          kept.owner = undefined;
          continue;
        }
        detachOwner(kept);
        stop(kept);
      }
      syncIdle();
    });
    const handle = (request: KeeperRequest) => {
      switch (request.t) {
        case "hello":
          send(owner, {
            t: "hello",
            rid: request.rid,
            v: KEEPER_PROTOCOL_VERSION,
            pid: process.pid,
          });
          break;
        case "spawn":
          launch(owner, request);
          break;
        case "adopt":
          adopt(owner, request);
          break;
        case "hold":
          hold(owner, request);
          break;
        case "signal": {
          const kept = processes.get(request.id);
          if (kept !== undefined && kept.owner === owner && kept.held === undefined) {
            try {
              kept.child.kill(request.signal);
            } catch {}
          }
          break;
        }
        case "list":
          send(owner, {
            t: "list",
            rid: request.rid,
            processes: [...processes.values()].map((kept) => ({
              id: kept.id,
              pid: kept.pid,
              held: kept.held !== undefined,
              keys: kept.held?.keys ?? [],
            })),
          });
          break;
      }
    };
    handle(first);
    let pending = rest.toString("utf8");
    const drain = () => {
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.length > 0) {
          try {
            handle(JSON.parse(line) as KeeperRequest);
          } catch {
            socket.destroy();
            return;
          }
        }
        newline = pending.indexOf("\n");
      }
    };
    drain();
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      pending += chunk;
      drain();
    });
    socket.resume();
  };

  const server = NodeNet.createServer((socket) => {
    readHeader(socket, (header, rest) => {
      const tagged = header as { readonly t?: unknown };
      if (tagged.t === "attach") onAttach(socket, header as KeeperAttach, rest);
      else if (tagged.t === "hello") onControl(socket, header as KeeperRequest, rest);
      else socket.destroy();
    });
  });

  const close = () => {
    for (const kept of processes.values()) {
      kept.held = undefined;
      stop(kept);
    }
    server.close();
  };

  return new Promise((resolve, reject) => {
    const listen = () => {
      server.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EADDRINUSE") {
          reject(error);
          return;
        }
        // A live keeper answers; a socket file left by a dead one does not.
        const probe = NodeNet.connect(socketPath);
        probe.once("connect", () => {
          probe.destroy();
          reject(error);
        });
        probe.once("error", () => {
          NodeFS.rmSync(socketPath, { force: true });
          listen();
        });
      });
      server.listen(socketPath, () => {
        NodeFS.chmodSync(socketPath, 0o600);
        syncIdle();
        resolve({
          server,
          close,
          processes: () =>
            [...processes.values()].map((kept) => ({
              pid: kept.pid,
              held: kept.held !== undefined,
            })),
        });
      });
    };
    listen();
  });
}

// Bundled import.meta.main is always true; importing this module must have no side effects.
export function runProviderKeeper(socketPath: string | undefined): void {
  if (socketPath === undefined) {
    process.stderr.write("The provider keeper is started by the T3 server.\n");
    process.exitCode = 1;
    return;
  }
  // The keeper must outlive the app that started it, including the group signals of its quit.
  for (const signal of ["SIGINT", "SIGHUP", "SIGPIPE"] as const) process.on(signal, () => {});
  startKeeper(socketPath, { onIdleExit: () => process.exit(0) }).catch(() => {
    process.exitCode = 1;
  });
}

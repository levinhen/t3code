interface HeldProcess {
  readonly onSignal: (signal: NodeJS.Signals) => void;
  signalled: boolean;
}

const heldProcesses = new Map<number, HeldProcess>();

const gone = (pid: number) =>
  Object.assign(new Error(`kill ESRCH: no such process (${pid})`), { code: "ESRCH" });

let interceptInstalled = false;

/**
 * A hot swap hands a running agent to the next server, and this one must never signal it again.
 * Kill paths are spread over the native spawner, provider runtimes and adapters, so the guard sits
 * on `process.kill` itself; it is installed only once a hold happens.
 */
const interceptKills = () => {
  if (interceptInstalled) return;
  interceptInstalled = true;
  const kill = process.kill.bind(process);
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    const held = heldProcesses.get(Math.abs(pid));
    if (held === undefined) return kill(pid, signal);
    if (signal === 0) {
      if (held.signalled) throw gone(pid);
      return true;
    }
    if (!held.signalled) {
      held.signalled = true;
      held.onSignal(typeof signal === "string" ? signal : "SIGTERM");
    }
    return true;
  }) as typeof process.kill;
};

/**
 * Marks a process (and its group) that a later server takes over. This server's signals to it then
 * only end its own view of the process (`onSignal`), so a shutdown that stops every session leaves
 * it running.
 */
export function holdProcessGroup(pid: number, onSignal: (signal: NodeJS.Signals) => void): void {
  heldProcesses.set(pid, { onSignal, signalled: false });
  interceptKills();
}

/** This server owns the process again: it adopted it back from the keeper. */
export function releaseProcessGroup(pid: number): void {
  heldProcesses.delete(pid);
}

/** `kill(0)` signals this server's group; `kill(-1)` signals every process the user owns. */
export function signalProcessGroup(pid: number, signal: NodeJS.Signals | 0): void {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    throw Object.assign(new Error(`kill ESRCH: not a spawned process group (${pid})`), {
      code: "ESRCH",
    });
  }
  process.kill(-pid, signal);
}

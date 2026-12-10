/**
 * The tools `t3_dispatch` replaced for agents. T3 lists them to no thread, so a new session
 * starts agents with `t3_dispatch`, yet still runs a call from a session that listed them
 * before. Outside clients and linked environments keep `t3_thread_launch`.
 */
export const REPLACED_BY_DISPATCH: ReadonlySet<string> = new Set([
  "delegate_task",
  "create_threads",
  "t3_thread_launch",
]);

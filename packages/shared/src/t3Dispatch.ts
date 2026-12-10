import * as Predicate from "effect/Predicate";

const asObject = (value: unknown): object | undefined => {
  if (typeof value !== "string") return Predicate.isObject(value) ? value : undefined;
  try {
    return asObject(JSON.parse(value));
  } catch {
    return undefined;
  }
};

/** The items of a `t3_dispatch` call's input, as a provider reports it (objects or JSON text). */
export function t3DispatchItems(input: unknown): ReadonlyArray<object> {
  const tasks = Reflect.get(asObject(input) ?? {}, "tasks");
  return Array.isArray(tasks) ? tasks.flatMap((item) => asObject(item) ?? []) : [];
}

/**
 * The tool whose row a `t3_dispatch` call reads as: subs only are delegations, mains only are new
 * threads. A mixed call keeps its own row.
 */
export function t3DispatchPresentedAs(
  input: unknown,
): "delegate_task" | "t3_thread_launch" | "create_threads" | undefined {
  const kinds = t3DispatchItems(input).map((item) => Reflect.get(item, "kind"));
  if (kinds.length === 0) return undefined;
  if (kinds.every((kind) => kind === "sub")) return "delegate_task";
  if (!kinds.every((kind) => kind === "main")) return undefined;
  return kinds.length === 1 ? "t3_thread_launch" : "create_threads";
}

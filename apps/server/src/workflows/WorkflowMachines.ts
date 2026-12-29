import { parse } from "@babel/parser";
import type * as Babel from "@babel/types";
import type { WorkflowMachine, WorkflowMachineBranch, WorkflowMachineNode, WorkflowMachineStateKind } from "@t3tools/contracts/workflowMachine";
import { scopedWorkflowName, workflowScopeOf } from "@t3tools/shared/workflowScope";

/**
 * The machine of each workflow a definitions file declares, read from its code: every `step`,
 * `agent`, `ask`, `sleep`, `wait` and `invoke` is a state, and the `if`s, loops, `return`s and
 * `stop`s around them are the ways between. Code this cannot follow is left out, not guessed.
 */

const STATE_KINDS: Readonly<Record<string, WorkflowMachineStateKind>> = {
  step: "step",
  agent: "agent",
  ask: "ask",
  // Its question carries its name; the steps around it are its own.
  sharedAction: "ask",
  sleep: "sleep",
  wait: "wait",
  invoke: "invoke",
};
/** Where each state's options are among its call's arguments, which may carry a `label`. */
const OPTIONS_AT: Readonly<Record<string, number>> = {
  step: 1,
  agent: 1,
  ask: 1,
  sharedAction: 1,
  sleep: 2,
  wait: 1,
  invoke: 3,
};
type Api = WorkflowMachineStateKind | "sharedAction" | "workflow" | "stop" | "skip" | "within";
const API_NAMES: ReadonlyArray<string> = [
  ...Object.keys(STATE_KINDS),
  "workflow",
  "stop",
  "skip",
  "within",
];
const MAX_TEXT = 160;
const MAX_DEPTH = 40;

type Body = Array<WorkflowMachineNode>;
type Fn = Babel.FunctionDeclaration | Babel.FunctionExpression | Babel.ArrowFunctionExpression;
interface Walk {
  /** Inside a loop of the machine, where `break` and `continue` mean something. */
  readonly loop: boolean;
  /** Inside a function the body calls, where `return` ends that function and not the run. */
  readonly nested: boolean;
  readonly depth: number;
}

const isNode = (value: unknown): value is Babel.Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string" &&
  typeof (value as { start?: unknown }).start === "number";

const isFunction = (node: Babel.Node): node is Fn =>
  node.type === "FunctionExpression" ||
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionDeclaration";

const SKIPPED_KEYS = new Set([
  "type",
  "start",
  "end",
  "loc",
  "range",
  "extra",
  "leadingComments",
  "trailingComments",
  "innerComments",
  "typeAnnotation",
  "typeParameters",
  "returnType",
]);

/** A node's children in the order they are written. */
function childrenOf(node: Babel.Node): Array<Babel.Node> {
  const children: Array<Babel.Node> = [];
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(key)) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) children.push(item);
    } else if (isNode(value)) {
      children.push(value);
    }
  }
  return children.toSorted((a, b) => (a.start ?? 0) - (b.start ?? 0));
}

const lineOf = (node: Babel.Node) => node.loc?.start.line ?? 0;

const clip = (text: string) =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text;

/** The words of an `@label …` comment, line or block, just before the first of `nodes` with one. */
function labelBefore(...nodes: ReadonlyArray<Babel.Node | null | undefined>) {
  for (const node of nodes) {
    for (const comment of (node?.leadingComments ?? []).toReversed()) {
      const label = /^[\s*]*@label[ \t]+([^\n]*)/.exec(comment.value)?.[1]?.trim();
      if (label) return clip(label);
    }
  }
  return undefined;
}
const labelled = (label: string | undefined) => (label === undefined ? {} : { label });

type Arms = WorkflowMachineBranch["arms"];
const lone = (arms: Arms) =>
  arms.length === 2 && arms[0]!.condition !== null && arms[1]!.body.length === 0 ? arms[0]! : null;
const grouped = (condition: string) =>
  / \|\| | \? /.test(condition) ? `(${condition})` : condition;

/** `if (a) { if (b) { … } }` with nothing else in either is one way in: `a && b`. */
function merged(arms: Arms): Arms {
  const outer = lone(arms);
  const only = outer?.body.length === 1 ? outer.body[0] : undefined;
  const inner = only?.type === "branch" ? lone(only.arms) : null;
  if (outer === null || inner === null) return arms;
  const labels = [outer.label, inner.label].filter((label) => label !== undefined);
  return [
    {
      condition: clip(`${grouped(outer.condition!)} && ${grouped(inner.condition!)}`),
      ...labelled(labels.length === 0 ? undefined : clip(labels.join(" · "))),
      body: inner.body,
    },
    { condition: null, body: [] },
  ];
}

const continues = (body: ReadonlyArray<WorkflowMachineNode>): boolean => {
  const last = body.at(-1);
  if (last === undefined) return true;
  if (last.type === "end") return false;
  if (last.type === "branch") return last.arms.some((arm) => continues(arm.body));
  return true;
};

export function workflowMachines(file: string, source: string): ReadonlyArray<WorkflowMachine> {
  let program: Babel.File;
  try {
    program = parse(source, {
      sourceType: "module",
      plugins: ["typescript"],
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    });
  } catch {
    return [];
  }
  const scope = workflowScopeOf(file);
  const top = program.program.body;

  // What the file calls the T3 functions, and what its top-level names hold.
  const api = new Map<string, Api>();
  const consts = new Map<string, string | number>();
  const functions = new Map<string, Fn>();
  const workflowBindings = new Map<string, string>();
  for (const statement of top) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      functions.set(declaration.id.name, declaration);
    }
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const declarator of declaration.declarations) {
      const init = declarator.init;
      if (!init) continue;
      if (
        declarator.id.type === "ObjectPattern" &&
        init.type === "Identifier" &&
        init.name === "T3"
      ) {
        for (const property of declarator.id.properties) {
          if (
            property.type === "ObjectProperty" &&
            property.key.type === "Identifier" &&
            property.value.type === "Identifier" &&
            API_NAMES.includes(property.key.name)
          ) {
            api.set(property.value.name, property.key.name as Api);
          }
        }
        continue;
      }
      if (declarator.id.type !== "Identifier") continue;
      const name = declarator.id.name;
      if (init.type === "StringLiteral" || init.type === "NumericLiteral") {
        consts.set(name, init.value);
      } else if (init.type === "TemplateLiteral" && init.expressions.length === 0) {
        consts.set(name, init.quasis.map((quasi) => quasi.value.cooked ?? "").join(""));
      } else if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") {
        functions.set(name, init);
      }
    }
  }
  // A file that does not take them from `T3` is read as if it used their own names.
  if (api.size === 0) for (const name of API_NAMES) api.set(name, name as Api);

  const apiOf = (callee: Babel.Node): Api | undefined => {
    if (callee.type === "Identifier") return api.get(callee.name);
    if (callee.type !== "MemberExpression" || callee.computed) return undefined;
    if (callee.property.type !== "Identifier") return undefined;
    const property = callee.property.name;
    if (callee.object.type === "Identifier" && callee.object.name === "T3") {
      return API_NAMES.includes(property) ? (property as Api) : undefined;
    }
    // `step.try(...)` and `agent.try(...)` are the same states.
    const base = apiOf(callee.object);
    return base !== undefined && property === "try" && base in STATE_KINDS ? base : undefined;
  };
  const effectCall = (callee: Babel.Node): string | undefined =>
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Effect" &&
    callee.property.type === "Identifier"
      ? callee.property.name
      : undefined;

  /** The code as written, with the file's constants filled in and its spacing collapsed. */
  const text = (node: Babel.Node): string => {
    const start = node.start ?? 0;
    const replacements: Array<{ start: number; end: number; value: string }> = [];
    const visit = (current: Babel.Node, parent: Babel.Node | null) => {
      if (current.type === "Identifier" && consts.has(current.name)) {
        const property =
          (parent?.type === "MemberExpression" &&
            !parent.computed &&
            parent.property === current) ||
          (parent?.type === "ObjectProperty" && !parent.computed && parent.key === current);
        if (!property) {
          const value = consts.get(current.name)!;
          replacements.push({
            start: (current.start ?? 0) - start,
            end: (current.end ?? 0) - start,
            value: typeof value === "string" ? JSON.stringify(value) : String(value),
          });
        }
      }
      for (const child of childrenOf(current)) visit(child, current);
    };
    visit(node, null);
    let written = source.slice(start, node.end ?? start);
    for (const replacement of replacements.toSorted((a, b) => b.start - a.start)) {
      written =
        written.slice(0, replacement.start) + replacement.value + written.slice(replacement.end);
    }
    return clip(written.replace(/\s+/g, " ").trim());
  };

  /** A name argument as a person reads it, and the step names it can stand for. */
  const named = (node: Babel.Node | undefined): { name: string; match: string | null } => {
    if (node === undefined) return { name: "?", match: null };
    if (node.type === "StringLiteral") return { name: node.value, match: node.value };
    if (node.type === "Identifier" && typeof consts.get(node.name) === "string") {
      const value = consts.get(node.name) as string;
      return { name: value, match: value };
    }
    if (node.type === "TemplateLiteral") {
      const parts = node.quasis.map((quasi) => quasi.value.cooked ?? "");
      return {
        name: clip(
          parts
            .map((part, at) =>
              at < node.expressions.length ? `${part}{${text(node.expressions[at]!)}}` : part,
            )
            .join(""),
        ),
        match: parts.join("*"),
      };
    }
    return { name: text(node), match: null };
  };

  const labelIn = (options: Babel.Node | undefined): string | undefined => {
    if (options?.type !== "ObjectExpression") return undefined;
    const value = options.properties.find(
      (property): property is Babel.ObjectProperty =>
        property.type === "ObjectProperty" &&
        !property.computed &&
        ((property.key.type === "Identifier" && property.key.name === "label") ||
          (property.key.type === "StringLiteral" && property.key.value === "label")),
    )?.value;
    if (value === undefined) return undefined;
    const label = named(value).name.trim();
    return label === "" ? undefined : label;
  };

  const workflowNameOf = (node: Babel.Node | undefined): string | undefined => {
    if (node?.type === "Identifier") return workflowBindings.get(node.name);
    if (
      node?.type === "CallExpression" &&
      apiOf(node.callee) === "workflow" &&
      node.arguments[0]?.type === "StringLiteral"
    ) {
      return scopedWorkflowName(scope, node.arguments[0].value);
    }
    return undefined;
  };

  // Functions of the file that run steps, which a body calling one shows as a single state.
  const runsSteps = new Map<string, boolean>();
  const stepsInside = (name: string): boolean => {
    const known = runsSteps.get(name);
    if (known !== undefined) return known;
    runsSteps.set(name, false);
    const found = (node: Babel.Node): boolean =>
      (node.type === "CallExpression" &&
        (() => {
          const kind = apiOf(node.callee);
          if (kind !== undefined && kind in STATE_KINDS) return true;
          return node.callee.type === "Identifier" && functions.has(node.callee.name)
            ? stepsInside(node.callee.name)
            : false;
        })()) ||
      childrenOf(node).some(found);
    const fn = functions.get(name);
    const result = fn !== undefined && found(fn.body);
    runsSteps.set(name, result);
    return result;
  };

  const expression = (node: Babel.Node | null | undefined, walk: Walk): Body => {
    if (!node || walk.depth > MAX_DEPTH) return [];
    const deeper = { ...walk, depth: walk.depth + 1 };
    if (isFunction(node)) {
      const inner = { ...deeper, nested: true };
      return node.body.type === "BlockStatement"
        ? block(node.body.body, inner)
        : expression(node.body, inner);
    }
    if (node.type === "ConditionalExpression") {
      const yes = expression(node.consequent, deeper);
      const no = expression(node.alternate, deeper);
      const test = expression(node.test, deeper);
      if (yes.length === 0 && no.length === 0) return test;
      return [
        ...test,
        {
          type: "branch",
          line: lineOf(node),
          arms: [
            { condition: text(node.test), ...labelled(labelBefore(node, node.test)), body: yes },
            { condition: null, body: no },
          ],
        },
      ];
    }
    if (node.type !== "CallExpression") {
      return childrenOf(node).flatMap((child) => expression(child, deeper));
    }
    const kind = apiOf(node.callee);
    if (kind !== undefined && kind in STATE_KINDS) {
      const child = kind === "invoke" ? workflowNameOf(node.arguments[1]) : undefined;
      const label = labelIn(node.arguments[OPTIONS_AT[kind]!]);
      return [
        {
          type: "state",
          kind: STATE_KINDS[kind]!,
          ...named(node.arguments[0]),
          ...labelled(label),
          line: lineOf(node),
          ...(child === undefined ? {} : { child }),
        },
      ];
    }
    if (kind === "stop" || kind === "skip") {
      const reason = node.arguments[0];
      return [
        {
          type: "end",
          line: lineOf(node),
          outcome: kind,
          ...(reason === undefined ? {} : { detail: named(reason).name }),
        },
      ];
    }
    if (kind === "within") return expression(node.arguments[2], deeper);
    if (node.callee.type === "Identifier" && functions.has(node.callee.name)) {
      if (stepsInside(node.callee.name)) {
        return [
          {
            type: "state",
            kind: "code",
            name: node.callee.name,
            match: null,
            line: lineOf(node),
          },
        ];
      }
    }
    const effect = effectCall(node.callee);
    if (effect === "all" || effect === "forEach") return together(node, effect, deeper);
    return childrenOf(node).flatMap((child) => expression(child, deeper));
  };

  /** `Effect.all` and `Effect.forEach`: arms side by side when they run at once. */
  const together = (node: Babel.CallExpression, effect: "all" | "forEach", walk: Walk): Body => {
    const options = node.arguments[effect === "all" ? 1 : 2];
    const concurrency =
      options?.type === "ObjectExpression"
        ? options.properties.find(
            (property): property is Babel.ObjectProperty =>
              property.type === "ObjectProperty" &&
              property.key.type === "Identifier" &&
              property.key.name === "concurrency",
          )?.value
        : undefined;
    const atOnce =
      concurrency !== undefined &&
      !(concurrency.type === "NumericLiteral" && concurrency.value <= 1);
    const first = node.arguments[0];
    if (effect === "forEach") {
      const body = expression(node.arguments[1], walk);
      if (body.length === 0) return expression(first, walk);
      const fn = node.arguments[1];
      const item = fn !== undefined && isFunction(fn) && fn.params[0] ? text(fn.params[0]) : "_";
      const items = first === undefined ? "?" : text(first);
      return atOnce
        ? [{ type: "parallel", line: lineOf(node), each: true, arms: [body] }]
        : [{ type: "loop", line: lineOf(node), condition: `${item} of ${items}`, body }];
    }
    if (!atOnce) return childrenOf(node).flatMap((child) => expression(child, walk));
    const elements =
      first?.type === "ArrayExpression"
        ? first.elements.filter((element) => element !== null)
        : first?.type === "ObjectExpression"
          ? first.properties.map((property) =>
              property.type === "ObjectProperty" ? property.value : property,
            )
          : null;
    if (elements === null) {
      const body = expression(first, walk);
      return body.length === 0
        ? []
        : [{ type: "parallel", line: lineOf(node), each: true, arms: [body] }];
    }
    const arms = elements.map((element) => expression(element, walk)).filter((arm) => arm.length);
    if (arms.length <= 1) return arms[0] ?? [];
    return [{ type: "parallel", line: lineOf(node), each: false, arms }];
  };

  const loop = (
    node: Babel.Node,
    condition: string,
    inner: Babel.Statement,
    before: Body,
    walk: Walk,
  ): Body => {
    const body = block([inner], { ...walk, loop: true, depth: walk.depth + 1 });
    if (body.length === 0) return before;
    return [
      ...before,
      { type: "loop", line: lineOf(node), condition, ...labelled(labelBefore(node)), body },
    ];
  };

  const statement = (node: Babel.Statement, walk: Walk): Body => {
    if (walk.depth > MAX_DEPTH) return [];
    const deeper = { ...walk, depth: walk.depth + 1 };
    switch (node.type) {
      case "ExpressionStatement":
        return expression(node.expression, deeper);
      case "VariableDeclaration":
        return node.declarations.flatMap((declarator) => expression(declarator.init, deeper));
      case "ReturnStatement": {
        const body = expression(node.argument, deeper);
        if (walk.nested || !continues(body)) return body;
        return [...body, { type: "end", line: lineOf(node), outcome: "done" }];
      }
      case "ThrowStatement":
        return expression(node.argument, deeper);
      case "BlockStatement":
        return block(node.body, deeper);
      case "LabeledStatement":
        return statement(node.body, deeper);
      case "BreakStatement":
        return walk.loop && !walk.nested
          ? [{ type: "end", line: lineOf(node), outcome: "break" }]
          : [];
      case "ContinueStatement":
        return walk.loop && !walk.nested
          ? [{ type: "end", line: lineOf(node), outcome: "continue" }]
          : [];
      case "IfStatement": {
        const before = expression(node.test, deeper);
        const arms: Array<Arms[number]> = [];
        let current: Babel.Statement | null | undefined = node;
        while (current?.type === "IfStatement") {
          arms.push({
            condition: text(current.test),
            ...labelled(labelBefore(current, current.test)),
            body: statement(current.consequent, deeper),
          });
          current = current.alternate;
        }
        arms.push({ condition: null, body: current ? statement(current, deeper) : [] });
        if (arms.every((arm) => arm.body.length === 0)) return before;
        return [...before, { type: "branch", line: lineOf(node), arms: merged(arms) }];
      }
      case "ForStatement":
        return loop(
          node,
          node.test ? text(node.test) : "",
          node.body,
          node.init ? expression(node.init, deeper) : [],
          walk,
        );
      case "WhileStatement":
      case "DoWhileStatement":
        return loop(node, text(node.test), node.body, [], walk);
      case "ForOfStatement":
      case "ForInStatement": {
        const left =
          node.left.type === "VariableDeclaration"
            ? (node.left.declarations[0]?.id ?? node.left)
            : node.left;
        const condition = `${text(left)} ${node.type === "ForOfStatement" ? "of" : "in"} ${text(node.right)}`;
        return loop(node, condition, node.body, expression(node.right, deeper), walk);
      }
      case "TryStatement": {
        const tried = block(node.block.body, deeper);
        const caught = node.handler ? block(node.handler.body.body, deeper) : [];
        const after = node.finalizer ? block(node.finalizer.body, deeper) : [];
        if (caught.length === 0) return [...tried, ...after];
        return [
          {
            type: "branch",
            line: lineOf(node),
            arms: [
              { condition: null, body: tried },
              { condition: "catch", body: caught },
            ],
          },
          ...after,
        ];
      }
      case "SwitchStatement": {
        const before = expression(node.discriminant, deeper);
        const subject = text(node.discriminant);
        const arms: Array<Arms[number]> = node.cases.map((entry) => {
          const consequent =
            entry.consequent.at(-1)?.type === "BreakStatement"
              ? entry.consequent.slice(0, -1)
              : entry.consequent;
          return {
            condition: entry.test ? `${subject} === ${text(entry.test)}` : null,
            ...labelled(labelBefore(entry, entry.test)),
            body: block(consequent, deeper),
          };
        });
        if (!arms.some((arm) => arm.condition === null)) arms.push({ condition: null, body: [] });
        if (arms.every((arm) => arm.body.length === 0)) return before;
        return [...before, { type: "branch", line: lineOf(node), arms }];
      }
      default:
        return [];
    }
  };

  /** Statements in order, up to the first one no way goes on from. */
  const block = (statements: ReadonlyArray<Babel.Statement>, walk: Walk): Body => {
    const body: Body = [];
    for (const each of statements) {
      body.push(...statement(each, walk));
      if (!continues(body)) break;
    }
    return body;
  };

  const generatorIn = (node: Babel.Node | undefined, depth = 0): Fn | undefined => {
    if (node === undefined || depth > 6) return undefined;
    if (isFunction(node)) {
      if (node.generator) return node;
      return node.body.type === "BlockStatement" ? undefined : generatorIn(node.body, depth + 1);
    }
    if (node.type === "Identifier") return generatorIn(functions.get(node.name), depth + 1);
    if (node.type === "CallExpression") {
      for (const argument of node.arguments) {
        const found = generatorIn(argument, depth + 1);
        if (found) return found;
      }
      return generatorIn(node.callee, depth + 1);
    }
    return undefined;
  };

  const versionOf = (options: Babel.Node | undefined): number | null => {
    if (options?.type !== "ObjectExpression") return null;
    const version = options.properties.find(
      (property): property is Babel.ObjectProperty =>
        property.type === "ObjectProperty" &&
        property.key.type === "Identifier" &&
        property.key.name === "version",
    )?.value;
    if (version?.type === "NumericLiteral") return version.value;
    if (version?.type === "Identifier") {
      const value = consts.get(version.name);
      return typeof value === "number" ? value : null;
    }
    return null;
  };

  const calls: Array<Babel.CallExpression> = [];
  const collect = (node: Babel.Node) => {
    if (
      node.type === "CallExpression" &&
      apiOf(node.callee) === "workflow" &&
      node.arguments[0]?.type === "StringLiteral"
    ) {
      calls.push(node);
    }
    for (const child of childrenOf(node)) collect(child);
  };
  for (const statement of top) {
    collect(statement);
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const declarator of declaration.declarations) {
      const name = declarator.id.type === "Identifier" ? declarator.id.name : undefined;
      const defined = workflowNameOf(declarator.init ?? undefined);
      if (name !== undefined && defined !== undefined) workflowBindings.set(name, defined);
    }
  }

  return calls.flatMap((call) => {
    const generator = generatorIn(call.arguments[2]);
    if (generator === undefined || generator.body.type !== "BlockStatement") return [];
    const name = (call.arguments[0] as Babel.StringLiteral).value;
    return [
      {
        workflow: scopedWorkflowName(scope, name),
        version: versionOf(call.arguments[1]),
        line: lineOf(call),
        body: block(generator.body.body, { loop: false, nested: false, depth: 0 }),
      },
    ];
  });
}

/** `workflowMachines`, read again only when a file's source changes. */
export function cachedWorkflowMachines() {
  const kept = new Map<string, { source: string; machines: ReadonlyArray<WorkflowMachine> }>();
  return (file: string, source: string): ReadonlyArray<WorkflowMachine> => {
    const held = kept.get(file);
    if (held?.source === source) return held.machines;
    const machines = workflowMachines(file, source);
    kept.set(file, { source, machines });
    return machines;
  };
}

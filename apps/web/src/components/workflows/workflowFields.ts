import { parse } from "@babel/parser";
import type * as Babel from "@babel/types";

/**
 * The standard options of the workflows a definitions file declares, read from its source so a
 * form can change them in place: the file stays the one place they are written.
 */

export type FieldJson =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<FieldJson>
  | { readonly [key: string]: FieldJson };

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** What an option is written as: a value, a top-level `const` several places name, or code. */
export type FieldValue =
  | { readonly kind: "literal"; readonly value: FieldJson; readonly line: number }
  | {
      readonly kind: "shared";
      readonly value: FieldJson;
      readonly line: number;
      readonly name: string;
      /** The const's value, which changing changes it for every use. */
      readonly declaration: Span;
      readonly uses: number;
    }
  | { readonly kind: "code"; readonly text: string; readonly line: number };

export interface OptionField {
  readonly property: Span;
  readonly value: Span;
  readonly shorthand: boolean;
  readonly written: FieldValue;
}

/** An options object written out in the file. */
export interface OptionsObject {
  readonly span: Span;
  readonly line: number;
  readonly fields: Readonly<Record<string, OptionField>>;
  /** It spreads another object in, which may set what the form shows as unset. */
  readonly spreads: boolean;
  /** Its last member of any kind, which a new field goes after. */
  readonly lastMember: Span | null;
}

export type FormTrigger =
  | { readonly kind: "every"; readonly interval: string; readonly source?: string }
  | {
      readonly kind: "daily";
      readonly time: string;
      readonly weekdays: ReadonlyArray<number> | null;
      readonly source?: string;
    }
  | { readonly kind: "webhook"; readonly name: string; readonly source?: string }
  | { readonly kind: "code"; readonly source: string };

export interface FormAgentStep {
  readonly name: string;
  readonly line: number;
  /** Null when the options are not an object written in place, such as a conditional. */
  readonly options: OptionsObject | null;
}

export interface FormWorkflow {
  readonly name: string;
  readonly line: number;
  readonly options: OptionsObject | null;
  /** What runs start with, which decides the triggers it can take. */
  readonly payload: "tick" | "webhook" | "other";
  /** Null when there are none; `code` when the list is not written out in place. */
  readonly triggers: ReadonlyArray<FormTrigger> | "code" | null;
  readonly agents: ReadonlyArray<FormAgentStep>;
}

export type DefinitionForm =
  | { readonly ok: true; readonly workflows: ReadonlyArray<FormWorkflow> }
  | { readonly ok: false; readonly message: string; readonly line: number | null };

type Node = Babel.Node;

const spanOf = (node: Node): Span => ({ start: node.start ?? 0, end: node.end ?? 0 });
const lineOf = (node: Node) => node.loc?.start.line ?? 1;

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string";

const SKIPPED_KEYS = new Set(["loc", "start", "end", "extra", "range"]);

function walk(node: Node, visit: (node: Node, parent: Node | null) => void, parent: Node | null) {
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (SKIPPED_KEYS.has(key) || key.endsWith("Comments")) continue;
    const child = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(child)) {
      for (const item of child) if (isNode(item)) walk(item, visit, node);
    } else if (isNode(child)) {
      walk(child, visit, node);
    }
  }
}

const unwrap = (node: Node): Node =>
  node.type === "TSAsExpression" ||
  node.type === "TSSatisfiesExpression" ||
  node.type === "TSNonNullExpression" ||
  node.type === "ParenthesizedExpression"
    ? unwrap(node.expression)
    : node;

const keyName = (key: Node, computed: boolean): string | null =>
  computed
    ? key.type === "StringLiteral"
      ? key.value
      : null
    : key.type === "Identifier"
      ? key.name
      : key.type === "StringLiteral"
        ? key.value
        : null;

/** The value an expression is when it is written out whole, or undefined. */
function literalOf(input: Node): FieldJson | undefined {
  const node = unwrap(input);
  switch (node.type) {
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
      return node.value;
    case "NullLiteral":
      return null;
    case "TemplateLiteral":
      return node.expressions.length === 0
        ? (node.quasis[0]?.value.cooked ?? undefined)
        : undefined;
    case "UnaryExpression": {
      const inner = node.argument.type === "NumericLiteral" ? node.argument.value : undefined;
      return node.operator === "-" && inner !== undefined ? -inner : undefined;
    }
    case "ArrayExpression": {
      const items: Array<FieldJson> = [];
      for (const element of node.elements) {
        if (element === null || element.type === "SpreadElement") return undefined;
        const value = literalOf(element);
        if (value === undefined) return undefined;
        items.push(value);
      }
      return items;
    }
    case "ObjectExpression": {
      const entries: Record<string, FieldJson> = {};
      for (const property of node.properties) {
        if (property.type !== "ObjectProperty" || property.shorthand) return undefined;
        const key = keyName(property.key, property.computed);
        const value = literalOf(property.value);
        if (key === null || value === undefined) return undefined;
        entries[key] = value;
      }
      return entries;
    }
    default:
      return undefined;
  }
}

/** The names a pattern binds. */
function boundNames(pattern: Node | null | undefined, into: Array<string>) {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      into.push(pattern.name);
      return;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        boundNames(property.type === "RestElement" ? property.argument : property.value, into);
      }
      return;
    case "ArrayPattern":
      for (const element of pattern.elements) boundNames(element, into);
      return;
    case "RestElement":
      boundNames(pattern.argument, into);
      return;
    case "AssignmentPattern":
      boundNames(pattern.left, into);
      return;
    case "TSParameterProperty":
      boundNames(pattern.parameter, into);
      return;
    default:
      return;
  }
}

interface Scope {
  readonly source: string;
  /** Top-level consts, by name, that are declared nowhere else in the file. */
  readonly constants: ReadonlyMap<string, Babel.Expression>;
  readonly uses: ReadonlyMap<string, number>;
}

function scopeOf(program: Babel.Program, source: string): Scope {
  const topLevel = new Map<string, Babel.Expression>();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === "Identifier" && declarator.init) {
        topLevel.set(declarator.id.name, declarator.init);
      }
    }
  }
  const declared = new Map<string, number>();
  const uses = new Map<string, number>();
  const count = (map: Map<string, number>, name: string) => map.set(name, (map.get(name) ?? 0) + 1);
  // Identifiers that are names of something, not reads of a binding.
  const notReads = new Set<Node>();
  walk(
    program,
    (node) => {
      const names: Array<string> = [];
      switch (node.type) {
        case "VariableDeclarator":
          boundNames(node.id, names);
          walk(node.id, (inner) => notReads.add(inner), null);
          break;
        case "FunctionDeclaration":
        case "FunctionExpression":
        case "ArrowFunctionExpression":
        case "ObjectMethod":
        case "ClassMethod":
          if ((node.type === "ObjectMethod" || node.type === "ClassMethod") && !node.computed) {
            notReads.add(node.key);
          }
          if ("id" in node && node.id) names.push(node.id.name);
          for (const param of node.params) {
            boundNames(param, names);
            walk(param, (inner) => notReads.add(inner), null);
          }
          break;
        case "ClassDeclaration":
          if (node.id) names.push(node.id.name);
          break;
        case "CatchClause":
          boundNames(node.param, names);
          break;
        case "ImportSpecifier":
        case "ImportDefaultSpecifier":
        case "ImportNamespaceSpecifier":
          names.push(node.local.name);
          notReads.add(node.local);
          break;
        case "ObjectProperty":
        case "ClassProperty":
          if (!node.computed) notReads.add(node.key);
          break;
        case "MemberExpression":
        case "OptionalMemberExpression":
          if (!node.computed) notReads.add(node.property);
          break;
        default:
          break;
      }
      for (const name of names) count(declared, name);
    },
    null,
  );
  walk(
    program,
    (node) => {
      if (node.type === "Identifier" && !notReads.has(node)) count(uses, node.name);
    },
    null,
  );
  const constants = new Map<string, Babel.Expression>();
  for (const [name, init] of topLevel) {
    if (declared.get(name) === 1) constants.set(name, init);
  }
  return { source, constants, uses };
}

function writtenAs(node: Node, scope: Scope): FieldValue {
  const line = lineOf(node);
  const literal = literalOf(node);
  if (literal !== undefined) return { kind: "literal", value: literal, line };
  const inner = unwrap(node);
  if (inner.type === "Identifier") {
    const init = scope.constants.get(inner.name);
    const value = init === undefined ? undefined : literalOf(init);
    if (init !== undefined && value !== undefined) {
      return {
        kind: "shared",
        value,
        line,
        name: inner.name,
        declaration: spanOf(init),
        uses: scope.uses.get(inner.name) ?? 0,
      };
    }
  }
  return { kind: "code", text: scope.source.slice(node.start ?? 0, node.end ?? 0), line };
}

function optionsOf(node: Node | undefined, scope: Scope): OptionsObject | null {
  if (node === undefined) return null;
  const object = unwrap(node);
  if (object.type !== "ObjectExpression") return null;
  const fields: Record<string, OptionField> = {};
  let spreads = false;
  for (const property of object.properties) {
    if (property.type === "SpreadElement") {
      spreads = true;
      continue;
    }
    if (property.type !== "ObjectProperty") continue;
    const key = keyName(property.key, property.computed);
    if (key === null) continue;
    fields[key] = {
      property: spanOf(property),
      value: spanOf(property.value),
      shorthand: property.shorthand,
      written: writtenAs(property.value, scope),
    };
  }
  const last = object.properties.at(-1);
  return {
    span: spanOf(object),
    line: lineOf(object),
    fields,
    spreads,
    lastMember: last === undefined ? null : spanOf(last),
  };
}

/** The T3 function a call is to, written as `name(...)` or `T3.name(...)`. */
function calleeName(callee: Node): string | null {
  if (callee.type === "Identifier") return callee.name;
  if (
    (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    const owner = callee.object;
    if (owner.type === "Identifier" && owner.name === "T3") return callee.property.name;
  }
  return null;
}

/** `agent(...)` or `agent.try(...)`, either also as `T3.agent`. */
const isAgentCall = (callee: Node) =>
  calleeName(callee) === "agent" ||
  (callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier" &&
    callee.property.name === "try" &&
    calleeName(callee.object) === "agent");

const textOf = (node: Node, scope: Scope) => scope.source.slice(node.start ?? 0, node.end ?? 0);

function nameOf(node: Node | undefined, scope: Scope): string {
  if (node === undefined) return "";
  const literal = literalOf(node);
  return typeof literal === "string" ? literal : textOf(node, scope);
}

function triggerOf(node: Node | null, scope: Scope): FormTrigger | null {
  if (node === null || node.type === "SpreadElement") {
    return node === null ? null : { kind: "code", source: textOf(node, scope) };
  }
  const source = textOf(node, scope);
  const call = unwrap(node);
  if (call.type !== "CallExpression") return { kind: "code", source };
  const name = calleeName(call.callee);
  const [first, second, ...rest] = call.arguments.map((argument) =>
    argument.type === "SpreadElement" ? undefined : literalOf(argument),
  );
  if (rest.length > 0) return { kind: "code", source };
  if (name === "every" && typeof first === "string" && call.arguments.length === 1) {
    return { kind: "every", interval: first, source };
  }
  if (name === "webhook" && typeof first === "string" && call.arguments.length === 1) {
    return { kind: "webhook", name: first, source };
  }
  if (name === "daily" && typeof first === "string") {
    if (call.arguments.length === 1) return { kind: "daily", time: first, weekdays: null, source };
    const weekdays =
      typeof second === "object" &&
      second !== null &&
      !Array.isArray(second) &&
      Object.keys(second).length === 1
        ? (second as Record<string, FieldJson>).weekdays
        : undefined;
    if (Array.isArray(weekdays) && weekdays.every((day) => typeof day === "number")) {
      return { kind: "daily", time: first, weekdays: weekdays as Array<number>, source };
    }
  }
  return { kind: "code", source };
}

function payloadOf(node: Node | undefined): FormWorkflow["payload"] {
  if (node === undefined) return "other";
  const inner = unwrap(node);
  const name =
    inner.type === "Identifier"
      ? inner.name
      : inner.type === "MemberExpression"
        ? calleeName(inner)
        : null;
  return name === "Tick" ? "tick" : name === "WebhookRequest" ? "webhook" : "other";
}

function workflowOf(call: Babel.CallExpression, scope: Scope): FormWorkflow {
  const [nameArgument, optionsArgument, body] = call.arguments;
  const options = optionsOf(optionsArgument, scope);
  const objectNode = optionsArgument === undefined ? undefined : unwrap(optionsArgument);
  const property = (key: string) =>
    objectNode?.type === "ObjectExpression"
      ? objectNode.properties.findLast(
          (candidate): candidate is Babel.ObjectProperty =>
            candidate.type === "ObjectProperty" &&
            keyName(candidate.key, candidate.computed) === key,
        )
      : undefined;
  const triggersNode = property("triggers")?.value;
  const triggersList = triggersNode === undefined ? undefined : unwrap(triggersNode);
  const triggers =
    triggersList === undefined
      ? null
      : triggersList.type === "ArrayExpression"
        ? triggersList.elements.flatMap((element) => {
            const trigger = triggerOf(element, scope);
            return trigger === null ? [] : [trigger];
          })
        : "code";
  const agents: Array<FormAgentStep> = [];
  if (body !== undefined) {
    walk(
      body,
      (node) => {
        if (node.type !== "CallExpression" || !isAgentCall(node.callee)) return;
        const [stepName, stepOptions] = node.arguments;
        agents.push({
          name: nameOf(stepName, scope),
          line: lineOf(node),
          options: optionsOf(stepOptions, scope),
        });
      },
      null,
    );
  }
  return {
    name: nameOf(nameArgument, scope),
    line: lineOf(call),
    options,
    payload: payloadOf(property("payload")?.value),
    triggers,
    agents,
  };
}

/** Reads the workflows a definitions file declares and how each standard option is written. */
export function readDefinitionForm(source: string): DefinitionForm {
  let file: Babel.File;
  try {
    file = parse(source, {
      sourceType: "module",
      plugins: ["typescript"],
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    });
  } catch (error) {
    const located = error as { message?: unknown; loc?: { line?: unknown } };
    return {
      ok: false,
      message: String(located.message ?? error).replace(/ \(\d+:\d+\)$/, ""),
      line: typeof located.loc?.line === "number" ? located.loc.line : null,
    };
  }
  const scope = scopeOf(file.program, source);
  const workflows: Array<FormWorkflow> = [];
  walk(
    file.program,
    (node) => {
      if (node.type === "CallExpression" && calleeName(node.callee) === "workflow") {
        workflows.push(workflowOf(node, scope));
      }
    },
    null,
  );
  return { ok: true, workflows };
}

// ───────────────────────── writing ─────────────────────────

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A value as source: a string with line breaks as a template literal, so it reads as written. */
export function sourceOf(value: FieldJson): string {
  if (typeof value === "string") {
    if (!value.includes("\n")) return JSON.stringify(value);
    return `\`${value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(sourceOf).join(", ")}]`;
  const entries = Object.entries(value as Record<string, FieldJson>).map(
    ([key, item]) => `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${sourceOf(item)}`,
  );
  return entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
}

export function triggerSource(trigger: FormTrigger): string {
  if (trigger.source !== undefined) return trigger.source;
  switch (trigger.kind) {
    case "code":
      return trigger.source;
    case "every":
      return `T3.every(${JSON.stringify(trigger.interval)})`;
    case "daily":
      return trigger.weekdays === null
        ? `T3.daily(${JSON.stringify(trigger.time)})`
        : `T3.daily(${JSON.stringify(trigger.time)}, { weekdays: ${sourceOf(trigger.weekdays)} })`;
    case "webhook":
      return `T3.webhook(${JSON.stringify(trigger.name)})`;
  }
}

const splice = (source: string, span: Span, text: string) =>
  source.slice(0, span.start) + text + source.slice(span.end);

const lineStart = (source: string, at: number) => source.lastIndexOf("\n", at - 1) + 1;
const indentAt = (source: string, at: number) =>
  /^[ \t]*/.exec(source.slice(lineStart(source, at)))?.[0] ?? "";

function insertField(source: string, options: OptionsObject, key: string, text: string) {
  const written = `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${text}`;
  const last = options.lastMember;
  if (last === null) return splice(source, options.span, `{ ${written} }`);
  // Right after the last member, before its comma, so a trailing comma stays a trailing comma.
  const at = { start: last.end, end: last.end };
  if (!source.slice(last.end, options.span.end - 1).includes("\n")) {
    return splice(source, at, `, ${written}`);
  }
  return splice(source, at, `,\n${indentAt(source, last.start)}${written}`);
}

function removeField(source: string, field: OptionField) {
  let { start, end } = field.property;
  const after = /^[ \t]*,/.exec(source.slice(end));
  if (after) end += after[0].length;
  const before = source.slice(lineStart(source, start), start);
  const rest = /^[ \t]*(\/\/[^\n]*)?\n/.exec(source.slice(end));
  if (before.trim() === "" && rest && !rest[1]) {
    // Alone on its line: the line goes.
    return splice(source, { start: lineStart(source, start), end: end + rest[0].length }, "");
  }
  if (!after) {
    // The last member on a line it shares: its comma is the one before it.
    const previous = /,\s*$/.exec(source.slice(0, start));
    if (previous) start = previous.index;
  } else {
    const spaces = /^[ \t]*/.exec(source.slice(end))?.[0] ?? "";
    end += spaces.length;
  }
  return splice(source, { start, end }, "");
}

/**
 * Writes `key` of `options` as `text`, or takes it out when `text` is undefined. A field that
 * names a shared const changes the const unless `here` asks for this place only.
 */
export function setOptionSource(
  source: string,
  options: OptionsObject,
  key: string,
  text: string | undefined,
  { here = false }: { readonly here?: boolean } = {},
): string {
  const field = options.fields[key];
  if (text === undefined) return field === undefined ? source : removeField(source, field);
  if (field === undefined) return insertField(source, options, key, text);
  if (field.written.kind === "shared" && !here) {
    return splice(source, field.written.declaration, text);
  }
  if (field.shorthand) return splice(source, field.property, `${key}: ${text}`);
  return splice(source, field.value, text);
}

export const setOption = (
  source: string,
  options: OptionsObject,
  key: string,
  value: FieldJson | undefined,
  placement?: { readonly here?: boolean },
) =>
  setOptionSource(
    source,
    options,
    key,
    value === undefined ? undefined : sourceOf(value),
    placement,
  );

/** Writes a workflow's triggers, keeping each one that was not changed as it was written. */
export function setTriggers(
  source: string,
  options: OptionsObject,
  triggers: ReadonlyArray<FormTrigger>,
): string {
  return setOptionSource(
    source,
    options,
    "triggers",
    triggers.length === 0 ? undefined : `[${triggers.map(triggerSource).join(", ")}]`,
    { here: true },
  );
}

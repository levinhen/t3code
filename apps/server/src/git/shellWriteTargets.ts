// Which files a shell command writes, read from its text before it runs. A guess on purpose: what it
// cannot read (globs, command substitution, a script stored on disk) is left out, never blocked.
import type * as Path from "effect/Path";

export interface WriteTarget {
  readonly path: string;
  /** `tree`: everything under `path`, as with `rm -r`. `checkout`: the checkout holding `path`. */
  readonly scope: "file" | "tree" | "checkout";
}

interface ShellContext {
  readonly cwd: string;
  readonly home: string;
  readonly path: Path.Path;
}

type WordPart = string | { readonly variable: string };

interface Word {
  readonly parts: ReadonlyArray<WordPart>;
  /** Holds a glob or a command substitution, so its text is unknown. */
  readonly opaque: boolean;
}

type Token =
  | { readonly type: "word"; readonly word: Word }
  | { readonly type: "write"; readonly word: Word }
  | { readonly type: "heredoc"; readonly body: { text: string } }
  | { readonly type: "end" }
  | { readonly type: "open" }
  | { readonly type: "close" };

const VARIABLE = /^\{?([A-Za-z_]\w*)\}?/;

function endOfSubstitution(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") index++;
    else if (char === "'") {
      const close = source.indexOf("'", index + 1);
      if (close === -1) return source.length;
      index = close;
    } else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return index;
  }
  return source.length;
}

function tokenize(source: string): ReadonlyArray<Token> {
  const tokens: Array<Token> = [];
  const waitingHeredocs: Array<{ delimiter: string; tabs: boolean; body: { text: string } }> = [];
  let parts: Array<WordPart> = [];
  let started = false;
  let opaque = false;
  let next: "word" | "write" | "skip" | "heredoc" | "heredoc-tabs" = "word";

  const add = (text: string) => {
    started = true;
    const last = parts.at(-1);
    if (typeof last === "string") parts[parts.length - 1] = last + text;
    else parts.push(text);
  };
  const endWord = () => {
    if (!started) return;
    const word: Word = { parts, opaque };
    if (next === "heredoc" || next === "heredoc-tabs") {
      const body = { text: "" };
      waitingHeredocs.push({
        delimiter: parts.filter((part) => typeof part === "string").join(""),
        tabs: next === "heredoc-tabs",
        body,
      });
      tokens.push({ type: "heredoc", body });
    } else if (next !== "skip") {
      tokens.push({ type: next, word });
    }
    parts = [];
    started = false;
    opaque = false;
    next = "word";
  };
  /** Reads the expansion at `$`; returns the index of its last character. */
  const expansion = (index: number): number => {
    started = true;
    if (source[index + 1] === "(") {
      opaque = true;
      return endOfSubstitution(source, index + 1);
    }
    const rest = source.slice(index + 1, index + 80);
    const name = VARIABLE.exec(rest);
    if (name === null || rest.startsWith("{") !== name[0].endsWith("}")) {
      if (rest.startsWith("{")) {
        opaque = true;
        const close = source.indexOf("}", index);
        return close === -1 ? source.length : close;
      }
      if (/^[\d@*#?$!'-]/.test(rest)) opaque = true;
      else add("$");
      return index;
    }
    parts.push({ variable: name[1] ?? "" });
    return index + name[0].length;
  };

  for (let index = 0; index < source.length; index++) {
    const char = source[index] ?? "";
    const following = source[index + 1];
    if (char === "\n") {
      endWord();
      tokens.push({ type: "end" });
      for (const heredoc of waitingHeredocs.splice(0)) {
        const lines: Array<string> = [];
        while (index < source.length) {
          const lineEnd = source.indexOf("\n", index + 1);
          const line = source.slice(index + 1, lineEnd === -1 ? source.length : lineEnd);
          index = lineEnd === -1 ? source.length : lineEnd;
          if ((heredoc.tabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) break;
          lines.push(line);
        }
        heredoc.body.text = lines.join("\n");
      }
    } else if (/\s/.test(char)) {
      endWord();
    } else if (char === "\\") {
      if (following !== undefined && following !== "\n") add(following);
      index++;
    } else if (char === "'") {
      const close = source.indexOf("'", index + 1);
      add(source.slice(index + 1, close === -1 ? source.length : close));
      index = close === -1 ? source.length : close;
    } else if (char === '"') {
      add("");
      for (index++; index < source.length && source[index] !== '"'; index++) {
        const inner = source[index] ?? "";
        if (inner === "\\") {
          const escaped = source[++index] ?? "";
          if (escaped !== "\n") add(/["\\$`]/.test(escaped) ? escaped : `\\${escaped}`);
        } else if (inner === "$") {
          index = expansion(index);
        } else {
          if (inner === "`") opaque = true;
          add(inner);
        }
      }
    } else if (char === "$") {
      index = expansion(index);
    } else if (char === "`") {
      started = true;
      opaque = true;
      const close = source.indexOf("`", index + 1);
      index = close === -1 ? source.length : close;
    } else if (char === "#" && !started) {
      const lineEnd = source.indexOf("\n", index);
      index = lineEnd === -1 ? source.length : lineEnd - 1;
    } else if (char === "<" || char === ">" || (char === "&" && following === ">")) {
      // `2>` and the like: the digits name a stream, not an argument.
      const only = parts[0];
      if (started && parts.length === 1 && typeof only === "string" && /^\d+$/.test(only)) {
        parts = [];
        started = false;
      }
      endWord();
      const operator = /^(?:<<<|<<-|<<|<\(|>\(|<&|<>|<|&>>|&>|>>|>\||>&|>)/.exec(
        source.slice(index, index + 3),
      )?.[0];
      if (operator === undefined) continue;
      if (operator === "<(" || operator === ">(") {
        started = true;
        opaque = true;
        index = endOfSubstitution(source, index + 1);
        continue;
      }
      index += operator.length - 1;
      next =
        operator === "<<"
          ? "heredoc"
          : operator === "<<-"
            ? "heredoc-tabs"
            : operator.startsWith("<") ||
                (operator === ">&" && /[\d-]/.test(source[index + 1] ?? ""))
              ? "skip"
              : "write";
    } else if (char === "(" || char === ")") {
      endWord();
      tokens.push({ type: "end" }, { type: char === "(" ? "open" : "close" });
    } else if (char === ";" || char === "|" || char === "&") {
      endWord();
      tokens.push({ type: "end" });
    } else {
      if (
        /[*?[]/.test(char) ||
        (char === "{" && /^\{[^\s}]*[,.][^\s}]*\}/.test(source.slice(index)))
      )
        opaque = true;
      add(char);
    }
  }
  endWord();
  tokens.push({ type: "end" });
  return tokens;
}

const PREFIXES = new Set(
  "then do else elif if while until ! { time sudo command builtin env nohup exec".split(" "),
);
const INTERPRETER = /^(?:python[\d.]*|node|bun|deno|ruby|tsx)$/;
const SHELL = /^(?:ba|z|da|k)?sh$/;
const SCRIPT_WRITES =
  /\.write(?:_text|_bytes|lines)?\(|\bopen\([^)\n]*,\s*(?:mode\s*=\s*)?["'](?:[wax]|r\+)|writeFile|appendFile|outputFile|\bos\.(?:remove|replace)\(|\bshutil\.\w+\(|\b(?:unlink|rename|rm|cp|copyFile)(?:Sync)?\(/;
const QUOTED_PATH = /(["'`])([\w@.~+/ [\]-]*[./][\w@.~+/ [\]-]*)\1/g;

const isFlag = (word: string) => word.startsWith("-") && word.length > 1;

/** The files among `arguments_`: all but flags, a flag's value, and a leading script. */
function operands(
  arguments_: ReadonlyArray<string>,
  options: { readonly script?: RegExp; readonly valueFlags?: RegExp } = {},
): ReadonlyArray<string> {
  const files: Array<string> = [];
  let scriptGiven = options.script === undefined;
  let literal = false;
  for (let index = 0; index < arguments_.length; index++) {
    const argument = arguments_[index] ?? "";
    if (argument === "") continue;
    if (!literal && argument === "--") literal = true;
    else if (!literal && isFlag(argument)) {
      if (options.script?.test(argument)) {
        scriptGiven = true;
        index++;
      } else if (options.valueFlags?.test(argument)) index++;
    } else if (!scriptGiven) scriptGiven = true;
    else files.push(argument);
  }
  return files;
}

interface GitWrite {
  readonly paths: ReadonlyArray<string>;
  readonly wholeCheckout: boolean;
}

function gitWrite(subcommand: string, arguments_: ReadonlyArray<string>): GitWrite {
  const has = (...flags: ReadonlyArray<string>) => flags.some((flag) => arguments_.includes(flag));
  const separator = arguments_.indexOf("--");
  const files = separator === -1 ? operands(arguments_) : arguments_.slice(separator + 1);
  const some = (paths: ReadonlyArray<string>): GitWrite => ({ paths, wholeCheckout: false });
  const all: GitWrite = { paths: [], wholeCheckout: true };
  switch (subcommand) {
    case "restore":
      return has("--staged", "-S") && !has("--worktree", "-W")
        ? some([])
        : some(
            separator === -1 ? operands(arguments_, { valueFlags: /^(?:-s|--source)$/ }) : files,
          );
    case "checkout":
      return has("-b", "-B", "--orphan")
        ? some([])
        : has("-f", "--force") && files.length === 0
          ? all
          : some(files);
    case "rm":
      return has("--cached") ? some([]) : some(files);
    case "mv":
      return some(files);
    case "reset":
      return has("--hard") ? all : some([]);
    case "clean":
      return arguments_.some((argument) => /^-[a-z]*f|^--force$/i.test(argument)) &&
        !arguments_.some((argument) => /^-[a-z]*n|^--dry-run$/.test(argument))
        ? files.length > 0
          ? some(files)
          : all
        : some([]);
    case "stash": {
      const [action = "push"] = arguments_;
      if (!isFlag(action) && action !== "push" && action !== "save") return some([]);
      return separator === -1 ? all : some(files);
    }
    default:
      return some([]);
  }
}

export function shellWriteTargets(
  command: string,
  context: ShellContext,
): ReadonlyArray<WriteTarget> {
  const { home, path } = context;
  const targets = new Map<string, WriteTarget>();
  let cwd: string | undefined = context.cwd;
  let variables: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
    ["HOME", [home]],
    ["PWD", [context.cwd]],
  ]);
  const outer: Array<{ readonly cwd: typeof cwd; readonly variables: typeof variables }> = [];
  /** Heredocs written to a file, run as a script when a later part of the command names it. */
  const writtenScripts = new Map<string, string>();

  const resolve = (file: string, base = cwd) => {
    const expanded = file === "~" || file.startsWith("~/") ? home + file.slice(1) : file;
    return path.isAbsolute(expanded)
      ? path.normalize(expanded)
      : base === undefined
        ? undefined
        : path.resolve(base, expanded);
  };
  const addTarget = (file: string, scope: WriteTarget["scope"] = "file", base = cwd) => {
    const resolved = file === "" ? undefined : resolve(file, base);
    if (resolved === undefined || resolved.startsWith("/dev/")) return;
    targets.set(`${scope}:${resolved}`, { path: resolved, scope });
  };
  /** Every value the word can take; none when a part of it is unknown. */
  const expand = (word: Word): ReadonlyArray<string> => {
    if (word.opaque) return [];
    let values: ReadonlyArray<string> = [""];
    for (const part of word.parts) {
      const choices = typeof part === "string" ? [part] : (variables.get(part.variable) ?? []);
      values = values.flatMap((value) => choices.map((choice) => value + choice)).slice(0, 200);
    }
    return values;
  };
  const assignment = (word: Word) => {
    const [first, ...rest] = word.parts;
    const match = typeof first === "string" ? /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(first) : null;
    return match === null
      ? undefined
      : { name: match[1] ?? "", value: { opaque: word.opaque, parts: [match[2] ?? "", ...rest] } };
  };
  const setVariable = (name: string, values: ReadonlyArray<string>) => {
    variables = new Map(variables).set(name, values);
  };
  const addScript = (script: string) => {
    if (!SCRIPT_WRITES.test(script)) return;
    const literals = [...script.matchAll(QUOTED_PATH)].map((match) => match[2] ?? "");
    // Edit scripts often join a root folder and relative names, so try each against the roots.
    const roots = [cwd, ...literals.filter((literal) => path.isAbsolute(literal)).slice(0, 5)];
    for (const literal of literals.slice(0, 200)) {
      for (const root of path.isAbsolute(literal) ? [cwd] : roots) addTarget(literal, "file", root);
    }
  };

  const run = (
    words: ReadonlyArray<Word>,
    writes: ReadonlyArray<Word>,
    heredocs: ReadonlyArray<string>,
  ) => {
    const written = writes.flatMap(expand);
    for (const file of written) addTarget(file);

    let start = 0;
    for (; start < words.length; start++) {
      const word = words[start]!;
      const assigned = assignment(word);
      if (assigned !== undefined) {
        setVariable(assigned.name, expand(assigned.value));
        continue;
      }
      const [text] = expand(word);
      if (text === undefined || !PREFIXES.has(text)) break;
    }
    const nameWord = words[start];
    if (nameWord === undefined) return;
    const name = path.basename(expand(nameWord)[0] ?? "");
    const argumentWords = words.slice(start + 1);
    if (name === "for") {
      const [variable, , ...values] = argumentWords;
      const [variableName] = variable === undefined ? [] : expand(variable);
      if (variableName !== undefined) setVariable(variableName, values.flatMap(expand));
      return;
    }
    if (name === "export" || name === "local" || name === "readonly") {
      for (const word of argumentWords) {
        const assigned = assignment(word);
        if (assigned !== undefined) setVariable(assigned.name, expand(assigned.value));
      }
      return;
    }
    const args = argumentWords.flatMap(expand);
    if (name === "cat" && written[0] !== undefined && heredocs[0] !== undefined) {
      writtenScripts.set(path.basename(written[0]), heredocs[0]);
      return;
    }
    if (name === "cd") {
      const [folder] = operands(args);
      cwd = argumentWords.length === 0 ? home : folder === undefined ? undefined : resolve(folder);
      if (cwd !== undefined) setVariable("PWD", [cwd]);
      return;
    }
    if (INTERPRETER.test(name)) {
      const inline = args.findIndex((argument) => /^(?:-c|-e|-p|--eval|--print)$/.test(argument));
      if (inline !== -1) addScript(args[inline + 1] ?? "");
      for (const body of heredocs) addScript(body);
      for (const argument of args) {
        const script = writtenScripts.get(path.basename(argument));
        if (script !== undefined) addScript(script);
      }
      return;
    }
    if (SHELL.test(name)) {
      const inline = args.findIndex((argument) => /^-[a-z]*c$/.test(argument));
      const nested = inline === -1 ? heredocs : [args[inline + 1] ?? ""];
      if (cwd === undefined) return;
      for (const script of nested) {
        for (const target of shellWriteTargets(script, { cwd, home, path })) {
          addTarget(target.path, target.scope);
        }
      }
      return;
    }
    switch (name) {
      case "sed":
      case "gsed":
        if (args.some((argument) => /^(?:-[a-zA-Z]*i|--in-place)/.test(argument))) {
          operands(args, { script: /^-[a-zA-Z]*[ef]$|^--expression$|^--file$/ }).forEach((file) =>
            addTarget(file),
          );
        }
        return;
      case "perl":
        if (args.some((argument) => /^-[a-zA-Z0-9]*i/.test(argument))) {
          operands(args, { script: /^-[a-zA-Z0-9]*[eE]$/ }).forEach((file) => addTarget(file));
        }
        return;
      case "tee":
      case "unlink":
        operands(args).forEach((file) => addTarget(file));
        return;
      case "truncate":
        operands(args, { valueFlags: /^(?:-s|--size|-r|--reference)$/ }).forEach((file) =>
          addTarget(file),
        );
        return;
      case "rm": {
        const recursive = args.some((argument) => /^-[a-z]*r|^--recursive$/i.test(argument));
        operands(args).forEach((file) => addTarget(file, recursive ? "tree" : "file"));
        return;
      }
      case "mv":
      case "cp": {
        const files = operands(args);
        const destination = files.at(-1);
        if (destination === undefined || files.length < 2) return;
        addTarget(destination);
        for (const source of files.slice(0, -1)) {
          addTarget(`${destination}/${path.basename(source)}`);
          if (name === "mv") addTarget(source, "tree");
        }
        return;
      }
      case "git": {
        let folder = cwd;
        let index = 0;
        for (; index < args.length && isFlag(args[index] ?? ""); index++) {
          const flag = args[index];
          if (flag !== "-C" && flag !== "-c") continue;
          index++;
          if (flag === "-C") folder = resolve(args[index] ?? "", folder);
        }
        const write = gitWrite(args[index] ?? "", args.slice(index + 1));
        for (const file of write.paths) addTarget(file, "tree", folder);
        if (write.wholeCheckout) addTarget(".", "checkout", folder);
        return;
      }
      default:
        if (args.includes("--write") || args.includes("--fix") || args.includes("--in-place")) {
          operands(args)
            .filter((argument) => /[./]/.test(argument))
            .forEach((file) => addTarget(file));
        }
    }
  };

  let words: Array<Word> = [];
  let writes: Array<Word> = [];
  let heredocs: Array<{ readonly text: string }> = [];
  for (const token of tokenize(command)) {
    if (token.type === "word") words.push(token.word);
    else if (token.type === "write") writes.push(token.word);
    else if (token.type === "heredoc") heredocs.push(token.body);
    else if (token.type === "open") outer.push({ cwd, variables });
    else if (token.type === "close") {
      const restored = outer.pop();
      if (restored !== undefined) ({ cwd, variables } = restored);
    } else {
      if (words.length > 0 || writes.length > 0) {
        run(
          words,
          writes,
          heredocs.map(({ text }) => text),
        );
      }
      words = [];
      writes = [];
      heredocs = [];
    }
  }
  return [...targets.values()];
}

const PATH_TEXT = /[\w@.~+/-]*[./][\w@.~+/-]*/g;

/** Every text in a command that could name a file, for matching against what changed on disk. */
export function shellPathCandidates(
  command: string,
  { cwd, home, path }: ShellContext,
  limit = 200,
): ReadonlyArray<string> {
  const texts = new Set<string>();
  for (const [text] of command.matchAll(PATH_TEXT)) {
    if (/\w/.test(text)) texts.add(text.startsWith("~/") ? home + text.slice(1) : text);
  }
  const folders = [...command.matchAll(/\bcd\s+["']?([^\s"';&|]+)/g)].map((match) =>
    path.resolve(cwd, (match[1] ?? "").replace(/^~(?=\/|$)/, home)),
  );
  const absolute = [...texts].filter((text) => path.isAbsolute(text));
  const roots = [...new Set([cwd, ...folders, ...absolute])].slice(0, 6);
  const candidates = new Set<string>();
  for (const text of texts) {
    for (const root of path.isAbsolute(text) ? [cwd] : roots) {
      candidates.add(path.resolve(root, text));
      if (candidates.size >= limit) return [...candidates];
    }
  }
  return [...candidates];
}

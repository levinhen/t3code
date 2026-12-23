const PLAIN_RUN_END = /["\\]/g;

/**
 * The top-level values of a JSON object, read as its text arrives in pieces cut anywhere. A string
 * can be read before its closing quote; a literal such as `true` reads as its own text.
 */
export class StreamedStrings {
  readonly #values = new Map<string, { text: string; done: boolean }>();
  #depth = 0;
  #key = "";
  #afterColon = false;
  /** Where the characters of the string being read go, or null between strings. */
  #reading: "key" | "value" | "skipped" | null = null;
  #escape = "";

  /** What arrived of a value so far. */
  text(key: string): string {
    return this.#values.get(key)?.text ?? "";
  }

  /** The value once all of it arrived. */
  whole(key: string): string | undefined {
    const value = this.#values.get(key);
    return value?.done ? value.text : undefined;
  }

  push(chunk: string): void {
    let index = 0;
    while (index < chunk.length) {
      index = this.#reading === null ? this.#structure(chunk, index) : this.#string(chunk, index);
    }
  }

  #append(text: string) {
    if (this.#reading === "key") this.#key += text;
    else if (this.#reading !== "skipped") {
      const value = this.#values.get(this.#key);
      if (value) value.text += text;
    }
  }

  #string(chunk: string, index: number): number {
    if (this.#escape !== "") {
      this.#escape += chunk[index];
      if (this.#escape.length === (this.#escape[1] === "u" ? 6 : 2)) {
        try {
          this.#append(String(JSON.parse(`"${this.#escape}"`)));
        } catch {
          // Not an escape JSON has; the agent's own parser will refuse the call.
        }
        this.#escape = "";
      }
      return index + 1;
    }
    const char = chunk[index];
    if (char === "\\") {
      this.#escape = char;
      return index + 1;
    }
    if (char === '"') {
      if (this.#reading === "value") this.#finish();
      this.#reading = null;
      return index + 1;
    }
    PLAIN_RUN_END.lastIndex = index;
    const end = PLAIN_RUN_END.exec(chunk)?.index ?? chunk.length;
    this.#append(chunk.slice(index, end));
    return end;
  }

  #structure(chunk: string, index: number): number {
    const char = chunk[index] ?? "";
    const top = this.#depth === 1;
    if (char === '"') {
      this.#reading = !top ? "skipped" : this.#afterColon ? "value" : "key";
      if (this.#reading === "key") this.#key = "";
      if (this.#reading === "value") this.#values.set(this.#key, { text: "", done: false });
    } else if (char === "{" || char === "[") this.#depth += 1;
    else if (char === "}" || char === "]") {
      if (top) this.#finish();
      this.#depth -= 1;
    } else if (top && char === ":") this.#afterColon = true;
    else if (top && char === ",") {
      this.#finish();
      this.#afterColon = false;
    } else if (top && this.#afterColon && char.trim() !== "") {
      const value = this.#values.get(this.#key);
      if (value === undefined) this.#values.set(this.#key, { text: char, done: false });
      else if (!value.done) value.text += char;
    }
    return index + 1;
  }

  #finish() {
    const value = this.#values.get(this.#key);
    if (value) value.done = true;
  }
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function tryParseLiteral(input: string): ParseResult<unknown> {
  try {
    const parser = new LiteralParser(input);
    const value = parser.parseValue();
    parser.skip();
    if (!parser.done()) throw new Error(`Unexpected text near "${parser.rest()}"`);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function tryParseArguments(input: string): ParseResult<unknown[]> {
  try {
    return { ok: true, value: new LiteralParser(input).parseArguments() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

class LiteralParser {
  private index = 0;

  constructor(private readonly source: string) {}

  parseArguments(): unknown[] {
    this.skip();
    if (this.done()) return [];
    const args: unknown[] = [];
    while (!this.done()) {
      args.push(this.parseValue());
      this.skip();
      if (this.peek() === ",") {
        this.index += 1;
        this.skip();
        if (this.done()) break;
        continue;
      }
      break;
    }
    if (!this.done()) throw new Error(`Unexpected text near "${this.rest()}"`);
    return args;
  }

  parseValue(): unknown {
    this.skip();
    const ch = this.peek();
    if (ch === '"' || ch === "'") return this.parseString(ch);
    if (ch === "`") return this.parseTemplate();
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseObject();
    if (ch === "-" || this.isDigit(ch)) return this.parseNumber();
    return this.parseKeyword();
  }

  done(): boolean {
    return this.index >= this.source.length;
  }

  skip(): void {
    while (!this.done() && /\s/.test(this.peek())) this.index += 1;
  }

  rest(): string {
    return this.source.slice(this.index, this.index + 16);
  }

  private parseArray(): unknown[] {
    this.expect("[");
    const values: unknown[] = [];
    this.skip();
    if (this.peek() === "]") {
      this.index += 1;
      return values;
    }
    while (!this.done()) {
      values.push(this.parseValue());
      this.skip();
      if (this.peek() === ",") {
        this.index += 1;
        this.skip();
        if (this.peek() === "]") {
          this.index += 1;
          return values;
        }
        continue;
      }
      this.expect("]");
      return values;
    }
    throw new Error("Unterminated array");
  }

  private parseObject(): Record<string, unknown> {
    this.expect("{");
    const result: Record<string, unknown> = {};
    this.skip();
    if (this.peek() === "}") {
      this.index += 1;
      return result;
    }
    while (!this.done()) {
      const key = this.parseKey();
      this.skip();
      this.expect(":");
      result[key] = this.parseValue();
      this.skip();
      if (this.peek() === ",") {
        this.index += 1;
        this.skip();
        if (this.peek() === "}") {
          this.index += 1;
          return result;
        }
        continue;
      }
      this.expect("}");
      return result;
    }
    throw new Error("Unterminated object");
  }

  private parseKey(): string {
    this.skip();
    const ch = this.peek();
    if (ch === '"' || ch === "'") return this.parseString(ch);
    if (this.isDigit(ch) || ch === "-") return String(this.parseNumber());
    const match = /^[A-Za-z_$][\w$]*/.exec(this.source.slice(this.index));
    if (!match) throw new Error("Expected an object key");
    this.index += match[0].length;
    return match[0];
  }

  private parseString(quote: string): string {
    this.expect(quote);
    let value = "";
    while (!this.done()) {
      const ch = this.peek();
      if (ch === quote) {
        this.index += 1;
        return value;
      }
      if (ch === "\\") {
        value += this.parseEscape();
        continue;
      }
      if (ch === "\n") throw new Error("Unterminated string");
      value += ch;
      this.index += 1;
    }
    throw new Error("Unterminated string");
  }

  private parseTemplate(): string {
    this.expect("`");
    let value = "";
    while (!this.done()) {
      const ch = this.peek();
      if (ch === "`") {
        this.index += 1;
        return value;
      }
      if (ch === "$" && this.source[this.index + 1] === "{") {
        throw new Error("Template expressions are not supported in @example values");
      }
      if (ch === "\\") {
        value += this.parseEscape();
        continue;
      }
      value += ch;
      this.index += 1;
    }
    throw new Error("Unterminated template");
  }

  private parseEscape(): string {
    this.expect("\\");
    if (this.done()) throw new Error("Unterminated escape");
    const ch = this.peek();
    this.index += 1;
    switch (ch) {
      case "n":
        return "\n";
      case "t":
        return "\t";
      case "r":
        return "\r";
      case "\\":
      case "'":
      case '"':
      case "`":
      case "/":
        return ch;
      case "u": {
        const hex = this.source.slice(this.index, this.index + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error("Invalid unicode escape");
        this.index += 4;
        return String.fromCharCode(Number.parseInt(hex, 16));
      }
      default:
        return ch;
    }
  }

  private parseNumber(): number {
    const start = this.index;
    if (this.peek() === "-") this.index += 1;
    if (!this.isDigit(this.peek())) throw new Error("Invalid number");
    while (this.isDigit(this.peek())) this.index += 1;
    if (this.peek() === "." && this.isDigit(this.source[this.index + 1] ?? "")) {
      this.index += 1;
      while (this.isDigit(this.peek())) this.index += 1;
    }
    if (this.peek() === "e" || this.peek() === "E") {
      this.index += 1;
      if (this.peek() === "+" || this.peek() === "-") this.index += 1;
      if (!this.isDigit(this.peek())) throw new Error("Invalid number");
      while (this.isDigit(this.peek())) this.index += 1;
    }
    const value = Number(this.source.slice(start, this.index));
    if (!Number.isFinite(value)) throw new Error("Invalid number");
    return value;
  }

  private parseKeyword(): unknown {
    const match = /^[A-Za-z_$][\w$]*/.exec(this.source.slice(this.index));
    if (!match) throw new Error(this.done() ? "Expected a value" : `Unexpected "${this.peek()}"`);
    this.index += match[0].length;
    switch (match[0]) {
      case "true":
        return true;
      case "false":
        return false;
      case "null":
        return null;
      case "undefined":
        return undefined;
      default:
        throw new Error(`"${match[0]}" is not a literal. @example arguments must be numbers, strings, booleans, null, arrays, or objects.`);
    }
  }

  private expect(text: string): void {
    if (!this.source.startsWith(text, this.index)) {
      throw new Error(`Expected "${text}"`);
    }
    this.index += text.length;
  }

  private peek(): string {
    return this.source[this.index] ?? "";
  }

  private isDigit(ch: string): boolean {
    return ch >= "0" && ch <= "9";
  }
}

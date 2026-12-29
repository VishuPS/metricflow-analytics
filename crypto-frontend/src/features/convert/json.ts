import { LIMITS } from "../migrate/types";

// A bounded JSON reader retains the original spelling of numbers that JavaScript
// would round. No eval, prototype assignment, reviver-context dependency or coercion.
function decimalKey(raw: string): string {
  const [mantissa, exponent = "0"] = raw.toLowerCase().split("e");
  const negative = mantissa.startsWith("-");
  const [whole, fraction = ""] = mantissa.replace(/^-/, "").split(".");
  let digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let scale = Number(exponent) - fraction.length;
  while (digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    scale++;
  }
  return `${negative ? "-" : ""}${digits}e${scale}`;
}
export function safeNumber(raw: string): number | string {
  const n = Number(raw);
  if (
    !Number.isFinite(n) ||
    (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
    Object.is(n, -0)
  )
    return raw;
  return decimalKey(raw) === decimalKey(String(n)) ? n : raw;
}
export function parseExactJSON(text: string, warnings: Set<string>): unknown {
  const numberToken = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  let at = 0,
    nodes = 0;
  const fail = (): never => {
    throw Error(
      "Malformed JSON. Use an array of objects with unique property names.",
    );
  };
  const whitespace = () => {
    while (/[\t\r\n ]/.test(text[at] ?? "!") && at < text.length) at++;
  };
  function string(): string {
    const start = at++;
    while (at < text.length) {
      const c = text[at++];
      if (c === "\\") {
        at++;
        continue;
      }
      if (c === '"') {
        const value: unknown = JSON.parse(text.slice(start, at));
        if (
          typeof value !== "string" ||
          value.length > LIMITS.cellChars ||
          value.includes("\0")
        )
          throw Error(
            "JSON string exceeds cell safety limits or contains NUL.",
          );
        return value;
      }
    }
    return fail();
  }
  function value(depth: number): unknown {
    if (depth > 16 || ++nodes > LIMITS.cells * 3)
      throw Error("JSON exceeds nesting or node safety limits.");
    whitespace();
    const c = text[at];
    if (c === '"') return string();
    if (c === "[" || c === "{") {
      const array = c === "[";
      const out: unknown[] | Record<string, unknown> = array
        ? []
        : Object.create(null);
      at++;
      whitespace();
      if (text[at] === (array ? "]" : "}")) {
        at++;
        return out;
      }
      for (;;) {
        whitespace();
        if (array) (out as unknown[]).push(value(depth + 1));
        else {
          if (text[at] !== '"') return fail();
          const key = string();
          whitespace();
          if (text[at++] !== ":" || Object.hasOwn(out, key)) return fail();
          (out as Record<string, unknown>)[key] = value(depth + 1);
        }
        whitespace();
        const next = text[at++];
        if (next === (array ? "]" : "}")) return out;
        if (next !== ",") return fail();
      }
    }
    for (const [token, result] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (text.startsWith(token, at)) {
        at += token.length;
        return result;
      }
    }
    numberToken.lastIndex = at;
    const number = numberToken.exec(text);
    if (!number) return fail();
    if (number[0].length > LIMITS.cellChars)
      throw Error("JSON number exceeds cell safety limits.");
    at += number[0].length;
    const result = safeNumber(number[0]);
    if (typeof result === "string")
      warnings.add(
        "Numbers that would lose precision (including negative zero) are retained as their original text.",
      );
    return result;
  }
  const result = value(0);
  whitespace();
  if (at !== text.length) return fail();
  return result;
}

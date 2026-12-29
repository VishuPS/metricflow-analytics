import { validateTable, convert } from "../convert/engine";
import {
  defaultExport,
  type Cell,
  type Table,
  type Format,
  type ConvertedFile,
} from "../convert/types";
import { LIMITS } from "../migrate/types";
export type DateFormat = "iso" | "dmy" | "mdy";
export const missing = (v: Cell) => v === null || v === undefined || v === "";
export const kind = (v: Cell) =>
  v === null ? "null" : v === undefined ? "missing" : typeof v;
export const key = (v: Cell) => JSON.stringify([kind(v), v]);
export const rowKey = (row: Cell[]) => JSON.stringify(row.map(key));
export function object(
  value: unknown,
  allowed: readonly string[],
  label = "Configuration",
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw Error(`${label}: invalid object or unsupported property.`);
  return value as Record<string, unknown>;
}
export function text(
  value: unknown,
  label: string,
  max: number = LIMITS.cellChars,
): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw Error(`${label}: invalid text.`);
  return value;
}
export function integer(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    !Number.isSafeInteger(value) ||
    Number(value) < min ||
    Number(value) > max
  )
    throw Error(`${label}: choose an integer from ${min} to ${max}.`);
  return Number(value);
}
export function flag(value: unknown, label: string): boolean {
  if (typeof value !== "boolean")
    throw Error(`${label}: expected true or false.`);
  return value;
}
export function choice<T extends string>(
  value: unknown,
  options: readonly T[],
  label: string,
): T {
  if (!options.includes(value as T))
    throw Error(`${label}: unsupported option.`);
  return value as T;
}
export function strings(value: unknown, label: string, max = 100): string[] {
  if (!Array.isArray(value) || value.length > max)
    throw Error(`${label}: invalid list.`);
  const values = value.map((v) => text(v, label));
  if (new Set(values).size !== values.length)
    throw Error(`${label}: duplicate names.`);
  return values;
}
export function cell(value: unknown): Cell {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "string" &&
      value.length <= LIMITS.cellChars &&
      !value.includes("\0")) ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value as Cell;
  throw Error("Unsupported literal cell value.");
}
export function numeric(v: Cell, protectIdentifiers = false): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (
    typeof v !== "string" ||
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)
  )
    return null;
  if (protectIdentifiers && /^[+-]?0\d/.test(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n)))
    return null;
  return n;
}
export function requireNumber(v: Cell): number {
  const n = numeric(v);
  if (n === null)
    throw Error(
      "A finite, representable numeric value is required; identifiers are not rounded automatically.",
    );
  return n;
}
export function dateParts(
  v: Cell,
  format: DateFormat,
): { year: number; month: number; day: number; stamp: number } | null {
  if (typeof v !== "string") return null;
  const match = (
    format === "iso"
      ? /^(\d{4})-(\d{2})-(\d{2})$/
      : /^(\d{2})\/(\d{2})\/(\d{4})$/
  ).exec(v);
  if (!match) return null;
  const year = Number(format === "iso" ? match[1] : match[3]),
    month = Number(
      format === "iso" ? match[2] : format === "dmy" ? match[2] : match[1],
    ),
    day = Number(
      format === "iso" ? match[3] : format === "dmy" ? match[1] : match[2],
    );
  if (year < 1 || year > 9999) return null;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  return d.getUTCFullYear() === year &&
    d.getUTCMonth() + 1 === month &&
    d.getUTCDate() === day
    ? { year, month, day, stamp: d.getTime() }
    : null;
}
export function checkTable(table: Table): Table {
  validateTable(table);
  if (
    table.columns.some((c) => !c.trim()) ||
    new Set(table.columns).size !== table.columns.length ||
    table.rows.some((r) => r.length !== table.columns.length)
  )
    throw Error("Use unique, nonblank headers and rectangular rows.");
  return table;
}
export const cloneTable = (table: Table): Table => ({
  ...table,
  columns: [...table.columns],
  rows: table.rows.map((r) => [...r]),
});
export function column(table: Table, name: string): number {
  const i = table.columns.indexOf(name);
  if (i < 0) throw Error(`Missing column: ${name}`);
  return i;
}
export function newColumn(table: Table, name: string) {
  text(name, "New column");
  if (
    !name.trim() ||
    table.columns.includes(name) ||
    table.columns.length >= LIMITS.columns
  )
    throw Error(
      "New column names must be nonblank, unique and within the 100-column limit.",
    );
}
export function bounds(rows: number, columns: number) {
  if (
    rows > LIMITS.rows ||
    columns > LIMITS.columns ||
    (rows + 1) * columns > LIMITS.cells
  )
    throw Error("Output exceeds 20,000 rows, 100 columns or 250,000 cells.");
}
export const exportTable = (
  table: Table,
  format: Format,
  name = "metrillix-result",
): ConvertedFile =>
  convert(
    {
      filename: name,
      format: "json",
      sheets: [checkTable(table)],
      warnings: [],
    },
    { ...defaultExport, target: format },
  );
export function jsonFile(value: unknown, name: string): ConvertedFile {
  const data = JSON.stringify(value, null, 2);
  if (data.length > LIMITS.zipBytes) throw Error("JSON output exceeds 30 MiB.");
  const bytes = new TextEncoder().encode(data);
  if (bytes.length > LIMITS.zipBytes)
    throw Error("JSON output exceeds 30 MiB.");
  return {
    bytes,
    filename: name,
    mime: "application/json;charset=utf-8",
    warnings: [],
  };
}
export function parseDocument(textValue: string): unknown {
  if (new TextEncoder().encode(textValue).length > 64 * 1024)
    throw Error("Configuration exceeds 64 KiB.");
  return JSON.parse(textValue);
}
export function boundedConfig(value: unknown) {
  const encoded = JSON.stringify(value);
  if (!encoded || new TextEncoder().encode(encoded).length > 65536)
    throw Error("Tool configuration exceeds 64 KiB or is missing.");
}
export function safeName(value: string): string {
  let name = value
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[\uD800-\uDFFF\u202a-\u202e\u2066-\u2069]/gu, "_")
    .replace(/[. ]+$/g, "");
  name = Array.from(name).slice(0, 80).join("");
  if (!name || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name))
    name = `file_${name || "unnamed"}`;
  return name;
}
export function uniqueNames(labels: string[]): string[] {
  const used = new Set<string>();
  return labels.map((label) => {
    const base = safeName(label);
    let result = base,
      index = 2;
    while (used.has(result.toLowerCase())) result = `${base}_${index++}`;
    used.add(result.toLowerCase());
    return result;
  });
}
export const conditionOps = [
  "eq",
  "ne",
  "contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "in",
  "empty",
  "not_empty",
  "date_between",
] as const;
export interface Condition {
  column: string;
  op: (typeof conditionOps)[number];
  value: Cell;
  value2: Cell;
  values: Cell[];
  dateFormat: DateFormat;
}
export const defaultCondition = (name = ""): Condition => ({
  column: name,
  op: "eq",
  value: "",
  value2: "",
  values: [],
  dateFormat: "iso",
});
export function parseCondition(value: unknown): Condition {
  const c = object(
    value,
    ["column", "op", "value", "value2", "values", "dateFormat"],
    "Condition",
  );
  if (!Array.isArray(c.values) || c.values.length > 100)
    throw Error("A category condition supports up to 100 values.");
  const parsed = {
    column: text(c.column, "Condition column"),
    op: choice(c.op, conditionOps, "Condition operation"),
    value: cell(c.value),
    value2: cell(c.value2),
    values: c.values.map(cell),
    dateFormat: choice(
      c.dateFormat,
      ["iso", "dmy", "mdy"] as const,
      "Date format",
    ),
  };
  if (["gt", "gte", "lt", "lte", "between"].includes(parsed.op)) {
    const a = requireNumber(parsed.value);
    if (parsed.op === "between" && requireNumber(parsed.value2) < a)
      throw Error("Condition range is reversed.");
  }
  if (parsed.op === "date_between") {
    const a = dateParts(parsed.value, parsed.dateFormat),
      b = dateParts(parsed.value2, parsed.dateFormat);
    if (!a || !b || a.stamp > b.stamp)
      throw Error("Choose a valid, ordered date range in the selected format.");
  }
  return parsed;
}
export function predicate(
  table: Table,
  input: unknown,
): (row: Cell[]) => boolean {
  const c = parseCondition(input),
    i = column(table, c.column);
  return (row) => {
    const v = row[i];
    switch (c.op) {
      case "eq":
        return key(v) === key(c.value);
      case "ne":
        return key(v) !== key(c.value);
      case "empty":
        return missing(v);
      case "not_empty":
        return !missing(v);
      case "contains":
        return (
          typeof v === "string" &&
          typeof c.value === "string" &&
          v.includes(c.value)
        );
      case "in":
        return c.values.some((x) => key(x) === key(v));
      case "date_between": {
        const d = dateParts(v, c.dateFormat);
        return (
          !!d &&
          d.stamp >= dateParts(c.value, c.dateFormat)!.stamp &&
          d.stamp <= dateParts(c.value2, c.dateFormat)!.stamp
        );
      }
      default: {
        const n = numeric(v);
        if (n === null) return false;
        const a = requireNumber(c.value);
        return c.op === "gt"
          ? n > a
          : c.op === "gte"
            ? n >= a
            : c.op === "lt"
              ? n < a
              : c.op === "lte"
                ? n <= a
                : n >= a && n <= requireNumber(c.value2);
      }
    }
  };
}

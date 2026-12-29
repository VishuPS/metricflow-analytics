import type { Cell, Table } from "../convert/types";
import {
  checkTable,
  boundedConfig,
  cloneTable,
  column,
  newColumn,
  bounds,
  object,
  text,
  strings,
  choice,
  integer,
  cell,
  missing,
  requireNumber,
  rowKey,
  key,
  kind,
  dateParts,
  predicate,
  parseCondition,
  defaultCondition,
  type DateFormat,
} from "../local/data";
export type FieldKind =
  | "column"
  | "columns"
  | "text"
  | "integer"
  | "literal"
  | "condition"
  | "operand"
  | "choice";
export interface Field {
  name: string;
  label: string;
  kind: FieldKind;
  options?: string[];
  default?: unknown;
  min?: number;
  max?: number;
}
const f = (
  name: string,
  label: string,
  kind: FieldKind,
  extra: Partial<Field> = {},
): Field => ({ name, label, kind, ...extra });
const col = f("column", "Column", "column"),
  cols = f("columns", "Columns", "columns"),
  name = f("name", "Output column name", "text", { default: "result" }),
  value = f("value", "Value", "literal", { default: "" }),
  agg = f("aggregate", "Aggregation", "choice", {
    options: ["sum", "count", "mean", "min", "max"],
    default: "sum",
  }),
  dateFormat = f("format", "Date format", "choice", {
    options: ["iso", "dmy", "mdy"],
    default: "iso",
  });
export const operations: Record<string, { label: string; fields: Field[] }> = {
  rename: { label: "Rename column", fields: [col, name] },
  reorder: { label: "Reorder columns", fields: [cols] },
  remove: { label: "Remove columns", fields: [cols] },
  duplicate: { label: "Duplicate column", fields: [col, name] },
  type: {
    label: "Change data type",
    fields: [
      col,
      f("type", "Target type", "choice", {
        options: ["string", "integer", "decimal", "boolean", "date"],
        default: "string",
      }),
      dateFormat,
    ],
  },
  replace: {
    label: "Replace exact values",
    fields: [
      cols,
      f("from", "Original value", "literal", { default: "" }),
      value,
    ],
  },
  fill: { label: "Fill null/missing/empty values", fields: [cols, value] },
  trim: { label: "Trim whitespace", fields: [cols] },
  lower: { label: "Lowercase text", fields: [cols] },
  upper: { label: "Uppercase text", fields: [cols] },
  title: { label: "Title-case text", fields: [cols] },
  split: {
    label: "Split column by delimiter",
    fields: [
      col,
      f("delimiter", "Literal delimiter", "text", { default: "," }),
      f("parts", "Maximum output parts", "integer", {
        default: 2,
        min: 2,
        max: 10,
      }),
      name,
    ],
  },
  combine: {
    label: "Combine columns",
    fields: [
      cols,
      f("delimiter", "Literal delimiter", "text", { default: " " }),
      name,
    ],
  },
  substring: {
    label: "Extract substring",
    fields: [
      col,
      f("start", "Start (zero-based Unicode code points)", "integer", {
        default: 0,
        min: 0,
        max: 16384,
      }),
      f("count", "Code points to keep", "integer", {
        default: 10,
        min: 0,
        max: 16384,
      }),
      name,
    ],
  },
  filter: {
    label: "Filter rows",
    fields: [f("condition", "Filter condition", "condition")],
  },
  sort: {
    label: "Sort rows",
    fields: [
      col,
      f("direction", "Direction", "choice", {
        options: ["asc", "desc"],
        default: "asc",
      }),
    ],
  },
  dedupe: { label: "Remove duplicate rows", fields: [cols] },
  remove_empty: { label: "Remove empty rows", fields: [] },
  keep_first: {
    label: "Keep first N rows",
    fields: [
      f("count", "Rows", "integer", { default: 100, min: 0, max: 20000 }),
    ],
  },
  remove_first: {
    label: "Remove first N rows",
    fields: [f("count", "Rows", "integer", { default: 1, min: 0, max: 20000 })],
  },
  keep_range: {
    label: "Keep row range",
    fields: [
      f("start", "First data row (one-based)", "integer", {
        default: 1,
        min: 1,
        max: 20000,
      }),
      f("count", "Rows", "integer", { default: 100, min: 0, max: 20000 }),
    ],
  },
  keep_ranges: {
    label: "Keep selected row ranges",
    fields: [
      f("ranges", "Inclusive data row ranges (e.g. 1-10,20-30)", "text", {
        default: "1-1",
      }),
    ],
  },
  group: {
    label: "Group and aggregate",
    fields: [
      cols,
      f("valueColumn", "Numeric value column (unused for count)", "column"),
      agg,
      name,
    ],
  },
  pivot: {
    label: "Pivot and aggregate",
    fields: [
      cols,
      f("pivotColumn", "Column holding pivot categories", "column"),
      f("valueColumn", "Numeric value column (unused for count)", "column"),
      agg,
    ],
  },
  unpivot: {
    label: "Unpivot columns",
    fields: [
      cols,
      f("attribute", "Attribute column name", "text", { default: "attribute" }),
      name,
    ],
  },
  calculate: {
    label: "Calculated numeric column",
    fields: [
      f("left", "Left operand", "operand"),
      f("operator", "Arithmetic operation", "choice", {
        options: ["add", "subtract", "multiply", "divide"],
        default: "add",
      }),
      f("right", "Right operand", "operand"),
      name,
    ],
  },
  conditional: {
    label: "Conditional column",
    fields: [
      f("condition", "Condition", "condition"),
      value,
      f("otherwise", "Otherwise", "literal", { default: null }),
      name,
    ],
  },
  date: {
    label: "Extract date component",
    fields: [
      col,
      dateFormat,
      f("part", "Date component", "choice", {
        options: ["year", "month", "day", "weekday"],
        default: "year",
      }),
      name,
    ],
  },
  round: {
    label: "Round numeric columns",
    fields: [
      cols,
      f("digits", "Decimal places", "integer", { default: 2, min: 0, max: 12 }),
    ],
  },
  text_replace: {
    label: "Replace literal text",
    fields: [
      cols,
      f("search", "Text to find", "text", { default: "old" }),
      f("replacement", "Replacement text", "text", { default: "new" }),
    ],
  },
};
export interface Operand {
  kind: "column" | "literal";
  column: string;
  value: Cell;
}
export interface Step {
  op: string;
  params: Record<string, unknown>;
}
export interface TransformConfig {
  version: 1;
  tool: "transform";
  steps: Step[];
  previewCount: number;
}
export function newStep(op: string, columns: string[]): Step {
  const spec = operations[op];
  if (!spec) throw Error("Unsupported transformation.");
  return {
    op,
    params: Object.fromEntries(
      spec.fields.map((field) => [
        field.name,
        field.kind === "column"
          ? (columns[0] ?? "")
          : field.kind === "columns"
            ? [...columns]
            : field.kind === "condition"
              ? defaultCondition(columns[0])
              : field.kind === "operand"
                ? { kind: "column", column: columns[0] ?? "", value: 0 }
                : (field.default ?? ""),
      ]),
    ),
  };
}
function operand(input: unknown): Operand {
  const p = object(input, ["kind", "column", "value"], "Operand");
  return {
    kind: choice(p.kind, ["column", "literal"] as const, "Operand"),
    column: text(p.column, "Operand column"),
    value: cell(p.value),
  };
}
export function parseSteps(input: unknown): TransformConfig {
  boundedConfig(input);
  const c = object(
    input,
    ["version", "tool", "steps", "previewCount"],
    "Transform recipe",
  );
  if (
    c.version !== 1 ||
    c.tool !== "transform" ||
    !Array.isArray(c.steps) ||
    c.steps.length > 40
  )
    throw Error("Transform recipes support version 1 and at most 40 steps.");
  const steps = c.steps.map((input) => {
    const s = object(input, ["op", "params"], "Step"),
      op = text(s.op, "Operation"),
      spec = operations[op];
    if (!spec) throw Error("Unsupported transformation operation.");
    const p = object(
        s.params,
        spec.fields.map((f) => f.name),
        "Step parameters",
      ),
      params: Record<string, unknown> = {};
    for (const field of spec.fields) {
      const v = p[field.name];
      params[field.name] =
        field.kind === "column" || field.kind === "text"
          ? text(v, field.label)
          : field.kind === "columns"
            ? strings(v, field.label)
            : field.kind === "integer"
              ? integer(v, field.min ?? 0, field.max ?? 20000, field.label)
              : field.kind === "literal"
                ? cell(v)
                : field.kind === "choice"
                  ? choice(v, field.options!, field.label)
                  : field.kind === "condition"
                    ? parseCondition(v)
                    : operand(v);
    }
    return { op, params };
  });
  return {
    version: 1,
    tool: "transform",
    steps,
    previewCount: integer(c.previewCount, 0, steps.length, "Preview step"),
  };
}
export function convertType(v: Cell, type: string, format: DateFormat): Cell {
  if (missing(v)) return v;
  if (type === "string") return String(v);
  if (type === "integer" || type === "decimal") {
    const n = requireNumber(v);
    if (type === "integer" && !Number.isSafeInteger(n))
      throw Error("Integer conversion requires a safe whole number.");
    return n;
  }
  if (type === "boolean") {
    if (v === true || v === "true") return true;
    if (v === false || v === "false") return false;
    throw Error("Boolean conversion accepts only true/false.");
  }
  const date = dateParts(v, format);
  if (!date)
    throw Error("Date conversion requires the explicitly selected format.");
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}
function aggregate(rows: Cell[][], index: number, method: string): Cell {
  if (method === "count") return rows.length;
  const values = rows
    .map((r) => r[index])
    .filter((v) => !missing(v))
    .map(requireNumber);
  if (!values.length) return null;
  let sum = 0,
    correction = 0;
  for (const n of values) {
    const y = n - correction,
      next = sum + y;
    correction = next - sum - y;
    sum = next;
  }
  const result =
    method === "sum"
      ? sum
      : method === "mean"
        ? sum / values.length
        : method === "min"
          ? values.reduce((a, b) => Math.min(a, b))
          : values.reduce((a, b) => Math.max(a, b));
  if (!Number.isFinite(result))
    throw Error("Aggregation overflowed finite numeric precision.");
  return result;
}
function apply(table: Table, step: Step): Table {
  const p = step.params,
    n = (k: string) => p[k] as number,
    s = (k: string) => p[k] as string,
    list = (k = "columns") => p[k] as string[],
    idx = (k = "column") => column(table, s(k)),
    indices = () => list().map((c) => column(table, c)),
    lit = (k = "value") => p[k] as Cell;
  const append = (name: string, values: Cell[]) => {
    newColumn(table, name);
    bounds(table.rows.length, table.columns.length + 1);
    table.columns.push(name);
    table.rows = table.rows.map((r, i) => [...r, values[i]]);
    return table;
  };
  switch (step.op) {
    case "rename": {
      const i = idx();
      if (s("name") !== s("column")) newColumn(table, s("name"));
      table.columns[i] = s("name");
      break;
    }
    case "reorder":
    case "remove": {
      const selected = list();
      selected.forEach((c) => column(table, c));
      if (
        step.op === "reorder" &&
        (selected.length !== table.columns.length ||
          !table.columns.every((c) => selected.includes(c)))
      )
        throw Error("Reordering must list every column exactly once.");
      const names =
        step.op === "remove"
          ? table.columns.filter((c) => !selected.includes(c))
          : selected;
      const indices = names.map((c) => column(table, c));
      table = {
        ...table,
        columns: names,
        rows: table.rows.map((r) => indices.map((i) => r[i])),
      };
      break;
    }
    case "duplicate":
      return append(
        s("name"),
        table.rows.map((r) => r[idx()]),
      );
    case "type": {
      const i = idx();
      for (const row of table.rows)
        row[i] = convertType(row[i], s("type"), s("format") as DateFormat);
      break;
    }
    case "replace":
    case "fill":
    case "trim":
    case "lower":
    case "upper":
    case "title":
    case "round":
    case "text_replace": {
      const selected = indices();
      if (step.op === "text_replace" && !s("search"))
        throw Error("Text search cannot be empty.");
      for (const row of table.rows)
        for (const i of selected) {
          const v = row[i];
          if (step.op === "replace") {
            if (key(v) === key(lit("from"))) row[i] = lit();
          } else if (step.op === "fill") {
            if (missing(v)) row[i] = lit();
          } else if (missing(v)) continue;
          else if (step.op === "round") {
            const f = 10 ** n("digits"),
              value = Math.round(requireNumber(v) * f) / f;
            if (!Number.isFinite(value)) throw Error("Rounding overflow.");
            row[i] = value;
          } else {
            if (typeof v !== "string")
              throw Error(
                "Text operations require text cells; convert the type explicitly first.",
              );
            row[i] =
              step.op === "trim"
                ? v.trim()
                : step.op === "lower"
                  ? v.toLowerCase()
                  : step.op === "upper"
                    ? v.toUpperCase()
                    : step.op === "title"
                      ? v
                          .toLowerCase()
                          .replace(/(^|\s)\S/gu, (c) => c.toUpperCase())
                      : v.split(s("search")).join(s("replacement"));
          }
        }
      break;
    }
    case "split": {
      const i = idx(),
        delimiter = s("delimiter");
      if (!delimiter || delimiter.length > 32)
        throw Error("Choose a nonempty delimiter up to 32 characters.");
      const count = n("parts"),
        names = Array.from(
          { length: count },
          (_, j) => `${s("name")}_${j + 1}`,
        );
      for (const name of names) newColumn(table, name);
      bounds(table.rows.length, table.columns.length - 1 + count);
      const rows = table.rows.map((r) => {
        const v = r[i];
        if (!missing(v) && typeof v !== "string")
          throw Error("Split requires text values.");
        const parts = missing(v) ? [] : String(v).split(delimiter);
        if (parts.length > count)
          throw Error(
            "A value has more parts than configured; increase the part count to avoid data loss.",
          );
        return [
          ...r.slice(0, i),
          ...names.map((_, j) => parts[j] ?? null),
          ...r.slice(i + 1),
        ];
      });
      table = {
        ...table,
        columns: [
          ...table.columns.slice(0, i),
          ...names,
          ...table.columns.slice(i + 1),
        ],
        rows,
      };
      break;
    }
    case "combine": {
      const selected = indices();
      if (!selected.length) throw Error("Choose columns to combine.");
      return append(
        s("name"),
        table.rows.map((r) =>
          selected
            .map((i) => (missing(r[i]) ? "" : String(r[i])))
            .join(s("delimiter")),
        ),
      );
    }
    case "substring": {
      const i = idx();
      return append(
        s("name"),
        table.rows.map((r) => {
          if (missing(r[i])) return r[i];
          if (typeof r[i] !== "string")
            throw Error("Substring extraction requires text.");
          return Array.from(r[i] as string)
            .slice(n("start"), n("start") + n("count"))
            .join("");
        }),
      );
    }
    case "filter":
      table.rows = table.rows.filter(predicate(table, p.condition));
      break;
    case "sort": {
      const i = idx(),
        direction = s("direction") === "asc" ? 1 : -1;
      table.rows = table.rows
        .map((r, j) => ({ r, j }))
        .sort((a, b) => {
          const av = a.r[i],
            bv = b.r[i];
          if (missing(av) || missing(bv))
            return missing(av) && missing(bv)
              ? a.j - b.j
              : missing(av)
                ? 1
                : -1;
          const x = kind(av) === kind(bv) ? av! : kind(av),
            y = kind(av) === kind(bv) ? bv! : kind(bv);
          return (x < y ? -1 : x > y ? 1 : 0) * direction || a.j - b.j;
        })
        .map((x) => x.r);
      break;
    }
    case "dedupe": {
      const selected = list().length
          ? indices()
          : table.columns.map((_, i) => i),
        seen = new Set<string>();
      table.rows = table.rows.filter((r) => {
        const k = rowKey(selected.map((i) => r[i]));
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      break;
    }
    case "remove_empty":
      table.rows = table.rows.filter((r) => !r.every(missing));
      break;
    case "keep_first":
      table.rows = table.rows.slice(0, n("count"));
      break;
    case "remove_first":
      table.rows = table.rows.slice(n("count"));
      break;
    case "keep_range":
      table.rows = table.rows.slice(
        n("start") - 1,
        n("start") - 1 + n("count"),
      );
      break;
    case "keep_ranges": {
      const tokens = s("ranges").split(",");
      if (tokens.length > 100)
        throw new Error("Select at most 100 row ranges.");
      const ranges = tokens.map((token) => {
        const match = /^\s*(\d{1,5})(?:\s*-\s*(\d{1,5}))?\s*$/.exec(token);
        if (!match)
          throw new Error("Use inclusive row ranges such as 1-10,20-30.");
        const start = Number(match[1]),
          end = Number(match[2] ?? match[1]);
        if (start < 1 || end < start || end > 20000)
          throw new Error("Row ranges must be ordered within 1–20,000.");
        return [start, end];
      });
      table.rows = table.rows.filter((_, index) =>
        ranges.some(([start, end]) => index + 1 >= start && index + 1 <= end),
      );
      break;
    }
    case "group":
    case "pivot": {
      const selected = indices(),
        value = s("aggregate") === "count" ? 0 : idx("valueColumn"),
        pivot = step.op === "pivot" ? idx("pivotColumn") : -1,
        groups = new Map<string, { values: Cell[]; rows: Cell[][] }>(),
        categories = new Map<string, Cell>();
      if (
        step.op === "group" &&
        (list().includes(s("name")) || !s("name").trim())
      )
        throw Error("Aggregate output name collides with grouping columns.");
      for (const row of table.rows) {
        const values = selected.map((i) => row[i]),
          token = rowKey(values);
        if (!groups.has(token)) groups.set(token, { values, rows: [] });
        groups.get(token)!.rows.push(row);
        if (pivot >= 0) {
          categories.set(key(row[pivot]), row[pivot]);
          if (categories.size > 30)
            throw Error("Pivot supports at most 30 distinct categories.");
        }
      }
      const categoryLabels = [...categories.values()].map(
          (v) => `${kind(v)}_${String(v ?? "")}`,
        ),
        names =
          step.op === "group"
            ? [...list(), s("name")]
            : [...list(), ...categoryLabels];
      if (new Set(names).size !== names.length)
        throw Error("Pivot/aggregate output column collision.");
      bounds(groups.size, names.length);
      const rows = [...groups.values()].map((g) =>
        step.op === "group"
          ? [...g.values, aggregate(g.rows, value, s("aggregate"))]
          : [
              ...g.values,
              ...[...categories.keys()].map((category) => {
                const records = g.rows.filter(
                  (r) => key(r[pivot]) === category,
                );
                return records.length
                  ? aggregate(records, value, s("aggregate"))
                  : null;
              }),
            ],
      );
      table = { ...table, columns: names, rows };
      break;
    }
    case "unpivot": {
      const selected = indices();
      if (!selected.length) throw Error("Select columns to unpivot.");
      const keep = table.columns
          .map((_, i) => i)
          .filter((i) => !selected.includes(i)),
        names = [
          ...keep.map((i) => table.columns[i]),
          s("attribute"),
          s("name"),
        ];
      if (new Set(names).size !== names.length || names.some((c) => !c.trim()))
        throw Error("Choose unique unpivot output names.");
      bounds(table.rows.length * selected.length, names.length);
      table = {
        ...table,
        columns: names,
        rows: table.rows.flatMap((row) =>
          selected.map((i) => [
            ...keep.map((j) => row[j]),
            table.columns[i],
            row[i],
          ]),
        ),
      };
      break;
    }
    case "calculate": {
      const left = operand(p.left),
        right = operand(p.right),
        li = left.kind === "column" ? column(table, left.column) : -1,
        ri = right.kind === "column" ? column(table, right.column) : -1;
      return append(
        s("name"),
        table.rows.map((row) => {
          const a = li < 0 ? left.value : row[li],
            b = ri < 0 ? right.value : row[ri];
          if (missing(a) || missing(b)) return null;
          const x = requireNumber(a),
            y = requireNumber(b);
          if (s("operator") === "divide" && y === 0)
            throw Error("Division by zero is not allowed.");
          const value =
            s("operator") === "add"
              ? x + y
              : s("operator") === "subtract"
                ? x - y
                : s("operator") === "multiply"
                  ? x * y
                  : x / y;
          if (!Number.isFinite(value))
            throw Error("Calculated value overflowed.");
          return value;
        }),
      );
    }
    case "conditional": {
      const test = predicate(table, p.condition);
      return append(
        s("name"),
        table.rows.map((r) => (test(r) ? lit() : lit("otherwise"))),
      );
    }
    case "date": {
      const i = idx();
      return append(
        s("name"),
        table.rows.map((r) => {
          if (missing(r[i])) return null;
          const date = dateParts(r[i], s("format") as DateFormat);
          if (!date)
            throw Error("Invalid date in the selected explicit format.");
          return s("part") === "weekday"
            ? new Date(date.stamp).getUTCDay()
            : date[s("part") as "year" | "month" | "day"];
        }),
      );
    }
    default:
      throw Error("Unsupported transformation.");
  }
  return table;
}
export function transformDataset(source: Table, input: unknown) {
  const config = parseSteps(input);
  let table = cloneTable(checkTable(source));
  const trace: {
    step: number;
    operation: string;
    rows: number;
    columns: number;
  }[] = [];
  for (const [i, step] of config.steps
    .slice(0, config.previewCount)
    .entries()) {
    try {
      table = checkTable(apply(table, step));
      trace.push({
        step: i + 1,
        operation: operations[step.op].label,
        rows: table.rows.length,
        columns: table.columns.length,
      });
    } catch (error) {
      throw Error(
        `Step ${i + 1} (${operations[step.op].label}): ${(error as Error).message}`,
      );
    }
  }
  return {
    table,
    config,
    view: {
      columns: table.columns,
      preview: table.rows.slice(0, 100),
      rows: table.rows.length,
      applied: trace,
      warnings: [
        "Operations are explicit and ordered. Sorts compare stored types/text; convert numeric text first for numeric sorting. Group count counts records; other aggregates ignore missing values and reject invalid numeric text. Numeric operations use IEEE-754 precision. Rounding uses Math.round (ties toward +∞). Weekday is UTC 0=Sunday. Numeric/date filter failures do not match. Combining text intentionally merges null/empty representations.",
      ],
    },
  };
}

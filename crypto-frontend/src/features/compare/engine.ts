import { validateTable, convert } from "../convert/engine";
import { LIMITS } from "../migrate/types";
import type { Cell, Table, ExportOptions } from "../convert/types";
import type {
  CompareConfig,
  CompareResult,
  Difference,
  Pair,
  SchemaChange,
} from "./types";

export const COMPARE_LIMITS = {
  changes: 20000,
  keys: 8,
  configBytes: 64 * 1024,
} as const;
export const cellType = (value: Cell) =>
  value === undefined ? "missing" : value === null ? "null" : typeof value;
function normalized(value: Cell, config: CompareConfig): Cell {
  if (typeof value !== "string") return value;
  let result = config.normalizeWhitespace
    ? value.trim().replace(/\s+/gu, " ")
    : value;
  if (config.ignoreCase) result = result.toLowerCase();
  return result;
}
const token = (value: Cell, config: CompareConfig) =>
  JSON.stringify([cellType(value), normalized(value, config)]);

export function parseConfig(value: unknown): CompareConfig {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Configuration must be an object.");
  const c = value as Record<string, unknown>;
  const allowed = [
    "version",
    "mode",
    "keys",
    "columns",
    "ignoreCase",
    "normalizeWhitespace",
    "nullKeys",
  ];
  if (
    Object.keys(c).some((key) => !allowed.includes(key)) ||
    c.version !== 1 ||
    !["keys", "position"].includes(c.mode as string) ||
    !["unmatched", "match"].includes(c.nullKeys as string) ||
    typeof c.ignoreCase !== "boolean" ||
    typeof c.normalizeWhitespace !== "boolean"
  )
    throw Error("Unsupported or malformed comparison configuration.");
  const pairs = (input: unknown, max: number): Pair[] => {
    if (!Array.isArray(input) || input.length > max)
      throw Error("Too many or invalid column mappings.");
    const result = input.map((pair) => {
      if (
        !pair ||
        typeof pair !== "object" ||
        Array.isArray(pair) ||
        Object.keys(pair).some((key) => !["before", "after"].includes(key)) ||
        typeof pair.before !== "string" ||
        typeof pair.after !== "string" ||
        !pair.before ||
        !pair.after ||
        pair.before.length > LIMITS.cellChars ||
        pair.after.length > LIMITS.cellChars
      )
        throw Error("Each mapping needs an original and updated column name.");
      return { before: pair.before, after: pair.after };
    });
    if (
      new Set(result.map((p) => p.before)).size !== result.length ||
      new Set(result.map((p) => p.after)).size !== result.length
    )
      throw Error(
        "Column mappings must be one-to-one, without duplicate columns.",
      );
    return result;
  };
  return {
    version: 1,
    mode: c.mode as CompareConfig["mode"],
    keys: pairs(c.keys, COMPARE_LIMITS.keys),
    columns: pairs(c.columns, LIMITS.columns),
    ignoreCase: c.ignoreCase,
    normalizeWhitespace: c.normalizeWhitespace,
    nullKeys: c.nullKeys as CompareConfig["nullKeys"],
  };
}
export function parseRecipe(text: string): CompareConfig {
  if (new TextEncoder().encode(text).length > COMPARE_LIMITS.configBytes)
    throw Error("Configuration exceeds 64 KiB.");
  try {
    return parseConfig(JSON.parse(text));
  } catch (error) {
    throw Error(
      `Recipe: ${error instanceof Error ? error.message : "invalid JSON"}`,
    );
  }
}
function check(table: Table) {
  validateTable(table);
  if (
    table.columns.some((c) => !c.trim()) ||
    new Set(table.columns).size !== table.columns.length
  )
    throw Error(
      "Columns must have unique, nonblank names. Check header settings.",
    );
  if (
    table.rows.some(
      (row) => !Array.isArray(row) || row.length !== table.columns.length,
    )
  )
    throw Error("Invalid internal row shape.");
}
export function initialColumns(before: string[], after: string[]): Pair[] {
  return before
    .filter((name) => after.includes(name))
    .map((name) => ({ before: name, after: name }));
}
export function compareTables(
  before: Table,
  after: Table,
  input: CompareConfig,
) {
  const started = performance.now();
  check(before);
  check(after);
  const config = parseConfig(input);
  const pairs = config.columns;
  for (const pair of [...pairs, ...config.keys])
    if (
      !before.columns.includes(pair.before) ||
      !after.columns.includes(pair.after)
    )
      throw Error(
        "A configured column is missing. Review mappings for these files.",
      );
  if (config.mode === "keys" && !config.keys.length)
    throw Error(
      "Choose at least one identifier key, or explicitly compare by row position.",
    );
  const beforeIndex = new Map(before.columns.map((c, i) => [c, i])),
    afterIndex = new Map(after.columns.map((c, i) => [c, i]));
  const types = (table: Table, i: number) =>
    [...new Set(table.rows.map((row) => cellType(row[i])))].sort();
  const schema: SchemaChange[] = [];
  for (const pair of pairs) {
    const beforeTypes = types(before, beforeIndex.get(pair.before)!),
      afterTypes = types(after, afterIndex.get(pair.after)!);
    if (pair.before !== pair.after)
      schema.push({ kind: "renamed", ...pair, beforeTypes, afterTypes });
    if (JSON.stringify(beforeTypes) !== JSON.stringify(afterTypes))
      schema.push({ kind: "types", ...pair, beforeTypes, afterTypes });
  }
  const beforeUnmapped = before.columns.filter(
    (c) => !pairs.some((p) => p.before === c),
  );
  const afterUnmapped = after.columns.filter(
    (c) => !pairs.some((p) => p.after === c),
  );
  for (const name of beforeUnmapped)
    schema.push({
      kind: "removed",
      before: name,
      after: "",
      beforeTypes: types(before, beforeIndex.get(name)!),
      afterTypes: [],
    });
  for (const name of afterUnmapped)
    schema.push({
      kind: "added",
      before: "",
      after: name,
      beforeTypes: [],
      afterTypes: types(after, afterIndex.get(name)!),
    });
  const warnings: string[] = [];
  if (config.mode === "position")
    warnings.push(
      "Position matching treats row reordering as changes. No identifier matching is performed.",
    );
  if (config.ignoreCase || config.normalizeWhitespace)
    warnings.push(
      "Enabled text normalization affects key and value comparisons only; original values are retained in reports.",
    );
  warnings.push(
    "Observed type profiles describe these files, not a declared schema. Empty, missing and null are distinct. Excel dates/formulas follow the shared parser's literal representations.",
  );
  const summary = {
    added: 0,
    removed: 0,
    modified: 0,
    unchanged: 0,
    changedCells: 0,
    beforeRows: before.rows.length,
    afterRows: after.rows.length,
  };
  const differences: Difference[] = [];
  let reportChars = 0;
  const add = (
    kind: Difference["kind"],
    bi: number | null,
    ai: number | null,
    bc: string,
    ac: string,
  ) => {
    const oldValue =
      bi === null || !bc ? undefined : before.rows[bi][beforeIndex.get(bc)!];
    const newValue =
      ai === null || !ac ? undefined : after.rows[ai][afterIndex.get(ac)!];
    const item: Difference = {
      kind,
      beforeRow: bi === null ? null : bi + 1,
      afterRow: ai === null ? null : ai + 1,
      beforeColumn: bc,
      afterColumn: ac,
      beforeType: cellType(oldValue),
      beforeValue: oldValue,
      afterType: cellType(newValue),
      afterValue: newValue,
    };
    reportChars += JSON.stringify(item).length;
    if (
      differences.length + schema.length >= COMPARE_LIMITS.changes ||
      reportChars > LIMITS.totalChars
    )
      throw Error(
        "Change report exceeds 20,000 schema/cell events or 12 million text characters. Compare smaller datasets or fewer changes.",
      );
    differences.push(item);
  };
  const unmatched = (
    table: Table,
    index: number,
    kind: "added" | "removed",
  ) => {
    summary[kind]++;
    for (const column of table.columns)
      add(
        kind,
        kind === "removed" ? index : null,
        kind === "added" ? index : null,
        kind === "removed" ? column : "",
        kind === "added" ? column : "",
      );
  };
  const matched = (bi: number, ai: number) => {
    let changed = false;
    for (const pair of pairs) {
      if (
        token(before.rows[bi][beforeIndex.get(pair.before)!], config) !==
        token(after.rows[ai][afterIndex.get(pair.after)!], config)
      ) {
        add("modified", bi, ai, pair.before, pair.after);
        changed = true;
        summary.changedCells++;
      }
    }
    for (const name of beforeUnmapped)
      if (before.rows[bi][beforeIndex.get(name)!] !== undefined) {
        add("modified", bi, ai, name, "");
        changed = true;
        summary.changedCells++;
      }
    for (const name of afterUnmapped)
      if (after.rows[ai][afterIndex.get(name)!] !== undefined) {
        add("modified", bi, ai, "", name);
        changed = true;
        summary.changedCells++;
      }
    if (changed) summary.modified++;
    else summary.unchanged++;
  };
  if (config.mode === "position") {
    for (let i = 0; i < Math.max(before.rows.length, after.rows.length); i++) {
      if (i >= before.rows.length) unmatched(after, i, "added");
      else if (i >= after.rows.length) unmatched(before, i, "removed");
      else matched(i, i);
    }
  } else {
    let nullRows = 0;
    const key = (row: Cell[], side: "before" | "after") => {
      const index = side === "before" ? beforeIndex : afterIndex;
      const values = config.keys.map((pair) => row[index.get(pair[side])!]);
      if (
        config.nullKeys === "unmatched" &&
        values.some(
          (v) =>
            v === undefined ||
            v === null ||
            v === "" ||
            normalized(v, config) === "",
        )
      ) {
        nullRows++;
        return null;
      }
      return JSON.stringify(values.map((v) => token(v, config)));
    };
    const indexRows = (table: Table, side: "before" | "after") => {
      const map = new Map<string, number>();
      const keys = table.rows.map((row, i) => {
        const value = key(row, side);
        if (value !== null) {
          if (map.has(value))
            throw Error(
              `Duplicate identifier in ${side === "before" ? "original" : "updated"} dataset (data rows ${map.get(value)! + 1} and ${i + 1}). Add a composite key or clean duplicates; ambiguous records are never paired.`,
            );
          map.set(value, i);
        }
        return value;
      });
      return { map, keys };
    };
    const old = indexRows(before, "before"),
      next = indexRows(after, "after"),
      used = new Set<number>();
    for (let i = 0; i < old.keys.length; i++) {
      const value = old.keys[i],
        ai = value === null ? undefined : next.map.get(value);
      if (ai === undefined) unmatched(before, i, "removed");
      else {
        used.add(ai);
        matched(i, ai);
      }
    }
    for (let i = 0; i < after.rows.length; i++)
      if (!used.has(i)) unmatched(after, i, "added");
    if (nullRows)
      warnings.push(
        `${nullRows} rows have empty/null/missing keys and are treated as unmatched. They appear as additions/removals, not paired modifications.`,
      );
  }
  const result: CompareResult = {
    summary,
    schema,
    preview: differences.slice(0, 100),
    warnings,
    durationMs: performance.now() - started,
  };
  return { result, differences, config };
}
export function exportComparison(
  comparison: ReturnType<typeof compareTables>,
  options: ExportOptions,
) {
  if (options.target === "json") {
    const bytes = new TextEncoder().encode(
      JSON.stringify(
        {
          version: 1,
          summary: comparison.result.summary,
          schema: comparison.result.schema,
          warnings: comparison.result.warnings,
          changes: comparison.differences,
          configuration: comparison.config,
        },
        null,
        2,
      ),
    );
    if (bytes.length > LIMITS.zipBytes)
      throw Error("JSON report exceeds output limits.");
    return {
      bytes,
      filename: "metrillix-compare-report.json",
      mime: "application/json;charset=utf-8",
      warnings: [
        "Missing values omit the value property; accompanying type fields distinguish missing, null and empty text.",
      ],
    };
  }
  const rows: Cell[][] = comparison.result.schema.map((s) => [
    `column_${s.kind}`,
    null,
    null,
    s.before,
    s.after,
    s.beforeTypes.join(" | "),
    undefined,
    s.afterTypes.join(" | "),
    undefined,
  ]);
  for (const d of comparison.differences)
    rows.push([
      d.kind,
      d.beforeRow,
      d.afterRow,
      d.beforeColumn,
      d.afterColumn,
      d.beforeType,
      d.beforeValue,
      d.afterType,
      d.afterValue,
    ]);
  const table: Table = {
    name: "Changes",
    columns: [
      "change",
      "original_row",
      "updated_row",
      "original_column",
      "updated_column",
      "original_type",
      "original_value",
      "updated_type",
      "updated_value",
    ],
    rows,
  };
  const exported = convert(
    {
      filename: "metrillix-compare",
      format: "json",
      sheets: [table],
      warnings: comparison.result.warnings,
    },
    { ...options, header: true, sheet: 0 },
  );
  return {
    ...exported,
    filename: `metrillix-compare-report.${options.target}`,
  };
}

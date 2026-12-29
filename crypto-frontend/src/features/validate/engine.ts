import type { Cell, Table } from "../convert/types";
import {
  checkTable,
  boundedConfig,
  cloneTable,
  column,
  object,
  text,
  choice,
  flag,
  strings,
  cell,
  integer,
  numeric,
  dateParts,
  missing,
  rowKey,
  key,
  type DateFormat,
} from "../local/data";
export const ruleTypes = [
  "any",
  "string",
  "integer",
  "decimal",
  "boolean",
  "date",
  "email",
  "url",
] as const;
export interface ColumnRule {
  column: string;
  required: boolean;
  type: (typeof ruleTypes)[number];
  unique: boolean;
  min: number | null;
  max: number | null;
  allowed: string[];
  pattern: string;
  dateFormat: DateFormat;
}
export interface ValidationConfig {
  version: 1;
  rules: ColumnRule[];
  allowExtra: boolean;
  corrections: { row: number; column: string; value: Cell }[];
}
export interface ValidationIssue {
  row: number | null;
  column: string;
  category: string;
  severity: "error" | "warning";
  message: string;
  value: Cell;
}
export const defaultRule = (name: string): ColumnRule => ({
  column: name,
  required: false,
  type: "any",
  unique: false,
  min: null,
  max: null,
  allowed: [],
  pattern: "",
  dateFormat: "iso",
});
export function safePattern(pattern: string): RegExp | null {
  if (!pattern) return null;
  if (
    pattern.length > 256 ||
    !pattern.startsWith("^") ||
    !pattern.endsWith("$")
  )
    throw Error("Regex must be anchored with ^ and $, at most 256 characters.");
  let variable = 0;
  for (let i = 1; i < pattern.length - 1;) {
    const c = pattern[i++];
    if (c === "[") {
      let closed = false;
      while (i < pattern.length - 1) {
        const x = pattern[i++];
        if (x === "\\") i++;
        else if (x === "]") {
          closed = true;
          break;
        }
      }
      if (!closed) throw Error("Invalid regex character class.");
    } else if (c === "\\") {
      if (
        i >= pattern.length - 1 ||
        !/[dDsSwW.\-+*?^$[\]{}()|\\/@]/.test(pattern[i++])
      )
        throw Error("Unsupported regex escape.");
    } else if (/[()|^$*+?{}\]]/.test(c))
      throw Error(
        "Regex supports literals/classes only; no groups, alternation, lookarounds or backreferences.",
      );
    if (/[+*?]/.test(pattern[i] ?? "")) {
      variable++;
      i++;
    } else if (pattern[i] === "{") {
      const m = /^\{([1-9]\d{0,2})\}/.exec(pattern.slice(i));
      if (!m || Number(m[1]) > 256)
        throw Error(
          "Regex repeats must be exact {1}–{256}; variable ranges are unsupported.",
        );
      i += m[0].length;
    }
    if (variable > 1)
      throw Error(
        "Regex permits at most one variable repetition for bounded matching.",
      );
  }
  try {
    return new RegExp(pattern, "u");
  } catch {
    throw Error("Invalid regex pattern.");
  }
}
export function parseRules(value: unknown): ValidationConfig {
  boundedConfig(value);
  const c = object(
    value,
    ["version", "rules", "allowExtra", "corrections"],
    "Validation rules",
  );
  if (
    c.version !== 1 ||
    !Array.isArray(c.rules) ||
    c.rules.length > 100 ||
    !Array.isArray(c.corrections) ||
    c.corrections.length > 1000
  )
    throw Error("Unsupported rules version or too many rules/corrections.");
  const rules = c.rules.map((input) => {
    const r = object(
      input,
      [
        "column",
        "required",
        "type",
        "unique",
        "min",
        "max",
        "allowed",
        "pattern",
        "dateFormat",
      ],
      "Column rule",
    );
    const min = r.min === null ? null : cell(r.min),
      max = r.max === null ? null : cell(r.max);
    if (
      (min !== null && typeof min !== "number") ||
      (max !== null && typeof max !== "number") ||
      (min !== null && max !== null && min > max)
    )
      throw Error(
        "Rule minimum/maximum must be finite, ordered numbers or null.",
      );
    const rule: ColumnRule = {
      column: text(r.column, "Rule column"),
      required: flag(r.required, "Required"),
      type: choice(r.type, ruleTypes, "Rule type"),
      unique: flag(r.unique, "Unique"),
      min: min as number | null,
      max: max as number | null,
      allowed: strings(r.allowed, "Allowed categories"),
      pattern: text(r.pattern, "Regex", 256),
      dateFormat: choice(
        r.dateFormat,
        ["iso", "dmy", "mdy"] as const,
        "Date format",
      ),
    };
    safePattern(rule.pattern);
    return rule;
  });
  if (new Set(rules.map((r) => r.column)).size !== rules.length)
    throw Error("Only one rule per column is allowed.");
  const corrections = c.corrections.map((input) => {
    const r = object(input, ["row", "column", "value"], "Correction");
    return {
      row: integer(r.row, 1, 20000, "Correction row"),
      column: text(r.column, "Correction column"),
      value: cell(r.value),
    };
  });
  if (
    new Set(corrections.map((r) => JSON.stringify([r.row, r.column]))).size !==
    corrections.length
  )
    throw Error("Use one correction per cell.");
  return {
    version: 1,
    rules,
    allowExtra: flag(c.allowExtra, "Allow extra columns"),
    corrections,
  };
}
export function inferRules(table: Table): ColumnRule[] {
  checkTable(table);
  return table.columns.map((name, i) => {
    const r = defaultRule(name),
      values = table.rows.map((row) => row[i]).filter((v) => !missing(v));
    if (!values.length) return r;
    r.type = values.every(
      (v) => typeof v === "boolean" || v === "true" || v === "false",
    )
      ? "boolean"
      : values.every((v) => numeric(v, true) !== null)
        ? values.every((v) => Number.isInteger(numeric(v, true)))
          ? "integer"
          : "decimal"
        : values.every((v) => dateParts(v, "iso"))
          ? "date"
          : values.every(
                (v) =>
                  typeof v === "string" &&
                  /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(v),
              )
            ? "email"
            : values.every((v) => typeof v === "string")
              ? "string"
              : "any";
    return r;
  });
}
export function validateDataset(source: Table, input: unknown) {
  checkTable(source);
  const config = parseRules(input),
    table = cloneTable(source),
    issues: ValidationIssue[] = [],
    invalid = new Set<number>();
  let structural = false;
  for (const correction of config.corrections) {
    if (correction.row > table.rows.length)
      throw Error("Correction row is outside the dataset.");
    table.rows[correction.row - 1][column(table, correction.column)] =
      correction.value;
  }
  checkTable(table);
  const add = (issue: ValidationIssue) => {
    if (issues.length >= 20000)
      throw Error(
        "Validation report exceeds 20,000 issues. Use fewer checks or smaller inputs.",
      );
    issues.push(issue);
    if (issue.severity === "error") {
      if (issue.row === null) structural = true;
      else invalid.add(issue.row);
    }
  };
  for (const rule of config.rules)
    if (!table.columns.includes(rule.column))
      add({
        row: null,
        column: rule.column,
        category: "structure",
        severity: "error",
        message: "Configured column is missing.",
        value: undefined,
      });
  if (!config.allowExtra)
    for (const name of table.columns)
      if (!config.rules.some((r) => r.column === name))
        add({
          row: null,
          column: name,
          category: "structure",
          severity: "error",
          message: "Unexpected column is not in the declared rules.",
          value: undefined,
        });
  const duplicateRows = new Map<string, number>();
  table.rows.forEach((row, index) => {
    const token = rowKey(row);
    if (duplicateRows.has(token))
      add({
        row: index + 1,
        column: "(row)",
        category: "duplicate_row",
        severity: "warning",
        message: `Exact duplicate of data row ${duplicateRows.get(token)}.`,
        value: undefined,
      });
    else duplicateRows.set(token, index + 1);
  });
  table.columns.forEach((name, i) => {
    const rule = config.rules.find((r) => r.column === name),
      regex = rule ? safePattern(rule.pattern) : null,
      seen = new Map<string, number>(),
      cases = new Map<string, string>();
    const shapes = new Set(
      table.rows
        .map((row) =>
          typeof row[i] === "string"
            ? /^\d{4}-\d{2}-\d{2}$/.test(row[i] as string)
              ? "iso"
              : /^\d{2}\/\d{2}\/\d{4}$/.test(row[i] as string)
                ? "slash"
                : null
            : null,
        )
        .filter(Boolean),
    );
    table.rows.forEach((row, index) => {
      const v = row[i],
        base = { row: index + 1, column: name, value: v };
      if (missing(v) || (typeof v === "string" && !v.trim())) {
        add({
          ...base,
          category: v === null ? "null" : v === undefined ? "missing" : "empty",
          severity: rule?.required ? "error" : "warning",
          message: rule?.required
            ? "A required value is absent."
            : "Optional value is absent.",
        });
        return;
      }
      if (typeof v === "string") {
        if (
          shapes.size > 1 &&
          (/^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{2}\/\d{2}\/\d{4}$/.test(v))
        )
          add({
            ...base,
            category: "inconsistent_date_format",
            severity: "warning",
            message:
              "Multiple date-like representations appear in this column. Review an explicit date-format rule; no dates were inferred or changed.",
          });
        if (v !== v.trim())
          add({
            ...base,
            category: "whitespace",
            severity: "warning",
            message:
              "Leading or trailing whitespace; no automatic correction applied.",
          });
        const normalized = v.toLowerCase(),
          first = cases.get(normalized);
        if (first !== undefined && first !== v)
          add({
            ...base,
            category: "capitalization",
            severity: "warning",
            message: "Another spelling differs only by capitalization.",
          });
        else if (first === undefined) cases.set(normalized, v);
      }
      if (!rule) return;
      if (rule.unique) {
        const token = key(v);
        if (seen.has(token))
          add({
            ...base,
            category: "duplicate_identifier",
            severity: "error",
            message: `Identifier duplicates data row ${seen.get(token)}.`,
          });
        else seen.set(token, index + 1);
      }
      let valid = true;
      switch (rule.type) {
        case "string":
          valid = typeof v === "string";
          break;
        case "integer": {
          const n = numeric(v);
          valid = n !== null && Number.isSafeInteger(n);
          break;
        }
        case "decimal":
          valid = numeric(v) !== null;
          break;
        case "boolean":
          valid = typeof v === "boolean" || v === "true" || v === "false";
          break;
        case "date":
          valid = !!dateParts(v, rule.dateFormat);
          break;
        case "email":
          valid =
            typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(v);
          break;
        case "url":
          try {
            const u = new URL(String(v));
            valid =
              typeof v === "string" &&
              ["https:", "http:"].includes(u.protocol) &&
              !!u.hostname;
          } catch {
            valid = false;
          }
          break;
      }
      if (!valid)
        add({
          ...base,
          category:
            rule.type === "date"
              ? "date_format"
              : rule.type === "integer" || rule.type === "decimal"
                ? "numeric"
                : "type",
          severity: "error",
          message: `Expected ${rule.type}${rule.type === "date" ? ` in ${rule.dateFormat} format` : ""}; original value retained.`,
        });
      if (rule.min !== null || rule.max !== null) {
        const n = numeric(v);
        if (
          n === null ||
          (rule.min !== null && n < rule.min) ||
          (rule.max !== null && n > rule.max)
        )
          add({
            ...base,
            category: "range",
            severity: "error",
            message:
              "Value is not a finite number within the configured inclusive range.",
          });
      }
      if (rule.allowed.length && !rule.allowed.includes(String(v)))
        add({
          ...base,
          category: "category",
          severity: "error",
          message: "Value is outside the configured text categories.",
        });
      if (regex && !regex.test(String(v)))
        add({
          ...base,
          category: "pattern",
          severity: "error",
          message: "Value does not match the anchored safe regex.",
        });
    });
  });
  const invalidRows = structural ? table.rows.length : invalid.size,
    byCategory: Record<string, number> = Object.fromEntries(
      [...new Set(issues.map((x) => x.category))].map((k) => [
        k,
        issues.filter((x) => x.category === k).length,
      ]),
    ),
    byColumn = Object.fromEntries(
      table.columns.map((c) => [
        c,
        issues.filter((x) => x.column === c).length,
      ]),
    );
  return {
    table,
    config,
    issues,
    view: {
      totalRows: table.rows.length,
      validRows: table.rows.length - invalidRows,
      invalidRows,
      errors: issues.filter((i) => i.severity === "error").length,
      warnings: issues.filter((i) => i.severity === "warning").length,
      byCategory,
      byColumn,
      issues: issues.slice(0, 200),
      issueCount: issues.length,
      invalidPreview: table.rows
        .filter((_, i) => structural || invalid.has(i + 1))
        .slice(0, 100),
      columns: table.columns,
      preview: table.rows.slice(0, 100),
      corrections: config.corrections.length,
    },
  };
}

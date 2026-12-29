import {
  LIMITS,
  headerKey,
  type Dataset,
  type Issue,
  type Workbook,
} from "../types";
export function checkMatrix(matrix: string[][]) {
  if (matrix.length > LIMITS.rows + 1)
    throw new Error(`Maximum ${LIMITS.rows} data rows per sheet.`);
  let cells = 0,
    chars = 0;
  for (const row of matrix) {
    if (row.length > LIMITS.columns)
      throw new Error(`Maximum ${LIMITS.columns} columns.`);
    cells += row.length;
    for (const value of row) {
      if (
        typeof value !== "string" ||
        value.length > LIMITS.cellChars ||
        value.includes("\0")
      )
        throw new Error("Invalid cell or cell exceeds 16,384 characters.");
      chars += value.length;
    }
  }
  if (cells > LIMITS.cells || chars > LIMITS.totalChars)
    throw new Error(
      "Spreadsheet exceeds the cell or text-memory safety limit.",
    );
}
export function guessHeader(matrix: string[][]) {
  const first = matrix[0] ?? [];
  return (
    first.length > 0 &&
    first.some((v) => v.trim()) &&
    first.every((v) => !v.trim() || !/^[-+]?\d+(\.\d+)?$/.test(v.trim()))
  );
}
export function makeDataset(
  book: Workbook,
  sheetIndex: number,
  header: boolean,
  names?: string[],
): Dataset {
  const sheet = book.sheets[sheetIndex];
  if (!sheet) throw new Error("Worksheet not found.");
  checkMatrix(sheet.matrix);
  const width = Math.max(0, ...sheet.matrix.map((r) => r.length));
  if (!width) throw new Error("The selected worksheet is empty.");
  const columnNames =
    names ??
    Array.from({ length: width }, (_, i) =>
      header ? (sheet.matrix[0]?.[i] ?? "") : `Column ${i + 1}`,
    );
  if (columnNames.length !== width || columnNames.some((n) => n.length > 128))
    throw new Error(
      "Headers must match the column count and be at most 128 characters.",
    );
  const issues: Issue[] = [...book.issues];
  const seen = new Set<string>();
  const columns = columnNames.map((name) => {
    const key = headerKey(name);
    if (!key || seen.has(key))
      issues.push({
        code: key ? "DUPLICATE_HEADER" : "MISSING_HEADER",
        severity: "error",
        column: name,
        message: key
          ? `Duplicate normalized header: ${name}. Correct the import headers.`
          : "A header is missing. Correct the import headers.",
      });
    seen.add(key);
    return { key, name };
  });
  const rows = sheet.matrix.slice(header ? 1 : 0).map((r, i) => ({
    id: i + (header ? 2 : 1),
    values: Array.from({ length: width }, (_, j) => r[j] ?? ""),
  }));
  if (rows.length > LIMITS.rows || rows.length * width > LIMITS.cells)
    throw new Error("Padded dataset exceeds the row/cell safety limit.");
  if (sheet.matrix.some((r) => r.length !== width))
    issues.push({
      code: "RAGGED_ROWS",
      severity: "warning",
      message:
        "Unequal row widths were padded with empty cells; no source cells were discarded.",
    });
  return {
    filename: book.filename,
    kind: book.kind,
    sheet: sheet.name,
    columns,
    rows,
    issues,
  };
}
export function profile(data: Dataset, markers = ["N/A", "NULL", "-"]) {
  const nulls = new Set(markers.map((v) => v.trim().toUpperCase()));
  const missing = (v: string) => !v.trim() || nulls.has(v.trim().toUpperCase());
  const signatures = new Set<string>();
  let duplicates = 0;
  for (const row of data.rows) {
    const key = JSON.stringify(row.values);
    if (signatures.has(key)) duplicates++;
    signatures.add(key);
  }
  return {
    duplicates,
    columns: data.columns.map((column, i) => {
      const values = data.rows.map((r) => r.values[i]);
      const present = values.filter((v) => !missing(v));
      const type = !present.length
        ? "Empty"
        : present.every((v) => /^[-+]?\d+(\.\d+)?$/.test(v))
          ? "Numeric text"
          : present.every((v) => /^(true|false)$/i.test(v))
            ? "Boolean text"
            : present.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v))
              ? "Date-like text"
              : "Text / mixed";
      return { ...column, missing: values.length - present.length, type };
    }),
  };
}

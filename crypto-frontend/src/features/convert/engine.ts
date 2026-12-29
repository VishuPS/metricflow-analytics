import Papa from "papaparse";
import { LIMITS } from "../migrate/types";
import { safeCell } from "../migrate/exporters/safe-cell";
import { parseExactJSON } from "./json";
import { readExcel, writeExcel } from "./xlsx";
import { displayCell } from "./types";
import type {
  Cell,
  ConversionBook,
  ConvertedFile,
  ExportOptions,
  Format,
  ImportOptions,
  Table,
} from "./types";

export const formats: Format[] = ["csv", "xlsx", "json", "tsv"];
const delimiters = [",", ";", "\t", "|"];
export function detectFormat(name: string, buffer: ArrayBuffer): Format {
  const extension = name.split(".").pop()?.toLowerCase();
  if (formats.includes(extension as Format)) return extension as Format;
  if (extension !== "txt" && name.includes("."))
    throw Error(
      "Unsupported format. Choose CSV, XLSX, JSON or TSV (not XLS/XLSM).",
    );
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 80 && bytes[1] === 75) return "xlsx";
  const text = new TextDecoder()
    .decode(bytes.subarray(0, 2048))
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (/^[\[{]/.test(text)) return "json";
  return text.includes("\t") ? "tsv" : "csv";
}
function checkTable(table: Table) {
  if (
    !table.columns.length ||
    table.columns.length > LIMITS.columns ||
    table.rows.length > LIMITS.rows ||
    (table.rows.length + 1) * table.columns.length > LIMITS.cells
  )
    throw Error(
      "Dataset exceeds row, column or cell safety limits, or has no columns.",
    );
  let chars = 0;
  for (const row of [table.columns, ...table.rows]) {
    for (const value of row) {
      if (
        value !== undefined &&
        value !== null &&
        !["string", "boolean", "number"].includes(typeof value)
      )
        throw Error("Unsupported cell type.");
      if (typeof value === "number" && !Number.isFinite(value))
        throw Error("Non-finite numbers are unsupported.");
      const text = displayCell(value);
      if (text.length > LIMITS.cellChars || text.includes("\0"))
        throw Error("Cell exceeds text safety limits or contains NUL.");
      chars += text.length;
      if (chars > LIMITS.totalChars)
        throw Error("Dataset exceeds text-memory safety limits.");
    }
  }
}
export { checkTable as validateTable };
function tableFromMatrix(
  name: string,
  matrix: Cell[][],
  header: boolean,
  warnings: Set<string>,
): Table {
  const width = matrix.reduce((n, r) => Math.max(n, r.length), 0);
  if (!width) throw Error("The selected worksheet or delimited file is empty.");
  const columns = Array.from({ length: width }, (_, i) =>
    header ? displayCell(matrix[0]?.[i]) : `Column ${i + 1}`,
  );
  if (matrix.some((r) => r.length !== width))
    warnings.add(
      "Unequal row widths are padded with empty cells; no values are discarded.",
    );
  const rows = matrix
    .slice(header ? 1 : 0)
    .map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  const table = { name, columns, rows };
  checkTable(table);
  if (
    columns.some((c) => !c.trim()) ||
    new Set(columns).size !== columns.length
  )
    warnings.add(
      "Blank or duplicate headers are retained for tabular output. JSON output requires nonblank, unique headers; choose no input header to generate names.",
    );
  if (header && matrix[0]?.some((v) => typeof v !== "string"))
    warnings.add("Column names are represented as text.");
  return table;
}
function parseDelimited(text: string, delimiter: string): Cell[][] {
  const matrix: Cell[][] = [];
  let error = "",
    cells = 0,
    chars = 0;
  Papa.parse<string[]>(text, {
    delimiter,
    delimitersToGuess: delimiters,
    dynamicTyping: false,
    skipEmptyLines: true,
    step(result, parser) {
      if (result.errors.some((e) => e.type === "Quotes"))
        error = "Malformed CSV/TSV quoting. Check closing quotes.";
      const row = result.data;
      cells += row.length;
      for (const value of row) chars += value.length;
      if (
        matrix.length >= LIMITS.rows + 1 ||
        row.length > LIMITS.columns ||
        cells > LIMITS.cells ||
        chars > LIMITS.totalChars ||
        row.some((v) => v.length > LIMITS.cellChars || v.includes("\0"))
      )
        error =
          "Delimited file exceeds row, column, cell or text safety limits.";
      if (error) parser.abort();
      else matrix.push(row);
    },
  });
  if (error) throw Error(error);
  return matrix;
}
function jsonTable(
  value: unknown,
  flatten: boolean,
  warnings: Set<string>,
): Table {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.rows)
    throw Error(
      "JSON must be a nonempty array of objects within the row limit.",
    );
  const columns: string[] = [],
    known = new Set<string>();
  const rows: Map<string, Cell>[] = [];
  const escapeKey = (s: string) =>
    s.replaceAll("\\", "\\\\").replaceAll(".", "\\.");
  let cells = 0;
  for (const record of value) {
    if (!record || typeof record !== "object" || Array.isArray(record))
      throw Error(
        "Every JSON row must be an object; arrays of arrays and scalar rows are unsupported.",
      );
    const fields = new Map<string, Cell>();
    function visit(
      obj: Record<string, unknown>,
      prefix: string,
      depth: number,
    ) {
      if (depth > 16) throw Error("JSON exceeds nesting safety limits.");
      for (const [key, v] of Object.entries(obj)) {
        const path = prefix + (flatten ? escapeKey(key) : key);
        if (!key || key.length > LIMITS.cellChars)
          throw Error(
            "JSON requires nonblank property names within text limits.",
          );
        if (v && typeof v === "object") {
          if (!flatten)
            throw Error(
              "Nested JSON found. Enable nested-object flattening to continue.",
            );
          if (!Array.isArray(v) && Object.keys(v).length) {
            visit(v as Record<string, unknown>, path + ".", depth + 1);
            continue;
          }
          fields.set(path, JSON.stringify(v));
          warnings.add(
            "Nested objects are flattened with dotted paths (literal dots/backslashes escaped). Arrays and empty objects become JSON text cells; conversion does not reconstruct nesting.",
          );
        } else fields.set(path, v as Cell);
        if (++cells > LIMITS.cells)
          throw Error("JSON exceeds cell safety limits.");
        if (!known.has(path)) {
          known.add(path);
          columns.push(path);
        }
        if (columns.length > LIMITS.columns)
          throw Error("JSON exceeds column safety limits.");
      }
    }
    visit(record as Record<string, unknown>, "", 0);
    rows.push(fields);
  }
  if (flatten && columns.some((c) => c.includes(".")))
    warnings.add(
      "Nested JSON paths are flattened and escaped; nesting is not reconstructed on export.",
    );
  const table = {
    name: "JSON",
    columns,
    rows: rows.map((r) => columns.map((c) => r.get(c))),
  };
  checkTable(table);
  return table;
}
export async function importFile(
  filename: string,
  buffer: ArrayBuffer,
  options: ImportOptions,
): Promise<ConversionBook> {
  if (!buffer.byteLength) throw Error("The selected file is empty.");
  if (buffer.byteLength > LIMITS.fileBytes)
    throw Error("Maximum file size is 15 MiB.");
  if (
    !["utf-8", "utf-16le", "utf-16be"].includes(options.encoding) ||
    !["auto", ...delimiters].includes(options.delimiter) ||
    typeof options.header !== "boolean" ||
    typeof options.flatten !== "boolean"
  )
    throw Error("Invalid import options.");
  const format = detectFormat(filename, buffer),
    warnings = new Set<string>();
  let sheets: Table[];
  if (format === "xlsx") {
    const parsed = await readExcel(buffer, filename, warnings);
    sheets = parsed.map((s) =>
      s.matrix.length
        ? tableFromMatrix(s.name, s.matrix, options.header, warnings)
        : { name: s.name, columns: [], rows: [] },
    );
  } else {
    let text: string;
    try {
      text = new TextDecoder(format === "json" ? "utf-8" : options.encoding, {
        fatal: true,
      })
        .decode(buffer)
        .replace(/^\uFEFF/, "");
    } catch {
      throw Error(
        "Invalid text encoding. Choose the correct encoding for CSV/TSV; JSON must be UTF-8.",
      );
    }
    if (!text.trim()) throw Error("The selected file is empty.");
    if (text.includes("\0") || /^\s*(<\?xml|<!doctype|<html\b)/i.test(text))
      throw Error("Unsupported or binary file content.");
    if (text.length > LIMITS.totalChars)
      throw Error("File exceeds text-memory safety limits.");
    sheets =
      format === "json"
        ? [jsonTable(parseExactJSON(text, warnings), options.flatten, warnings)]
        : [
            tableFromMatrix(
              format.toUpperCase(),
              parseDelimited(
                text,
                format === "tsv"
                  ? "\t"
                  : options.delimiter === "auto"
                    ? ""
                    : options.delimiter,
              ),
              options.header,
              warnings,
            ),
          ];
    if (format === "csv" || format === "tsv")
      warnings.add(
        "Delimited values stay text to preserve identifiers, leading zeros and dates. No automatic type inference is performed.",
      );
    if (format === "csv" || format === "tsv")
      warnings.add(
        "Empty physical lines are ignored; rows containing delimiters or quoted empty cells are retained.",
      );
  }
  if (sheets.every((sheet) => !sheet.columns.length))
    throw Error(
      "The workbook has no nonempty worksheets. Choose a file containing data or headers.",
    );
  return { filename, format, sheets, warnings: [...warnings] };
}
function encodeText(
  text: string,
  encoding: ExportOptions["encoding"],
): Uint8Array<ArrayBuffer> {
  if (/[\ud800-\udfff]/u.test(text))
    throw Error(
      "Text contains an unpaired Unicode surrogate. Use JSON to preserve its escape sequence.",
    );
  if (text.length > LIMITS.zipBytes)
    throw Error("Output exceeds memory safety limits.");
  if (encoding === "utf-16le") {
    if (2 + text.length * 2 > LIMITS.zipBytes)
      throw Error("Output exceeds memory safety limits.");
    const bytes = new Uint8Array(2 + text.length * 2),
      view = new DataView(bytes.buffer);
    view.setUint16(0, 0xfeff, true);
    for (let i = 0; i < text.length; i++)
      view.setUint16(2 + i * 2, text.charCodeAt(i), true);
    return bytes;
  }
  const bytes = new TextEncoder().encode(
    (encoding === "utf-8-bom" ? "\uFEFF" : "") + text,
  );
  if (bytes.length > LIMITS.zipBytes)
    throw Error("Output exceeds memory safety limits.");
  return bytes;
}
export function convert(
  book: ConversionBook,
  options: ExportOptions,
): ConvertedFile {
  if (
    !formats.includes(options.target) ||
    !delimiters.includes(options.delimiter) ||
    !["utf-8", "utf-8-bom", "utf-16le"].includes(options.encoding) ||
    !Number.isInteger(options.sheet) ||
    typeof options.header !== "boolean"
  )
    throw Error("Invalid conversion options.");
  const table = book.sheets[options.sheet];
  if (!table) throw Error("Select a valid worksheet.");
  checkTable(table);
  const warnings = new Set(book.warnings);
  let bytes: Uint8Array<ArrayBuffer>, mime: string;
  if (options.target === "xlsx") {
    bytes = writeExcel(table, options.header);
    mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    warnings.add(
      "XLSX contains only the selected worksheet, stored without compression. Text cells are explicit text, never executable formulas. Blank, null and missing cells cannot remain distinct.",
    );
  } else if (options.target === "json") {
    if (
      table.columns.some((c) => !c.trim()) ||
      new Set(table.columns).size !== table.columns.length
    )
      throw Error(
        "JSON requires nonblank, unique column names. Disable input headers to generate names, or correct the source file.",
      );
    const records: string[] = [];
    let chars = 2;
    for (const row of table.rows) {
      const record = JSON.stringify(
        Object.fromEntries(
          table.columns.flatMap((c, i) =>
            row[i] === undefined ? [] : [[c, row[i]]],
          ),
        ),
      );
      chars += record.length + 2;
      if (chars > LIMITS.zipBytes)
        throw Error("JSON output exceeds memory safety limits.");
      records.push(record);
    }
    bytes = encodeText(`[${records.join(",\n")}]`, "utf-8");
    mime = "application/json;charset=utf-8";
  } else {
    const delimiter = options.target === "tsv" ? "\t" : options.delimiter;
    let protectedCount = 0;
    const rows: Cell[][] = options.header
      ? [table.columns, ...table.rows]
      : table.rows;
    const lines: string[] = [];
    let chars = 0;
    for (const row of rows) {
      const line = row
        .map((v) => {
          const safe = safeCell(displayCell(v));
          if (safe.protected) protectedCount++;
          return safe.escaped;
        })
        .join(delimiter);
      chars += line.length + 2;
      if (chars > LIMITS.zipBytes)
        throw Error("Output exceeds memory safety limits.");
      lines.push(line);
    }
    bytes = encodeText(lines.join("\r\n") + "\r\n", options.encoding);
    mime = `${options.target === "tsv" ? "text/tab-separated-values" : "text/csv"};charset=${options.encoding === "utf-16le" ? "utf-16le" : "utf-8"}`;
    warnings.add(
      "CSV/TSV do not carry data types: null, missing and empty cells become empty text. Dates are not inferred.",
    );
    if (protectedCount)
      warnings.add(
        `${protectedCount} formula-like cells/headers are apostrophe-prefixed for spreadsheet safety (including negative values). This deliberately changes their literal text; review the destination's typing.`,
      );
  }
  if (bytes.length > LIMITS.zipBytes)
    throw Error("Output exceeds memory safety limits.");
  const stem =
    book.filename
      .replace(/\.[^.]*$/, "")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .slice(0, 100) || "converted";
  return {
    bytes,
    filename: `${stem}-converted.${options.target}`,
    mime,
    warnings: [...warnings],
  };
}

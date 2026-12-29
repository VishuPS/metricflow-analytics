import Papa from "papaparse";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { LIMITS, type Issue, type Workbook } from "../types";
import { checkMatrix } from "../engine/dataset";
import { unzipWorkbook, utf8 } from "./zip";
export function parseCSV(text: string, filename = "spreadsheet.csv"): Workbook {
  text = text.replace(/^\uFEFF/, "");
  if (!text.trim()) throw new Error("The CSV file is empty.");
  if (text.includes("\0") || /^\s*(<\?xml|<!doctype|<html\b)/i.test(text))
    throw new Error("The file is not supported UTF-8 CSV content.");
  const detected = Papa.parse<string[]>(text, {
    preview: 10,
    delimiter: "",
    delimitersToGuess: [",", ";", "\t", "|"],
    dynamicTyping: false,
    skipEmptyLines: true,
  }).meta.delimiter;
  const matrix: string[][] = [];
  let parseError = "";
  let chars = 0,
    cells = 0;
  Papa.parse<string[]>(text, {
    delimiter: detected || ",",
    dynamicTyping: false,
    skipEmptyLines: true,
    step(result, parser) {
      if (result.errors.some((e) => e.type === "Quotes")) {
        parseError = "Malformed CSV quoting. Check closing quotes.";
        parser.abort();
        return;
      }
      const row = result.data;
      cells += row.length;
      for (const cell of row) chars += cell.length;
      if (
        row.length > LIMITS.columns ||
        matrix.length >= LIMITS.rows + 1 ||
        cells > LIMITS.cells ||
        chars > LIMITS.totalChars ||
        row.some((c) => c.length > LIMITS.cellChars)
      ) {
        parseError = "CSV exceeds row, column, cell or text safety limits.";
        parser.abort();
        return;
      }
      matrix.push(row);
    },
  });
  if (parseError) throw new Error(parseError);
  checkMatrix(matrix);
  return {
    filename,
    kind: "csv",
    delimiter: detected || ",",
    sheets: [{ name: "CSV", matrix }],
    issues: [],
  };
}
type XML = Record<string, any>; // XML nodes are validated structurally below; never evaluated or injected into HTML.
const array = (value: any): any[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
const textOf = (value: any): string =>
  value === undefined
    ? ""
    : typeof value === "string" || typeof value === "number"
      ? String(value)
      : Array.isArray(value)
        ? value.map(textOf).join("")
        : textOf(value["#text"]) +
          array(value.r)
            .map((r) => textOf(r.t))
            .join("");
function xml(source: string): XML {
  if (/<!DOCTYPE|<!ENTITY/i.test(source))
    throw new Error(
      "XML entities and external document declarations are prohibited.",
    );
  const valid = XMLValidator.validate(source);
  if (valid !== true) throw new Error("Corrupted XLSX XML content.");
  const parsed: unknown = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    removeNSPrefix: true,
    processEntities: true,
  }).parse(source);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid workbook XML structure.");
  return parsed as XML;
}
export async function parseXLSX(
  buffer: ArrayBuffer,
  filename: string,
): Promise<Workbook> {
  const files = await unzipWorkbook(buffer);
  const workbook = xml(files.get("xl/workbook.xml")!),
    relations = xml(files.get("xl/_rels/workbook.xml.rels")!);
  const links = new Map<string, string>();
  for (const relation of array(relations.Relationships?.Relationship)) {
    if (relation["@_TargetMode"] === "External")
      throw new Error("External workbook relationships are unsupported.");
    const target = String(relation["@_Target"] ?? "");
    if (
      !target ||
      target.includes("..") ||
      target.includes("\\") ||
      target.includes(":")
    )
      throw new Error("Invalid workbook relationship.");
    const id = String(relation["@_Id"] ?? "");
    if (!id || links.has(id))
      throw new Error("Duplicate or missing workbook relationship identifier.");
    links.set(id, target.startsWith("/xl/") ? target.slice(1) : `xl/${target}`);
  }
  const shared: string[] = [];
  if (files.has("xl/sharedStrings.xml"))
    for (const item of array(xml(files.get("xl/sharedStrings.xml")!).sst?.si)) {
      const value =
        textOf(item.t) +
        array(item.r)
          .map((r) => textOf(r.t))
          .join("");
      if (value.length > LIMITS.cellChars || shared.length >= LIMITS.cells)
        throw new Error("Shared string table exceeds safety limits.");
      shared.push(value);
    }
  const issues: Issue[] = [
    {
      code: "XLSX_STORED_VALUES",
      severity: "warning",
      message:
        "XLSX stored values are imported as text. Styles, merged-cell presentation and number formatting are not reproduced. Convert serial dates only with an explicit Excel date format.",
    },
  ];
  let omittedWarnings = 0;
  function record(issue: Issue) {
    if (issues.length < LIMITS.warnings) issues.push(issue);
    else omittedWarnings++;
  }
  if (
    workbook.workbook?.workbookPr?.["@_date1904"] === "1" ||
    workbook.workbook?.workbookPr?.["@_date1904"] === "true"
  )
    issues.push({
      code: "EXCEL_1904",
      severity: "warning",
      message:
        "This workbook uses the 1904 date system. Choose Excel 1904 when normalizing serial dates.",
    });
  const sheets: Workbook["sheets"] = [];
  let totalCells = 0;
  const declarations = array(workbook.workbook?.sheets?.sheet);
  if (!declarations.length || declarations.length > 20)
    throw new Error("Workbook must contain 1–20 worksheets.");
  for (const sheet of declarations) {
    const name = String(sheet["@_name"] ?? "");
    if (!name || name.length > 128 || sheets.some((s) => s.name === name))
      throw new Error("Invalid or duplicate worksheet name.");
    const target = links.get(String(sheet["@_id"]));
    if (
      !target ||
      !/^xl\/worksheets\/[^/]+\.xml$/.test(target) ||
      !files.has(target)
    )
      throw new Error("Unsupported or missing worksheet relationship.");
    const document = xml(files.get(target)!);
    if (!document.worksheet) throw new Error("Invalid worksheet content.");
    const matrix: string[][] = [];
    const seen = new Set<string>();
    for (const row of array(document.worksheet.sheetData?.row)) {
      const number = Number(row["@_r"]);
      if (!Number.isInteger(number) || number < 1 || number > LIMITS.rows + 1)
        throw new Error("Worksheet row index exceeds safety limit.");
      const values = matrix[number - 1] ?? [];
      matrix[number - 1] = values;
      for (const cell of array(row.c)) {
        const ref = String(cell["@_r"] ?? ""),
          match = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref);
        if (!match || Number(match[2]) !== number || seen.has(ref))
          throw new Error("Invalid or duplicate worksheet cell reference.");
        seen.add(ref);
        let column = 0;
        for (const char of match[1])
          column = column * 26 + char.charCodeAt(0) - 64;
        if (column > LIMITS.columns || ++totalCells > LIMITS.cells)
          throw new Error("Workbook exceeds column or total cell limit.");
        let value = "";
        if (cell.f !== undefined) {
          value = "=" + textOf(cell.f);
          record({
            code: "FORMULA_NOT_EXECUTED",
            severity: "warning",
            row: number,
            column: match[1],
            message: `Formula in ${name}!${ref} preserved as text; it was not executed. CSV export protects formula-like values.`,
          });
        } else if (cell["@_t"] === "s") {
          const index = Number(textOf(cell.v));
          if (!Number.isInteger(index) || index < 0 || index >= shared.length)
            throw new Error("Invalid shared string reference.");
          value = shared[index];
        } else if (cell["@_t"] === "inlineStr")
          value =
            textOf(cell.is?.t) +
            array(cell.is?.r)
              .map((r) => textOf(r.t))
              .join("");
        else {
          if (cell["@_t"] && !["n", "b", "d", "str", "e"].includes(cell["@_t"]))
            throw new Error("Unsupported Excel cell type.");
          value = textOf(cell.v);
          if (cell["@_t"] === "e")
            record({
              code: "EXCEL_ERROR",
              severity: "warning",
              row: number,
              column: match[1],
              message: `Stored Excel error in ${name}!${ref} is preserved.`,
            });
        }
        if (value.length > LIMITS.cellChars || value.includes("\0"))
          throw new Error("Invalid or oversized XLSX cell.");
        values[column - 1] = value;
      }
    }
    const dense = Array.from({ length: matrix.length }, (_, i) =>
      Array.from(
        { length: matrix[i]?.length ?? 0 },
        (_, j) => matrix[i][j] ?? "",
      ),
    );
    checkMatrix(dense);
    sheets.push({ name, matrix: dense });
  }
  if (
    sheets.reduce(
      (n, s) => n + s.matrix.reduce((sum, r) => sum + r.length, 0),
      0,
    ) > LIMITS.cells
  )
    throw new Error("Combined worksheets exceed cell safety limit.");
  if (omittedWarnings)
    issues.push({
      code: "ADDITIONAL_XLSX_WARNINGS",
      severity: "warning",
      count: omittedWarnings,
      message: `${omittedWarnings} additional formula/error warnings omitted from detailed display.`,
    });
  return { filename, kind: "xlsx", sheets, issues };
}
export async function parseFile(
  name: string,
  buffer: ArrayBuffer,
  maxBytes: number = LIMITS.fileBytes,
): Promise<Workbook> {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > LIMITS.fileBytes
  )
    throw new Error("Invalid file-size limit.");
  if (buffer.byteLength > maxBytes)
    throw new Error(`Maximum file size is ${maxBytes / 1024 / 1024} MiB.`);
  if (!buffer.byteLength) throw new Error("The selected file is empty.");
  if (/\.csv$/i.test(name)) {
    try {
      return parseCSV(utf8(new Uint8Array(buffer)), name);
    } catch (error) {
      if (error instanceof TypeError)
        throw new Error(
          "CSV must use valid UTF-8. Re-save the file as UTF-8 CSV.",
        );
      throw error;
    }
  }
  if (/\.xlsx$/i.test(name)) return parseXLSX(buffer, name);
  throw new Error(
    "Choose a .csv or .xlsx file. XLS, XLSM, encrypted files and other formats are unsupported.",
  );
}

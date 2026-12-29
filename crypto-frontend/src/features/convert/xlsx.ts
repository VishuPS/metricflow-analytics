import { XMLParser } from "fast-xml-parser";
import { parseXLSX } from "../migrate/parsers";
import { crc32, unzipWorkbook } from "../migrate/parsers/zip";
import { LIMITS } from "../migrate/types";
import type { Cell, Table } from "./types";
import { safeNumber } from "./json";

// XML shape is validated first by the existing bounded Migrate reader.
type Node = Record<string, any>;
const list = (n: any): Node[] =>
  n === undefined ? [] : Array.isArray(n) ? n : [n];
const nodeText = (n: any): string =>
  n === undefined
    ? ""
    : typeof n === "object"
      ? String(n["#text"] ?? "")
      : String(n);
const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  removeNSPrefix: true,
});
export async function readExcel(
  buffer: ArrayBuffer,
  filename: string,
  warnings: Set<string>,
) {
  const book = await parseXLSX(buffer, filename);
  const files = await unzipWorkbook(buffer);
  const workbook = parser.parse(files.get("xl/workbook.xml")!) as Node;
  const relations = list(
    parser.parse(files.get("xl/_rels/workbook.xml.rels")!).Relationships
      .Relationship,
  );
  const declarations = list(workbook.workbook.sheets.sheet);
  warnings.add(
    "Excel formatting, charts, merged-cell layout and formula results are not reproduced. Formulas remain literal text; serial dates remain serial values, never guessed dates.",
  );
  if (["1", "true"].includes(workbook.workbook.workbookPr?.["@_date1904"]))
    warnings.add(
      "Source workbook uses the Excel 1904 date system; numeric serial dates are not converted.",
    );
  return book.sheets.map((sheet, index) => {
    const relation = relations.find(
      (r) => r["@_Id"] === declarations[index]["@_id"],
    )!;
    const path = relation["@_Target"].startsWith("/xl/")
      ? relation["@_Target"].slice(1)
      : `xl/${relation["@_Target"]}`;
    const matrix: Cell[][] = sheet.matrix.map((r) =>
      r.map((v) =>
        v.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) =>
          String.fromCharCode(parseInt(hex, 16)),
        ),
      ),
    );
    for (const row of list(
      parser.parse(files.get(path)!).worksheet.sheetData?.row,
    )) {
      for (const cell of list(row.c)) {
        const ref = /^([A-Z]+)(\d+)$/.exec(cell["@_r"])!;
        let col = 0;
        for (const c of ref[1]) col = col * 26 + c.charCodeAt(0) - 64;
        const r = Number(ref[2]) - 1;
        const type = cell["@_t"];
        if (cell.f !== undefined) continue;
        const raw = nodeText(cell.v);
        if (type === "b") {
          if (raw !== "0" && raw !== "1")
            throw Error("Invalid Excel boolean value.");
          matrix[r][col - 1] = raw === "1";
        } else if ((!type || type === "n") && raw !== "") {
          if (!/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw))
            throw Error("Invalid Excel numeric value.");
          matrix[r][col - 1] = safeNumber(raw);
          if (typeof matrix[r][col - 1] === "string")
            warnings.add(
              "Excel numbers that would lose precision are retained as text; precision already lost in the source cannot be restored.",
            );
        }
      }
    }
    return { name: sheet.name, matrix };
  });
}
const xml = (s: string) => {
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(s) ||
    /[\ud800-\udfff]/u.test(s)
  )
    throw Error(
      "XLSX cannot represent an invalid Unicode or XML control character. Choose JSON instead.",
    );
  // Escape OOXML literal escape sequences as well as XML entities.
  return s
    .replace(/_x[0-9a-f]{4}_/gi, (v) => `_x005F_${v.slice(1)}`)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "_x000D_");
};
function column(index: number): string {
  let result = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
export function storeZip(
  files: Record<string, string>,
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [],
    central: Uint8Array[] = [];
  let offset = 0,
    expanded = 0;
  for (const [name, text] of Object.entries(files)) {
    const label = encoder.encode(name),
      data = encoder.encode(text);
    if (
      data.length > LIMITS.xmlBytes ||
      (expanded += data.length) > LIMITS.zipBytes
    )
      throw Error(
        "XLSX output exceeds XML or expanded archive memory limits. Use a smaller dataset.",
      );
    const local = new Uint8Array(30 + label.length + data.length),
      view = new DataView(local.buffer);
    const crc = crc32(data);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x800, true);
    view.setUint16(12, 33, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, label.length, true);
    local.set(label, 30);
    local.set(data, 30 + label.length);
    const entry = new Uint8Array(46 + label.length),
      e = new DataView(entry.buffer);
    e.setUint32(0, 0x02014b50, true);
    e.setUint16(4, 20, true);
    e.setUint16(6, 20, true);
    e.setUint16(8, 0x800, true);
    e.setUint16(14, 33, true);
    e.setUint32(16, crc, true);
    e.setUint32(20, data.length, true);
    e.setUint32(24, data.length, true);
    e.setUint16(28, label.length, true);
    e.setUint32(42, offset, true);
    entry.set(label, 46);
    locals.push(local);
    central.push(entry);
    offset += local.length;
  }
  const centralSize = central.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22),
    e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, locals.length, true);
  e.setUint16(10, locals.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let cursor = 0;
  for (const part of [...locals, ...central, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
export function writeExcel(
  table: Table,
  includeHeaders: boolean,
): Uint8Array<ArrayBuffer> {
  const rows = includeHeaders ? [table.columns, ...table.rows] : table.rows;
  let chars = 0;
  const body: string[] = [];
  for (const [r, row] of rows.entries()) {
    const cells = row
      .map((value, c) => {
        const ref = `${column(c)}${r + 1}`;
        if (value == null) return `<c r="${ref}"/>`;
        if (typeof value === "number")
          return `<c r="${ref}" t="n"><v>${value}</v></c>`;
        if (typeof value === "boolean")
          return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
      })
      .join("");
    const line = `<row r="${r + 1}">${cells}</row>`;
    chars += line.length;
    if (chars > LIMITS.xmlBytes)
      throw Error(
        "XLSX output exceeds worksheet memory limits. Use a smaller dataset.",
      );
    body.push(line);
  }
  return storeZip({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Converted" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body.join("")}</sheetData></worksheet>`,
  });
}

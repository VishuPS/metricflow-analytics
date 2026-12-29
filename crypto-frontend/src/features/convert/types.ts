export type Format = "csv" | "xlsx" | "json" | "tsv";
export type Cell = string | number | boolean | null | undefined;
export const displayCell = (v: Cell): string => (v == null ? "" : String(v));
export interface Table {
  name: string;
  columns: string[];
  rows: Cell[][];
}
export interface ConversionBook {
  filename: string;
  format: Format;
  sheets: Table[];
  warnings: string[];
}
export interface ImportOptions {
  delimiter: "auto" | "," | ";" | "\t" | "|";
  encoding: "utf-8" | "utf-16le" | "utf-16be";
  header: boolean;
  flatten: boolean;
}
export interface ExportOptions {
  target: Format;
  sheet: number;
  delimiter: "," | ";" | "\t" | "|";
  encoding: "utf-8" | "utf-8-bom" | "utf-16le";
  header: boolean;
}
export const defaultImport: ImportOptions = {
  delimiter: "auto",
  encoding: "utf-8",
  header: true,
  flatten: true,
};
export const defaultExport: ExportOptions = {
  target: "xlsx",
  sheet: 0,
  delimiter: ",",
  encoding: "utf-8-bom",
  header: true,
};
export interface ConvertedFile {
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  mime: string;
  warnings: string[];
}

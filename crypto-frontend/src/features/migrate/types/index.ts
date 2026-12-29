export const LIMITS = {
  fileBytes: 15 * 1024 * 1024,
  rows: 20000,
  columns: 100,
  cells: 250000,
  cellChars: 16384,
  totalChars: 12_000_000,
  zipBytes: 30 * 1024 * 1024,
  xmlBytes: 12 * 1024 * 1024,
  warnings: 500,
  recipeBytes: 256 * 1024,
  steps: 40,
} as const;
export interface Issue {
  code: string;
  message: string;
  severity: "warning" | "error";
  row?: number;
  column?: string;
  step?: number;
  count?: number;
}
export interface Column {
  key: string;
  name: string;
}
export interface Row {
  id: number;
  values: string[];
}
export interface Dataset {
  filename: string;
  kind: "csv" | "xlsx";
  sheet: string;
  columns: Column[];
  rows: Row[];
  issues: Issue[];
}
export interface Workbook {
  filename: string;
  kind: "csv" | "xlsx";
  delimiter?: string;
  sheets: { name: string; matrix: string[][] }[];
  issues: Issue[];
}
export type DateFormat =
  | "YYYY-MM-DD"
  | "DD/MM/YYYY"
  | "MM/DD/YYYY"
  | "DD-MM-YYYY"
  | "YYYY/MM/DD"
  | "EXCEL_1900"
  | "EXCEL_1904";
export type Step =
  | { type: "remove_rows"; start: number; count: number }
  | { type: "move_rows"; start: number; count: number; destination: number }
  | {
      type: "shift_cells";
      columns: string[];
      start: number;
      count: number;
      offset: number;
      overwrite: boolean;
    }
  | { type: "trim_whitespace"; columns: string[]; collapse: boolean }
  | { type: "remove_duplicates"; columns: string[]; keep: "first" | "last" }
  | {
      type: "replace_missing";
      columns: string[];
      markers: string[];
      replacement: string;
    }
  | { type: "normalize_date"; columns: string[]; sourceFormat: DateFormat }
  | { type: "rename_columns"; names: { column: string; name: string }[] }
  | { type: "reorder_columns"; columns: string[] }
  | { type: "remove_columns"; columns: string[] }
  | {
      type: "normalize_text";
      columns: string[];
      mode: "lowercase" | "uppercase" | "title" | "remove_characters";
      characters: string;
    };
export interface Recipe {
  schemaVersion: 1;
  name: string;
  inputColumns: string[];
  steps: Step[];
}
export interface Result {
  dataset: Dataset;
  issues: Issue[];
  warningCount: number;
  invalidValues: number;
  removedRows: Row[];
  deletedRowIds: number[];
  removedDuplicates: number;
  rowOrderChanged: boolean;
  shiftedCells: number;
  overwrittenCells: number;
  cellOverwrites: {
    row: number;
    column: string;
    step: number;
    before: string;
    after: string;
  }[];
  modifiedCells: number;
  renamedColumns: number;
  removedColumns: number;
  reordered: boolean;
  rowsBefore: number;
}
export type Mapping = Record<string, string>;
export const headerKey = (value: string) =>
  value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/gu, "_");

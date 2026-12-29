import type { Cell, ExportOptions, ImportOptions } from "../convert/types";
import type { Selection } from "../merge/types";
export interface Pair {
  before: string;
  after: string;
}
export interface CompareConfig {
  version: 1;
  mode: "keys" | "position";
  keys: Pair[];
  columns: Pair[];
  ignoreCase: boolean;
  normalizeWhitespace: boolean;
  nullKeys: "unmatched" | "match";
}
export const defaultConfig: CompareConfig = {
  version: 1,
  mode: "keys",
  keys: [],
  columns: [],
  ignoreCase: false,
  normalizeWhitespace: false,
  nullKeys: "unmatched",
};
export interface SchemaChange {
  kind: "added" | "removed" | "renamed" | "types";
  before: string;
  after: string;
  beforeTypes: string[];
  afterTypes: string[];
}
export interface Difference {
  kind: "added" | "removed" | "modified";
  beforeRow: number | null;
  afterRow: number | null;
  beforeColumn: string;
  afterColumn: string;
  beforeType: string;
  beforeValue: Cell;
  afterType: string;
  afterValue: Cell;
}
export interface CompareResult {
  summary: {
    added: number;
    removed: number;
    modified: number;
    unchanged: number;
    changedCells: number;
    beforeRows: number;
    afterRows: number;
  };
  schema: SchemaChange[];
  preview: Difference[];
  warnings: string[];
  durationMs: number;
}
export type CompareRequest =
  | {
      type: "import";
      side: "before" | "after";
      name: string;
      buffer: ArrayBuffer;
      options: ImportOptions;
    }
  | { type: "inspect"; before: Selection; after: Selection }
  | {
      type: "compare";
      before: Selection;
      after: Selection;
      config: CompareConfig;
    }
  | { type: "export"; options: ExportOptions };

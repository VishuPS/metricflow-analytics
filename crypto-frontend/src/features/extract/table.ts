import type { Table } from "../convert/types";
import type { PDFPageProxy } from "pdfjs-dist";

export const MAX_PAGES = 100;
export const MAX_COLUMNS = 30;
export const MAX_ROWS = 500;
const MAX_RUNS = 12_000;
const MAX_TEXT = 250_000;

export class PdfPageTextLimit extends Error {}

export interface TextRun {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextCell {
  text: string;
  left: number;
  right: number;
}

export async function readPageText(page: PDFPageProxy, signal?: AbortSignal) {
  const reader = page.streamTextContent().getReader();
  const runs: TextRun[] = [];
  let textLength = 0;
  let skippedNonHorizontalText = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      signal?.throwIfAborted();
      for (const item of value.items) {
        if (!("str" in item)) continue;
        const text = item.str.trim();
        if (!text) continue;
        const [horizontal, vertical, , , x, y] = item.transform;
        if (
          horizontal <= 0 ||
          Math.abs(vertical) > 0.01 ||
          item.dir === "rtl"
        ) {
          skippedNonHorizontalText = true;
          continue;
        }
        textLength += text.length;
        if (runs.length >= MAX_RUNS || textLength > MAX_TEXT)
          throw new PdfPageTextLimit(
            "This PDF page has too much text to preview.",
          );
        runs.push({ text, x, y, width: item.width, height: item.height });
      }
    }
  } finally {
    reader.releaseLock();
  }
  const lines = collectLines(runs);
  if (lines.length > MAX_ROWS)
    throw new PdfPageTextLimit(
      `This page contains more than ${MAX_ROWS} source lines.`,
    );
  return { lines, skippedNonHorizontalText };
}

export function collectLines(runs: TextRun[]): TextCell[][] {
  const lines: { y: number; runs: TextRun[] }[] = [];
  for (const run of [...runs].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - run.y) <= 2) line.runs.push(run);
    else lines.push({ y: run.y, runs: [run] });
  }
  return lines.map(({ runs }) => {
    const cells: TextCell[] = [];
    for (const run of runs.sort((a, b) => a.x - b.x)) {
      const previous = cells.at(-1);
      const gap = previous ? run.x - previous.right : Infinity;
      if (previous && gap < Math.max(6, run.height * 0.6)) {
        previous.text += (gap > 0.8 ? " " : "") + run.text;
        previous.right = Math.max(previous.right, run.x + run.width);
      } else {
        cells.push({ text: run.text, left: run.x, right: run.x + run.width });
      }
    }
    return cells;
  });
}

export function defaultRange(lines: TextCell[][]) {
  const tableLines = lines.flatMap((line, index) =>
    line.length > 1 && line.length <= MAX_COLUMNS ? [index + 1] : [],
  );
  return {
    first: tableLines[0] ?? 1,
    last: tableLines.at(-1) ?? lines.length,
  };
}

export function inferTable(
  lines: TextCell[][],
  first: number,
  last: number,
  useHeader: boolean,
): Table {
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 1 ||
    last < first ||
    last > lines.length
  ) {
    throw Error("Choose a valid range of source lines.");
  }
  const selection = lines.slice(first - 1, last);
  if (selection.some((line) => line.length > MAX_COLUMNS)) {
    throw Error(`Choose a range with no more than ${MAX_COLUMNS} columns.`);
  }
  const reference = selection.reduce((best, line) =>
    line.length > best.length ? line : best,
  );
  const boundaries = reference
    .slice(1)
    .map((cell, index) => (reference[index].right + cell.left) / 2);
  const rows = selection.map((line) => {
    const row = Array<string>(reference.length).fill("");
    for (const cell of line) {
      const boundary = boundaries.findIndex((value) => cell.left < value);
      const index = boundary < 0 ? row.length - 1 : boundary;
      row[index] = row[index] ? `${row[index]} ${cell.text}` : cell.text;
    }
    return row;
  });
  const header = useHeader ? rows.shift() : undefined;
  return {
    name: "Extracted table",
    columns: reference.map(
      (_, index) => header?.[index]?.trim() || `Column ${index + 1}`,
    ),
    rows,
  };
}

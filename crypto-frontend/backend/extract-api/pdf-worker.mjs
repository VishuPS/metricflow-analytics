import { parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  defaultRange,
  inferTable,
  MAX_COLUMNS,
  MAX_PAGES,
  PdfPageTextLimit,
  readPageText,
} from "../../src/features/extract/table.ts";

const reject = (code, message) => ({ error: { code, message } });
const pdfAssets = new URL("../../node_modules/pdfjs-dist/", import.meta.url);
const assetPath = (directory) =>
  fileURLToPath(new URL(directory, pdfAssets)).replaceAll("\\", "/");

async function extract({ data, options }) {
  const task = getDocument({
    data: new Uint8Array(data),
    standardFontDataUrl: assetPath("standard_fonts/"),
    cMapUrl: assetPath("cmaps/"),
    cMapPacked: true,
    enableXfa: false,
    disableFontFace: true,
    useWasm: false,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: true,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES)
      return reject(
        "PDF_PAGE_LIMIT",
        `Use a PDF with at most ${MAX_PAGES} pages.`,
      );
    if (options.page > pdf.numPages)
      return reject(
        "PAGE_OUT_OF_RANGE",
        "The requested page is outside the PDF.",
      );

    const { lines, skippedNonHorizontalText } = await readPageText(
      await pdf.getPage(options.page),
    );
    if (!lines.length)
      return reject(
        "NO_SELECTABLE_TEXT",
        "Choose a page with supported selectable text.",
      );

    const automatic = options.firstLine === undefined;
    const { first, last } = automatic
      ? defaultRange(lines)
      : { first: options.firstLine, last: options.lastLine };
    if (last > lines.length)
      return reject(
        "LINE_OUT_OF_RANGE",
        "The requested source lines are outside this page.",
      );
    if (lines.slice(first - 1, last).some((line) => line.length > MAX_COLUMNS))
      return reject(
        "COLUMN_LIMIT",
        `Choose a range with no more than ${MAX_COLUMNS} columns.`,
      );

    const { columns, rows } = inferTable(
      lines,
      first,
      last,
      options.header === "first",
    );
    if (!rows.length || (automatic && columns.length < 2))
      return reject(
        "NO_TABLE_FOUND",
        "Choose a page with a table or specify its source lines.",
      );

    const warnings = [
      {
        code: "REVIEW_REQUIRED",
        message:
          "Check inferred rows and columns against the PDF before importing.",
      },
    ];
    if (
      lines
        .slice(first - 1, last)
        .some((line) => line.length !== columns.length)
    )
      warnings.push({
        code: "IRREGULAR_ROWS",
        message:
          "Some lines have a different number of text groups. Check for empty or wrapped cells.",
      });
    if (skippedNonHorizontalText)
      warnings.push({
        code: "TEXT_SKIPPED",
        message: "Some rotated or right-to-left text was skipped.",
      });
    if (new Set(columns).size !== columns.length)
      warnings.push({
        code: "DUPLICATE_HEADERS",
        message:
          "Some column names repeat. Use column positions when reading the rows.",
      });

    return {
      page: options.page,
      pageCount: pdf.numPages,
      sourceLineCount: lines.length,
      sourceLineRange: { first, last },
      table: { columns, rows },
      warnings,
    };
  } catch (error) {
    if (error instanceof PdfPageTextLimit)
      return reject("PAGE_TEXT_LIMIT", error.message);
    if (error?.name === "PasswordException")
      return reject(
        "PASSWORD_PROTECTED_PDF",
        "Provide an unlocked copy of the PDF.",
      );
    if (
      ["InvalidPDFException", "FormatError", "UnknownErrorException"].includes(
        error?.name,
      )
    )
      return reject("INVALID_PDF", "The PDF could not be read.");
    throw error;
  } finally {
    await task.destroy();
  }
}

parentPort.postMessage(await extract(workerData));

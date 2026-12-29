import { parentPort, workerData } from "node:worker_threads";
import {
  compareTables,
  initialColumns,
  COMPARE_LIMITS,
} from "../../src/features/compare/engine";
import { defaultConfig } from "../../src/features/compare/types";
import { convert, importFile } from "../../src/features/convert/engine";
import { defaultExport, defaultImport } from "../../src/features/convert/types";
import { transformDataset } from "../../src/features/transform/engine";
import {
  defaultRule,
  validateDataset,
} from "../../src/features/validate/engine";

class InputError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function assertFields(form: FormData, allowed: string[]) {
  if ([...form.keys()].some((key) => !allowed.includes(key)))
    throw new InputError(
      "INVALID_FORM",
      "The form contains an unsupported field.",
      400,
    );
}

function single(form: FormData, key: string, required = true) {
  const values = form.getAll(key);
  if (values.length > 1 || (required && values.length !== 1))
    throw new InputError("INVALID_FORM", `Supply one ${key} field.`, 400);
  return values[0];
}

async function dataset(form: FormData, field: string, sheetField: string) {
  const file = single(form, field);
  const sheet = single(form, sheetField, false);
  if (
    !(file instanceof File) ||
    !file.size ||
    !/\.(csv|xlsx|json|tsv)$/i.test(file.name)
  )
    throw new InputError(
      "INVALID_FILE",
      `Supply a nonempty CSV, XLSX, JSON or TSV file in ${field}.`,
      400,
    );
  if (
    sheet !== undefined &&
    (typeof sheet !== "string" || !/^[1-9]\d{0,2}$/.test(sheet))
  )
    throw new InputError(
      "INVALID_SHEET",
      `${sheetField} must be a positive worksheet number.`,
      400,
    );
  const book = await importFile(
    file.name,
    await file.arrayBuffer(),
    defaultImport,
  );
  if (sheet === undefined && book.sheets.length > 1)
    throw new InputError(
      "SHEET_REQUIRED",
      `Choose a worksheet with ${sheetField}.`,
      422,
    );
  const index = Number(sheet ?? "1") - 1;
  const table = book.sheets[index];
  if (!table?.columns.length)
    throw new InputError(
      "INVALID_SHEET",
      `${sheetField} points to a missing or empty worksheet.`,
      422,
    );
  return { table, warnings: book.warnings, book, index };
}

const MAX_OUTPUT = 4 * 1024 * 1024;
function reportSize(entries: readonly unknown[]) {
  let bytes = 0;
  for (const entry of entries) {
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (bytes > MAX_OUTPUT)
      throw new InputError(
        "REPORT_TOO_LARGE",
        "The report exceeds 4 MiB. Use smaller or more targeted inputs.",
        422,
      );
  }
}

async function convertFile(form: FormData) {
  assertFields(form, ["file", "format", "sheet"]);
  const target = single(form, "format");
  if (
    target !== "csv" &&
    target !== "tsv" &&
    target !== "xlsx" &&
    target !== "json"
  )
    throw new InputError(
      "INVALID_FORMAT",
      "Choose csv, tsv, xlsx or json.",
      400,
    );
  const { book, index } = await dataset(form, "file", "sheet");
  const { bytes, filename, mime } = convert(book, {
    ...defaultExport,
    target,
    sheet: index,
  });
  if (bytes.byteLength > MAX_OUTPUT)
    throw new InputError(
      "FILE_TOO_LARGE",
      "The converted file exceeds 4 MiB.",
      422,
    );
  return { download: { bytes, filename, mime } };
}

async function clean(form: FormData) {
  assertFields(form, ["file", "steps", "sheet"]);
  const raw = single(form, "steps");
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 64 * 1024)
    throw new InputError(
      "INVALID_STEPS",
      "Supply a JSON steps array up to 64 KiB.",
      400,
    );
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new InputError("INVALID_STEPS", "Steps must be valid JSON.", 400);
  }
  if (!Array.isArray(input) || !input.length || input.length > 40)
    throw new InputError(
      "INVALID_STEPS",
      "Supply one to 40 cleaning steps.",
      400,
    );
  const steps = input.map((step) => {
    if (
      !step ||
      typeof step !== "object" ||
      Array.isArray(step) ||
      Object.keys(step).some((key) => key !== "op" && key !== "columns")
    )
      throw new InputError(
        "INVALID_STEPS",
        "Each step must name an operation.",
        400,
      );
    if (step.op === "remove_empty" && !Object.hasOwn(step, "columns"))
      return { op: "remove_empty", params: {} };
    if (step.op === "trim" || step.op === "dedupe") {
      const columns = step.columns === undefined ? [] : step.columns;
      if (
        Array.isArray(columns) &&
        columns.every(
          (column) => typeof column === "string" && column.trim(),
        ) &&
        (step.op === "dedupe" || columns.length)
      )
        return { op: step.op, params: { columns } };
    }
    throw new InputError(
      "INVALID_STEPS",
      "Use trim with text column names, remove_empty, or dedupe with optional column names.",
      400,
    );
  });
  const source = await dataset(form, "file", "sheet");
  const { table, view } = transformDataset(source.table, {
    version: 1,
    tool: "transform",
    steps,
    previewCount: steps.length,
  });
  reportSize([table.columns, ...table.rows]);
  return {
    summary: {
      inputRows: source.table.rows.length,
      outputRows: table.rows.length,
      removedRows: source.table.rows.length - table.rows.length,
      steps: view.applied,
    },
    table: { columns: table.columns, rows: table.rows },
    warnings: source.warnings,
  };
}

async function compare(form: FormData) {
  assertFields(form, ["before", "after", "key", "beforeSheet", "afterSheet"]);
  const names = form.getAll("key");
  if (
    !names.length ||
    names.length > COMPARE_LIMITS.keys ||
    names.some(
      (name) => typeof name !== "string" || !name.trim() || name.length > 1024,
    )
  )
    throw new InputError(
      "INVALID_KEY_COLUMNS",
      "Supply one to eight matching column names using key fields.",
      400,
    );
  const before = await dataset(form, "before", "beforeSheet");
  const after = await dataset(form, "after", "afterSheet");
  const config = {
    ...defaultConfig,
    keys: (names as string[]).map((name) => ({ before: name, after: name })),
    columns: initialColumns(before.table.columns, after.table.columns),
  };
  const { result, differences } = compareTables(
    before.table,
    after.table,
    config,
  );
  reportSize([...result.schema, ...differences]);
  return {
    summary: result.summary,
    schema: result.schema,
    differences,
    warnings: [
      ...new Set([...before.warnings, ...after.warnings, ...result.warnings]),
    ],
  };
}

async function validate(form: FormData) {
  assertFields(form, ["file", "rules", "sheet", "allowExtra"]);
  const text = single(form, "rules");
  const allowExtra = single(form, "allowExtra", false);
  if (
    typeof text !== "string" ||
    Buffer.byteLength(text) > 64 * 1024 ||
    (allowExtra !== undefined &&
      allowExtra !== "true" &&
      allowExtra !== "false")
  )
    throw new InputError(
      "INVALID_RULES",
      "Supply up to 64 KiB of JSON rules and true or false for allowExtra.",
      400,
    );
  let supplied: unknown;
  try {
    supplied = JSON.parse(text);
  } catch {
    throw new InputError("INVALID_RULES", "Rules must be valid JSON.", 400);
  }
  if (!Array.isArray(supplied) || !supplied.length || supplied.length > 100)
    throw new InputError(
      "INVALID_RULES",
      "Supply a JSON array with one to 100 column rules.",
      400,
    );
  const rules = supplied.map((rule) => {
    if (
      !rule ||
      typeof rule !== "object" ||
      Array.isArray(rule) ||
      typeof rule.column !== "string"
    )
      throw new InputError(
        "INVALID_RULES",
        "Each rule must name a column.",
        400,
      );
    return { ...defaultRule(rule.column), ...rule };
  });
  const source = await dataset(form, "file", "sheet");
  const { view, issues } = validateDataset(source.table, {
    version: 1,
    rules,
    allowExtra: allowExtra !== "false",
    corrections: [],
  });
  reportSize(issues);
  return {
    summary: {
      totalRows: view.totalRows,
      validRows: view.validRows,
      invalidRows: view.invalidRows,
      errors: view.errors,
      warnings: view.warnings,
      issueCount: view.issueCount,
    },
    valid: view.errors === 0,
    issues,
    warnings: source.warnings,
  };
}

const operations = { compare, validate, convert: convertFile, clean };

async function run({
  action,
  data,
  contentType,
}: {
  action: keyof typeof operations;
  data: ArrayBuffer;
  contentType: string;
}) {
  try {
    let form: FormData;
    try {
      form = await new Response(data, {
        headers: { "Content-Type": contentType },
      }).formData();
    } catch {
      throw new InputError("INVALID_FORM", "Send a valid multipart form.", 400);
    }
    return await operations[action](form);
  } catch (error) {
    if (error instanceof InputError)
      return {
        status: error.status,
        error: { code: error.code, message: error.message },
      };
    return {
      status: 422,
      error: {
        code: "DATASET_UNPROCESSABLE",
        message:
          error instanceof Error
            ? error.message
            : "The dataset could not be processed.",
      },
    };
  }
}

const result = await run(workerData);
parentPort!.postMessage(
  result,
  "download" in result && result.download ? [result.download.bytes.buffer] : [],
);

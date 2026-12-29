import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { supplierPdf } from "../../tests/fixtures/supplier-pdf.ts";
import { hashApiKey, openUsage, readClients } from "./access.mjs";
import { createExtractServer } from "./http.mjs";
import { openD1Usage } from "./d1-usage.mjs";

const key = "test_client." + "a".repeat(43);
const authorization = `Bearer ${key}`;

test("one company key can compare, validate, and extract against a shared quota", async (t) => {
  const clients = readClients(
    JSON.stringify([
      { id: "test_client", keyHash: hashApiKey(key), dailyLimit: 3 },
    ]),
  );
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const calls = [];
  const fakeD1 = async (url, input) => {
    assert.match(
      url,
      /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\//,
    );
    const { sql, params } = JSON.parse(input.body);
    calls.push(params);
    const results = database.prepare(sql).all(...params);
    return Response.json({
      success: true,
      result: [{ success: true, results }],
    });
  };
  const d1 = {
    accountId: "a".repeat(32),
    databaseId: "12345678-1234-1234-1234-123456789012",
    token: "test-only",
  };
  const server = createExtractServer({
    clients,
    usage: await openD1Usage(d1, fakeD1),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const before =
    "SKU,Price,Email\n0017,24.00,a@example.test\n0035,30.00,b@example.test";
  const after =
    "SKU,Price,Email\n0017,25.00,a@example.test\n0042,15.00,missing-at";
  const file = (name, value) => new File([value], name, { type: "text/csv" });

  const compareForm = new FormData();
  compareForm.set("before", file("before.csv", before));
  compareForm.set("after", file("after.csv", after));
  compareForm.append("key", "SKU");
  const request = (path, body, headers = { authorization }) =>
    fetch(origin + path, { method: "POST", headers, body });

  const denied = await request("/v1/compare", compareForm, {});
  assert.equal(denied.status, 401);
  assert.equal(
    calls.length,
    1,
    "The unauthenticated request must not query usage.",
  );
  const compared = await request("/v1/compare", compareForm);
  const diff = await compared.json();
  assert.equal(compared.status, 200, JSON.stringify(diff));
  assert.equal(compared.headers.get("X-RateLimit-Remaining"), "2");
  assert.deepEqual(
    [diff.summary.added, diff.summary.removed, diff.summary.modified],
    [1, 1, 1],
  );
  assert(
    diff.differences.some(
      (event) =>
        event.beforeColumn === "Price" &&
        event.beforeValue === "24.00" &&
        event.afterValue === "25.00",
    ),
  );
  assert(diff.differences.some((event) => event.afterValue === "0042"));

  const validateForm = new FormData();
  validateForm.set("file", file("after.csv", after));
  validateForm.set(
    "rules",
    JSON.stringify([
      { column: "SKU", required: true, unique: true },
      { column: "Price", type: "decimal", min: 0 },
      { column: "Email", type: "email" },
    ]),
  );
  const validated = await request("/v1/validate", validateForm);
  const report = await validated.json();
  assert.equal(validated.status, 200, JSON.stringify(report));
  assert.equal(validated.headers.get("X-RateLimit-Remaining"), "1");
  assert.equal(report.valid, false);
  assert.equal(report.summary.invalidRows, 1);
  assert(
    report.issues.some(
      (issue) =>
        issue.row === 2 &&
        issue.column === "Email" &&
        issue.severity === "error",
    ),
  );

  const extracted = await request("/v1/extract", supplierPdf(), {
    authorization,
    "Content-Type": "application/pdf",
  });
  assert.equal(extracted.status, 200);
  assert.equal(extracted.headers.get("X-RateLimit-Remaining"), "0");
  await extracted.json();
  assert.equal((await request("/v1/validate", validateForm)).status, 429);

  const newInstanceUsage = await openD1Usage(d1, fakeD1);
  assert.equal(
    (await newInstanceUsage.take(clients.get("test_client"))).allowed,
    false,
  );
  assert(
    calls.every(
      (params) =>
        !params.length || JSON.stringify(params) === '["test_client","3"]',
    ),
  );
});

test("authenticated Extract API returns text rows, enforces quota and persists counts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "metrillix-extract-api-"));
  const database = join(directory, "usage.sqlite");
  const clients = readClients(
    JSON.stringify([
      { id: "test_client", keyHash: hashApiKey(key), dailyLimit: 4 },
    ]),
  );
  const usage = openUsage(database);
  const server = createExtractServer({ clients, usage });
  server.listen(0, "127.0.0.1");

  try {
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const extract = (query = "", headers = {}, body = supplierPdf()) =>
      fetch(origin + "/v1/extract" + query, {
        method: "POST",
        headers: {
          "Content-Type": "application/pdf",
          authorization,
          ...headers,
        },
        body,
      });

    assert.equal((await fetch(origin + "/healthz")).status, 200);
    const unauthorized = await extract("", {
      authorization: `Bearer test_client.${"b".repeat(43)}`,
    });
    assert.equal(unauthorized.status, 401);
    assert.equal((await unauthorized.json()).error.code, "INVALID_API_KEY");
    const wrongType = await extract("", { "Content-Type": "application/json" });
    assert.equal(wrongType.status, 415);
    await wrongType.json();
    const invalidQuery = await extract("?page=1&page=2");
    assert.equal(invalidQuery.status, 400);
    await invalidQuery.json();

    const tooLarge = await new Promise((resolve, reject) => {
      const upload = request(
        origin + "/v1/extract",
        {
          method: "POST",
          headers: {
            authorization,
            "Content-Type": "application/pdf",
            "Content-Length": 16 * 1024 * 1024,
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      upload.once("error", reject);
      upload.end();
    });
    assert.equal(tooLarge, 413);

    const first = await extract();
    const result = await first.json();
    assert.equal(first.status, 200, JSON.stringify(result));
    assert.equal(first.headers.get("X-RateLimit-Remaining"), "3");
    assert.equal(first.headers.get("X-Request-Id"), result.requestId);
    assert.equal(first.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(result.table, {
      columns: ["SKU", "Pack", "Price"],
      rows: [
        ["0017", "12", "24.00"],
        ["0042", "", "15.00"],
      ],
    });
    assert.deepEqual(result.sourceLineRange, { first: 2, last: 4 });
    assert.equal(result.pageCount, 2);
    assert(result.warnings.some(({ code }) => code === "IRREGULAR_ROWS"));

    const explicit = await extract(
      "?page=1&firstLine=3&lastLine=3&header=none",
    );
    assert.equal(explicit.status, 200);
    assert.deepEqual((await explicit.json()).table.rows, [
      ["0017", "12", "24.00"],
    ]);

    const blank = await extract("?page=2");
    assert.equal(blank.status, 422);
    assert.equal((await blank.json()).error.code, "NO_SELECTABLE_TEXT");
    const invalid = await extract("", {}, Buffer.from("Not a PDF"));
    assert.equal(invalid.status, 422);
    assert.equal((await invalid.json()).error.code, "INVALID_PDF");

    const exhausted = await extract();
    assert.equal(exhausted.status, 429);
    assert.equal((await exhausted.json()).error.code, "DAILY_LIMIT_REACHED");
    assert(Number(exhausted.headers.get("Retry-After")) > 0);

    const restartedUsage = openUsage(database);
    try {
      assert.equal(
        restartedUsage.take(clients.get("test_client")).allowed,
        false,
      );
    } finally {
      restartedUsage.close();
    }
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    usage.close();
    await unlink(database);
    await rmdir(directory);
  }
});

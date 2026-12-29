import { openUsage, readClients } from "./access.mjs";
import { openD1Usage } from "./d1-usage.mjs";
import { openQuotaProxy } from "./quota-proxy.mjs";
import { createExtractServer } from "./http.mjs";
import { access } from "node:fs/promises";

const clients = readClients(process.env.EXTRACT_API_CLIENTS);
const database = process.env.EXTRACT_API_USAGE_DB;
const d1 = {
  accountId: process.env.METRILLIX_D1_ACCOUNT_ID,
  databaseId: process.env.METRILLIX_D1_DATABASE_ID,
  token: process.env.METRILLIX_D1_TOKEN,
};
const useD1 = Object.values(d1).some(Boolean);
const quotaUrl = process.env.METRILLIX_QUOTA_URL;
const port = Number(process.env.PORT ?? 8789);
const host = process.env.HOST ?? "127.0.0.1";
if ([database, useD1, quotaUrl].filter(Boolean).length > 1)
  throw Error("Choose one usage storage backend.");
if (!useD1 && !quotaUrl && (!database || database === ":memory:"))
  throw Error("Set a persistent EXTRACT_API_USAGE_DB path or configure D1.");
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("PORT must be a whole number between 1 and 65535.");

try {
  await access(new URL("./dist/data-worker.mjs", import.meta.url));
} catch {
  throw Error(
    "Build the API worker with pnpm extract:api:build before starting.",
  );
}
const usage = quotaUrl ? openQuotaProxy(quotaUrl) : useD1 ? await openD1Usage(d1) : openUsage(database);
const server = createExtractServer({ clients, usage });
server.on("close", usage.close);
server.listen(port, host, () => {
  console.log(`Metrillix API listening on ${host}:${port}`);
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => server.close());

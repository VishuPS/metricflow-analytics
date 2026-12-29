import { createHash, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const clientId = /^[a-z0-9][a-z0-9_-]{2,47}$/;
export const hashApiKey = (key) =>
  createHash("sha256").update(key).digest("hex");

export function readClients(json) {
  const clients = JSON.parse(json ?? "[]");
  if (!Array.isArray(clients) || !clients.length)
    throw Error("Configure at least one Extract API client.");
  const byId = new Map();
  for (const client of clients) {
    const { id, keyHash, dailyLimit } = client ?? {};
    if (
      typeof id !== "string" ||
      !clientId.test(id) ||
      byId.has(id) ||
      typeof keyHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(keyHash) ||
      !Number.isSafeInteger(dailyLimit) ||
      dailyLimit < 1 ||
      dailyLimit > 10_000
    ) {
      throw Error("Invalid client ID, duplicate ID, key hash, or daily limit.");
    }
    byId.set(id, { id, digest: Buffer.from(keyHash, "hex"), dailyLimit });
  }
  return byId;
}

export function authenticate(authorization, clients) {
  const match = /^Bearer ([a-z0-9][a-z0-9_-]{2,47})\.[A-Za-z0-9_-]{43}$/i.exec(
    authorization ?? "",
  );
  const client = match && clients.get(match[1]);
  return client &&
    timingSafeEqual(
      client.digest,
      Buffer.from(hashApiKey(authorization.slice(7)), "hex"),
    )
    ? client
    : null;
}

const DAY_MS = 86_400_000;

export function openUsage(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS extract_usage (
      day INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      used INTEGER NOT NULL,
      PRIMARY KEY (day, client_id)
    );
  `);
  const take = db.prepare(`
    INSERT INTO extract_usage(day, client_id, used) VALUES (?, ?, 1)
    ON CONFLICT(day, client_id) DO UPDATE SET used = used + 1
    WHERE used < ?
    RETURNING used
  `);
  const purge = db.prepare("DELETE FROM extract_usage WHERE day < ?");
  let latestDay;
  return {
    take({ id, dailyLimit }) {
      const now = Date.now();
      const day = Math.floor(now / DAY_MS);
      if (latestDay !== day) {
        purge.run(day - 1);
        latestDay = day;
      }
      const result = take.get(day, id, dailyLimit);
      return {
        allowed: !!result,
        remaining: result ? dailyLimit - result.used : 0,
        resetAt: (day + 1) * DAY_MS,
      };
    },
    close: () => db.close(),
  };
}

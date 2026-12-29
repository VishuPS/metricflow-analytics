import { createHash, timingSafeEqual } from "node:crypto";
import { quotaTake } from "./d1-usage.mjs";

const DAY_MS = 86_400_000;
const reply = (data, status) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/consume" || request.method !== "POST")
      return reply({ error: "NOT_FOUND" }, 404);
    const bearer = /^Bearer ([a-z0-9][a-z0-9_-]{2,47})\.[A-Za-z0-9_-]{43}$/i.exec(
      request.headers.get("Authorization") ?? "",
    );
    if (!bearer) return reply({ error: "INVALID_PROOF" }, 401);
    try {
      const client = JSON.parse(env.QUOTA_CLIENTS).find(({ id }) => id === bearer[1]);
      if (!client || !/^[a-f0-9]{64}$/.test(client.keyHash) ||
          !timingSafeEqual(Buffer.from(client.keyHash, "hex"), createHash("sha256").update(bearer[0].slice(7)).digest()))
        return reply({ error: "INVALID_PROOF" }, 401);
      if (!Number.isSafeInteger(client.dailyLimit) || client.dailyLimit < 1 || client.dailyLimit > 10_000)
        return reply({ error: "QUOTA_UNAVAILABLE" }, 503);
      const requestDay = Math.floor(Date.now() / DAY_MS);
      const row = await env.QUOTA_DB.prepare(quotaTake).bind(client.id, client.dailyLimit).first();
      return reply({
        limit: client.dailyLimit,
        allowed: !!row,
        remaining: row ? client.dailyLimit - row.used : 0,
        resetAt: ((row?.day ?? requestDay) + 1) * DAY_MS,
      }, 200);
    } catch {
      return reply({ error: "QUOTA_UNAVAILABLE" }, 503);
    }
  },
};

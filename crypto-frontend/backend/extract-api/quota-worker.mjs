import { createHash, timingSafeEqual } from "node:crypto";
import { quotaTake } from "./d1-usage.mjs";
import { API_PLANS, monthlyTake, nextUtcMonth, quotaResult } from "./plans.mjs";
import {
  applyStripeEvent,
  billingAvailable,
  billingBody,
  BillingError,
  checkout,
  planFor,
  portal,
} from "./api-billing.mjs";

const DAY_MS = 86_400_000;
const reply = (data, status) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/stripe/webhook" && request.method === "POST") {
      try {
        const raw = await billingBody(request, 128 * 1024);
        await applyStripeEvent(
          env,
          raw,
          request.headers.get("Stripe-Signature"),
        );
        return reply({ received: true }, 200);
      } catch (error) {
        return error instanceof BillingError
          ? reply({ error: error.code }, error.status)
          : reply({ error: "API_BILLING_UNAVAILABLE" }, 503);
      }
    }
    const method = path === "/billing/plan" ? "GET" : "POST";
    if (
      request.method !== method ||
      ![
        "/consume",
        "/v2/consume",
        "/billing/plan",
        "/billing/checkout",
        "/billing/portal",
      ].includes(path)
    )
      return reply({ error: "NOT_FOUND" }, 404);
    const bearer =
      /^Bearer ([a-z0-9][a-z0-9_-]{2,47})\.[A-Za-z0-9_-]{43}$/i.exec(
        request.headers.get("Authorization") ?? "",
      );
    if (!bearer) return reply({ error: "INVALID_PROOF" }, 401);
    try {
      const client = JSON.parse(env.QUOTA_CLIENTS).find(
        ({ id }) => id === bearer[1],
      );
      if (
        !client ||
        !/^[a-f0-9]{64}$/.test(client.keyHash) ||
        !timingSafeEqual(
          Buffer.from(client.keyHash, "hex"),
          createHash("sha256").update(bearer[0].slice(7)).digest(),
        )
      )
        return reply({ error: "INVALID_PROOF" }, 401);
      if (path !== "/consume") {
        const administrator = client.id === env.QUOTA_ADMIN_ID;
        if (path === "/billing/checkout" || path === "/billing/portal") {
          if (administrator)
            return reply(
              { error: "ADMINISTRATOR_BILLING_NOT_APPLICABLE" },
              409,
            );
          if (path === "/billing/portal")
            return reply(await portal(env, client.id), 200);
          const raw = await billingBody(request, 2048);
          let data;
          try {
            data = JSON.parse(raw.toString("utf8"));
          } catch {
            throw new BillingError(400, "INVALID_API_PLAN");
          }
          return reply(await checkout(env, client.id, data?.plan), 200);
        }
        const plan = administrator
          ? "administrator"
          : await planFor(env.QUOTA_DB, client.id);
        const policy = API_PLANS[plan];
        if (path === "/billing/plan") {
          const row = administrator
            ? null
            : await env.QUOTA_DB.prepare(
                "SELECT used FROM metrillix_api_monthly_usage WHERE client_id = ? AND month = strftime('%Y-%m', 'now')",
              )
                .bind(client.id)
                .first();
          return reply(
            {
              plan,
              limit: policy.limit,
              used: administrator ? null : (row?.used ?? 0),
              remaining: administrator
                ? null
                : Math.max(0, policy.limit - (row?.used ?? 0)),
              resetAt: administrator ? null : nextUtcMonth(),
              checkoutAvailable: !administrator && billingAvailable(env),
            },
            200,
          );
        }
        const row = administrator
          ? null
          : await env.QUOTA_DB.prepare(monthlyTake)
              .bind(client.id, policy.limit)
              .first();
        return reply(quotaResult(plan, row), 200);
      }
      if (
        !Number.isSafeInteger(client.dailyLimit) ||
        client.dailyLimit < 1 ||
        client.dailyLimit > 10_000
      )
        return reply({ error: "QUOTA_UNAVAILABLE" }, 503);
      const requestDay = Math.floor(Date.now() / DAY_MS);
      const row = await env.QUOTA_DB.prepare(quotaTake)
        .bind(client.id, client.dailyLimit)
        .first();
      return reply(
        {
          limit: client.dailyLimit,
          allowed: !!row,
          remaining: row ? client.dailyLimit - row.used : 0,
          resetAt: ((row?.day ?? requestDay) + 1) * DAY_MS,
        },
        200,
      );
    } catch (error) {
      if (error instanceof BillingError)
        return reply({ error: error.code }, error.status);
      return reply(
        {
          error: path.startsWith("/billing/")
            ? "API_BILLING_UNAVAILABLE"
            : "QUOTA_UNAVAILABLE",
        },
        503,
      );
    }
  },
};

export const API_PLANS = Object.freeze({
  free: Object.freeze({ name: "Free", limit: 200, amount: 0 }),
  starter: Object.freeze({ name: "Starter", limit: 2_000, amount: 999 }),
  professional: Object.freeze({
    name: "Professional",
    limit: 10_000,
    amount: 2499,
  }),
  business: Object.freeze({ name: "Business", limit: 50_000, amount: 5999 }),
  administrator: Object.freeze({
    name: "Administrator",
    limit: null,
    amount: 0,
  }),
});

export const PAID_PLANS = ["starter", "professional", "business"];

export function nextUtcMonth(now = new Date()) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

export const monthlySchema = `
  CREATE TABLE IF NOT EXISTS metrillix_api_monthly_usage (
    client_id TEXT PRIMARY KEY NOT NULL,
    month TEXT NOT NULL,
    used INTEGER NOT NULL
  )
`;

export const monthlyTake = `
  INSERT INTO metrillix_api_monthly_usage(client_id, month, used)
  VALUES (?, strftime('%Y-%m', 'now'), 1)
  ON CONFLICT(client_id) DO UPDATE SET
    month = excluded.month,
    used = CASE WHEN metrillix_api_monthly_usage.month < excluded.month THEN 1 ELSE metrillix_api_monthly_usage.used + 1 END
  WHERE metrillix_api_monthly_usage.month < excluded.month
     OR (metrillix_api_monthly_usage.month = excluded.month AND metrillix_api_monthly_usage.used < CAST(? AS INTEGER))
  RETURNING used, unixepoch(month || '-01', '+1 month') * 1000 AS resetAt
`;

export function quotaResult(plan, row) {
  const { limit } = API_PLANS[plan];
  if (limit === null)
    return {
      plan,
      period: "month",
      allowed: true,
      limit: null,
      remaining: null,
      resetAt: null,
    };
  if (
    row &&
    (!Number.isSafeInteger(row.used) ||
      row.used < 1 ||
      row.used > limit ||
      !Number.isSafeInteger(row.resetAt))
  )
    throw Error("The usage counter returned an invalid result.");
  return {
    plan,
    period: "month",
    allowed: !!row,
    limit,
    remaining: row ? limit - row.used : 0,
    resetAt: row?.resetAt ?? nextUtcMonth(),
  };
}

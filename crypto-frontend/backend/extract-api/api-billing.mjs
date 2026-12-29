import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { API_PLANS, PAID_PLANS } from "./plans.mjs";

export const billingSchema = `
  CREATE TABLE IF NOT EXISTS metrillix_api_billing (
    client_id TEXT PRIMARY KEY NOT NULL,
    stripe_customer TEXT NOT NULL UNIQUE,
    plan TEXT NOT NULL DEFAULT 'free',
    refresh_version INTEGER NOT NULL DEFAULT 0,
    checkout_id TEXT,
    checkout_plan TEXT,
    checkout_expires INTEGER NOT NULL DEFAULT 0
  )
`;

const SERVICE = "metrillix_api";
const stripeSub = /^sub_[A-Za-z0-9]+$/;
const stripeCustomer = /^cus_[A-Za-z0-9]+$/;
const active = new Set(["active", "trialing"]);
const terminal = new Set(["canceled", "incomplete_expired"]);
const eventTypes = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

export class BillingError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function config(env) {
  const {
    API_STRIPE_KEY: secret,
    API_STRIPE_WEBHOOK_SECRET: webhook,
    API_BILLING_RETURN_URL: returnUrl,
  } = env;
  const prices = {
    starter: env.API_STRIPE_STARTER_PRICE,
    professional: env.API_STRIPE_PROFESSIONAL_PRICE,
    business: env.API_STRIPE_BUSINESS_PRICE,
  };
  if (
    env.API_BILLING_ENABLED !== "true" ||
    !/^(?:sk|rk)_(?:test|live)_/.test(secret ?? "") ||
    !/^whsec_/.test(webhook ?? "") ||
    PAID_PLANS.some(
      (plan) => !/^price_[A-Za-z0-9]+$/.test(prices[plan] ?? ""),
    ) ||
    new Set(Object.values(prices)).size !== PAID_PLANS.length
  )
    throw new BillingError(503, "API_BILLING_UNCONFIGURED");
  let url;
  try {
    url = new URL(returnUrl);
  } catch {
    throw new BillingError(503, "API_BILLING_UNCONFIGURED");
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw new BillingError(503, "API_BILLING_UNCONFIGURED");
  return {
    secret,
    webhook,
    prices,
    returnUrl: url.href,
    live: /^(?:sk|rk)_live_/.test(secret),
  };
}

export function billingAvailable(env) {
  try {
    config(env);
    return true;
  } catch {
    return false;
  }
}

function stripe(config, request) {
  return async (path, fields, operationId) => {
    const response = await request(`https://api.stripe.com/v1${path}`, {
      method: fields ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${config.secret}`,
        "Stripe-Version": "2025-02-24.acacia",
        ...(fields
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
        ...(operationId ? { "Idempotency-Key": operationId } : {}),
      },
      body: fields ? new URLSearchParams(fields) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new BillingError(503, "STRIPE_UNAVAILABLE");
    const body = await response.json();
    if (typeof body.livemode === "boolean" && body.livemode !== config.live)
      throw new BillingError(503, "STRIPE_MODE_MISMATCH");
    return body;
  };
}

function stripeUrl(value, hostname) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new BillingError(503, "STRIPE_URL_INVALID");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== hostname ||
    url.username ||
    url.password
  )
    throw new BillingError(503, "STRIPE_URL_INVALID");
  return url.href;
}

export async function planFor(db, id) {
  const row = await db
    .prepare("SELECT plan FROM metrillix_api_billing WHERE client_id = ?")
    .bind(id)
    .first();
  return PAID_PLANS.includes(row?.plan) ? row.plan : "free";
}

async function customerFor(db, id, call, live) {
  const find = () =>
    db
      .prepare(
        "SELECT stripe_customer FROM metrillix_api_billing WHERE client_id = ?",
      )
      .bind(id)
      .first();
  let row = await find();
  if (!row) {
    const customer = await call(
      "/customers",
      {
        "metadata[service]": SERVICE,
        "metadata[client_id]": id,
      },
      `metrillix-api-customer-${live}-${id}`,
    );
    if (!stripeCustomer.test(customer.id ?? ""))
      throw new BillingError(503, "STRIPE_CUSTOMER_INVALID");
    await db
      .prepare(
        "INSERT OR IGNORE INTO metrillix_api_billing(client_id, stripe_customer) VALUES (?, ?)",
      )
      .bind(id, customer.id)
      .run();
    row = await find();
  }
  if (!stripeCustomer.test(row?.stripe_customer ?? ""))
    throw new BillingError(503, "STRIPE_CUSTOMER_INVALID");
  return row.stripe_customer;
}

async function subscriptionsFor(call, customer) {
  const result = await call(
    `/subscriptions?customer=${customer}&status=all&limit=100`,
  );
  if (!Array.isArray(result.data) || result.has_more)
    throw new BillingError(503, "STRIPE_SUBSCRIPTIONS_UNAVAILABLE");
  return result.data;
}

export async function checkout(
  env,
  id,
  plan,
  request = fetch,
  now = Date.now(),
) {
  if (!PAID_PLANS.includes(plan))
    throw new BillingError(400, "INVALID_API_PLAN");
  const settings = config(env);
  const call = stripe(settings, request);
  const price = await call(`/prices/${settings.prices[plan]}`);
  if (
    price.id !== settings.prices[plan] ||
    price.active !== true ||
    price.currency !== "eur" ||
    price.unit_amount !== API_PLANS[plan].amount ||
    price.recurring?.interval !== "month" ||
    price.recurring?.interval_count !== 1 ||
    price.recurring?.usage_type !== "licensed"
  )
    throw new BillingError(503, "STRIPE_PRICE_MISMATCH");
  const db = env.QUOTA_DB;
  const customer = await customerFor(db, id, call, settings.live);
  const subscriptions = await subscriptionsFor(call, customer);
  if (subscriptions.some((subscription) => !terminal.has(subscription.status)))
    throw new BillingError(409, "MANAGE_EXISTING_SUBSCRIPTION");
  const nowSeconds = Math.floor(now / 1000);
  const reserved =
    (await db
      .prepare(
        `
      UPDATE metrillix_api_billing SET checkout_id = ?, checkout_plan = ?, checkout_expires = ?
      WHERE client_id = ? AND checkout_expires <= ?
      RETURNING checkout_id, checkout_plan, checkout_expires
    `,
      )
      .bind(randomUUID(), plan, nowSeconds + 3600, id, nowSeconds)
      .first()) ??
    (await db
      .prepare(
        "SELECT checkout_id, checkout_plan, checkout_expires FROM metrillix_api_billing WHERE client_id = ?",
      )
      .bind(id)
      .first());
  if (!reserved?.checkout_id || reserved.checkout_plan !== plan)
    throw new BillingError(409, "CHECKOUT_ALREADY_OPEN");
  // Stripe requires a new session to expire at least 30 minutes from creation.
  // Keep the reservation until it expires instead of risking parallel sessions.
  const session = await call(
    "/checkout/sessions",
    {
      mode: "subscription",
      customer,
      client_reference_id: id,
      success_url: settings.returnUrl,
      cancel_url: settings.returnUrl,
      "line_items[0][price]": price.id,
      "line_items[0][quantity]": "1",
      "metadata[service]": SERVICE,
      "metadata[client_id]": id,
      "subscription_data[metadata][service]": SERVICE,
      "subscription_data[metadata][client_id]": id,
      expires_at: String(reserved.checkout_expires),
    },
    `metrillix-api-checkout-${reserved.checkout_id}`,
  );
  return { url: stripeUrl(session.url, "checkout.stripe.com"), plan };
}

export async function portal(env, id, request = fetch) {
  const settings = config(env);
  const row = await env.QUOTA_DB.prepare(
    "SELECT stripe_customer FROM metrillix_api_billing WHERE client_id = ?",
  )
    .bind(id)
    .first();
  if (!stripeCustomer.test(row?.stripe_customer ?? ""))
    throw new BillingError(404, "NO_API_BILLING_ACCOUNT");
  const session = await stripe(settings, request)("/billing_portal/sessions", {
    customer: row.stripe_customer,
    return_url: settings.returnUrl,
  });
  return { url: stripeUrl(session.url, "billing.stripe.com") };
}

export function verifyStripeEvent(raw, signature, secret, now = Date.now()) {
  const values = (signature ?? "").split(",");
  const timestamps = values.filter((value) => /^t=\d+$/.test(value));
  const timestamp = timestamps[0]?.slice(2);
  if (
    timestamps.length !== 1 ||
    Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300
  )
    throw new BillingError(400, "INVALID_STRIPE_SIGNATURE");
  const hash = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(raw)
    .digest();
  if (
    !values.some(
      (value) =>
        /^v1=[a-f0-9]{64}$/.test(value) &&
        timingSafeEqual(Buffer.from(value.slice(3), "hex"), hash),
    )
  )
    throw new BillingError(400, "INVALID_STRIPE_SIGNATURE");
  try {
    return JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    throw new BillingError(400, "INVALID_STRIPE_EVENT");
  }
}

export async function applyStripeEvent(env, raw, signature, request = fetch) {
  const settings = config(env);
  const event = verifyStripeEvent(raw, signature, settings.webhook);
  if (event.livemode !== settings.live)
    throw new BillingError(400, "STRIPE_MODE_MISMATCH");
  if (!eventTypes.has(event.type)) return;
  const subscription = event.data?.object;
  if (
    subscription?.metadata?.service !== SERVICE ||
    !stripeSub.test(subscription.id ?? "") ||
    !stripeCustomer.test(subscription.customer ?? "")
  )
    return;
  const id = subscription.metadata.client_id;
  if (typeof id !== "string" || !id) return;
  const db = env.QUOTA_DB;
  const claimed = await db
    .prepare(
      `
    UPDATE metrillix_api_billing SET refresh_version = refresh_version + 1
    WHERE client_id = ? AND stripe_customer = ? RETURNING refresh_version
  `,
    )
    .bind(id, subscription.customer)
    .first();
  if (!claimed) return;
  // Re-read Stripe's current state so delayed events can't re-enable a canceled plan.
  const subscriptions = await subscriptionsFor(
    stripe(settings, request),
    subscription.customer,
  );
  const eligible = subscriptions.filter(
    (sub) =>
      active.has(sub.status) &&
      sub.metadata?.service === SERVICE &&
      sub.metadata?.client_id === id &&
      sub.items?.has_more === false &&
      sub.items.data?.length === 1 &&
      sub.items.data[0]?.quantity === 1,
  );
  const plan = eligible.reduce((best, sub) => {
    const next = PAID_PLANS.find(
      (candidate) => settings.prices[candidate] === sub.items.data[0].price?.id,
    );
    return next && API_PLANS[next].limit > API_PLANS[best].limit ? next : best;
  }, "free");
  await db
    .prepare(
      `UPDATE metrillix_api_billing SET plan = ?
    WHERE client_id = ? AND stripe_customer = ? AND refresh_version = ?`,
    )
    .bind(plan, id, subscription.customer, claimed.refresh_version)
    .run();
}

export async function billingBody(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) throw new BillingError(400, "REQUEST_BODY_REQUIRED");
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new BillingError(413, "BILLING_BODY_TOO_LARGE");
    }
    chunks.push(value);
  }
}

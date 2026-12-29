import { createHash } from "node:crypto";
import { API_PLANS } from "./plans.mjs";

export function quotaProof(key) {
  const id = key.slice(0, key.indexOf("."));
  const proof = createHash("sha256")
    .update("metrillix-api-quota-v1\0")
    .update(key)
    .digest("base64url");
  return `${id}.${proof}`;
}

export function openQuotaProxy(rawUrl, request = fetch) {
  const url = new URL(rawUrl);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !["/consume", "/v2/consume"].includes(url.pathname) ||
    url.search ||
    url.hash
  )
    throw Error(
      "Set METRILLIX_QUOTA_URL to the HTTPS quota Worker consume endpoint.",
    );

  async function call(path, authorization, signal, method = "POST", data) {
    const result = await request(new URL(path, url), {
      method,
      headers: {
        Authorization: `Bearer ${quotaProof(authorization.slice(7))}`,
        ...(data ? { "Content-Type": "application/json" } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(path.startsWith("/billing/") ? 25_000 : 6000),
      ]),
      redirect: "error",
    });
    return { status: result.status, body: await result.json() };
  }

  return {
    async take(_client, authorization, signal) {
      const { status, body: quota } = await call(
        "/v2/consume",
        authorization,
        signal,
      );
      if (
        status !== 200 ||
        !Object.hasOwn(API_PLANS, quota.plan) ||
        quota.period !== "month"
      )
        throw Error("The quota Worker rejected the request.");
      const { limit } = API_PLANS[quota.plan];
      if (
        limit === null &&
        quota.limit === null &&
        quota.allowed === true &&
        quota.remaining === null &&
        quota.resetAt === null
      )
        return quota;
      if (
        quota.limit !== limit ||
        limit === null ||
        typeof quota.allowed !== "boolean" ||
        !Number.isSafeInteger(quota.remaining) ||
        quota.remaining < 0 ||
        quota.remaining >= limit ||
        (!quota.allowed && quota.remaining !== 0) ||
        !Number.isSafeInteger(quota.resetAt)
      )
        throw Error("The quota Worker returned an invalid response.");
      return quota;
    },
    billing(path, authorization, signal, method, data) {
      return call(path, authorization, signal, method, data);
    },
    close() {},
  };
}

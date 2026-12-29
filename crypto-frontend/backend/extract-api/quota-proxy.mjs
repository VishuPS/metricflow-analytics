import { createHash } from "node:crypto";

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
    url.protocol !== "https:" || url.username || url.password ||
    url.pathname !== "/consume" || url.search || url.hash
  ) throw Error("Set METRILLIX_QUOTA_URL to the HTTPS quota Worker consume endpoint.");

  return {
    async take(client, authorization, signal) {
      const result = await request(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${quotaProof(authorization.slice(7))}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
        redirect: "error",
      });
      if (!result.ok) throw Error("The quota Worker rejected the request.");
      const quota = await result.json();
      if (quota.limit !== client.dailyLimit || typeof quota.allowed !== "boolean" ||
          !Number.isSafeInteger(quota.remaining) || quota.remaining < 0 ||
          quota.remaining >= client.dailyLimit || (!quota.allowed && quota.remaining !== 0) ||
          !Number.isSafeInteger(quota.resetAt))
        throw Error("The quota Worker returned an invalid response.");
      return quota;
    },
    close() {},
  };
}

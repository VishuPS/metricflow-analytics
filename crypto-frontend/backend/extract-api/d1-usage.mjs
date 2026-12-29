const DAY_MS = 86_400_000;

export const quotaSchema = `
  CREATE TABLE IF NOT EXISTS metrillix_api_usage (
    client_id TEXT PRIMARY KEY NOT NULL,
    day INTEGER NOT NULL,
    used INTEGER NOT NULL
  )
`;

export const quotaTake = `
  INSERT INTO metrillix_api_usage(client_id, day, used)
  VALUES (?, CAST(unixepoch() / 86400 AS INTEGER), 1)
  ON CONFLICT(client_id) DO UPDATE SET
    day = excluded.day,
    used = CASE WHEN metrillix_api_usage.day < excluded.day THEN 1 ELSE metrillix_api_usage.used + 1 END
  WHERE metrillix_api_usage.day < excluded.day
     OR (metrillix_api_usage.day = excluded.day AND metrillix_api_usage.used < CAST(? AS INTEGER))
  RETURNING used, day
`;

export async function openD1Usage(
  { accountId, databaseId, token },
  request = fetch,
) {
  if (
    !/^[a-f0-9]{32}$/i.test(accountId ?? "") ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId ?? "") ||
    !token?.trim()
  )
    throw Error(
      "Set a Cloudflare D1 account ID, database ID, and write token.",
    );

  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  async function query(sql, params = []) {
    const response = await request(url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw Error("D1 rejected the quota request.");
    const body = await response.json();
    const result = body.result?.[0];
    if (
      body.success !== true ||
      result?.success !== true ||
      !Array.isArray(result.results)
    )
      throw Error("D1 returned an invalid quota response.");
    return result.results;
  }

  await query(quotaSchema);
  return {
    async take({ id, dailyLimit }) {
      const requestDay = Math.floor(Date.now() / DAY_MS);
      const [row] = await query(quotaTake, [id, String(dailyLimit)]);
      if (
        row &&
        (!Number.isSafeInteger(row.used) ||
          row.used < 1 ||
          row.used > dailyLimit ||
          !Number.isSafeInteger(row.day))
      )
        throw Error("D1 returned an invalid usage count.");
      return {
        allowed: !!row,
        remaining: row ? dailyLimit - row.used : 0,
        resetAt: ((row?.day ?? requestDay) + 1) * DAY_MS,
      };
    },
    close() {},
  };
}

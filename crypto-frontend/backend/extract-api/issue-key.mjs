import { randomBytes } from "node:crypto";
import { hashApiKey, readClients } from "./access.mjs";

const [, , id, limit = "100"] = process.argv;
const key = `${id}.${randomBytes(32).toString("base64url")}`;
const client = { id, keyHash: hashApiKey(key), dailyLimit: Number(limit) };
readClients(JSON.stringify([client]));
console.log(JSON.stringify({ client, key }, null, 2));

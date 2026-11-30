import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const DATA_PATH = "/v1/data";
export const MAX_DATA_BYTES = 2 * 1024 * 1024;
const secretValid = (secret) => /^[a-f0-9]{64}$/i.test(secret || "");
function signature(secret, timestamp, nonce, body) {
  if (!secretValid(secret)) throw new Error("Falta configurar DATA_API_SECRET.");
  return createHmac("sha256", Buffer.from(secret, "hex")).update([
    "motoclub-data-v1", "POST", DATA_PATH, timestamp, nonce,
    createHash("sha256").update(body).digest("hex"),
  ].join("\n")).digest("hex");
}
export function signData(secret, body) {
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("hex");
  return { "content-type": "application/json", "x-data-timestamp": timestamp,
    "x-data-nonce": nonce, "x-data-signature": signature(secret, timestamp, nonce, body) };
}
export function authenticateData(secret, headers, body) {
  const timestamp = headers["x-data-timestamp"], nonce = headers["x-data-nonce"], received = headers["x-data-signature"];
  if (!secretValid(secret) || typeof timestamp !== "string" || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 60 || typeof nonce !== "string" ||
      !/^[a-f0-9]{32}$/.test(nonce) || typeof received !== "string" || !/^[a-f0-9]{64}$/.test(received)) return null;
  return timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(signature(secret, timestamp, nonce, body), "hex")) ? nonce : null;
}
export function dataOrigin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))))
    throw new Error("DATA_API_URL requiere HTTPS o HTTP en loopback.");
  return url.origin;
}

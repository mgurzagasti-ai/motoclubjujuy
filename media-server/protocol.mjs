import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
export const FILE_PATTERN = new RegExp(`^(${UUID_PATTERN})\\.(jpg|png|webp)$`);
export const KEY_PATTERN = new RegExp(`^local/(${UUID_PATTERN})$`);
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function imageFormat(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return { type: "image/jpeg", extension: "jpg" };
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    return { type: "image/png", extension: "png" };
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    return { type: "image/webp", extension: "webp" };
  return null;
}

export function mediaBaseUrl(value, label) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/")
    throw new Error(`${label}: usar un origen HTTPS, o HTTP solamente en localhost.`);
  return url.origin;
}

export function assertSecret(secret) {
  if (!/^[a-f0-9]{64}$/i.test(secret || ""))
    throw new Error("MEDIA_SERVER_SECRET debe contener 64 caracteres hexadecimales aleatorios.");
}

function signature(secret, method, pathname, timestamp, nonce, digest, context, type) {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update([method, pathname, timestamp, nonce, digest, context, type].join("\n")).digest("hex");
}

export function signUpload(secret, bytes, type, metadata, options = {}) {
  assertSecret(secret);
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const nonce = options.nonce ?? randomBytes(16).toString("hex");
  const digest = sha256(bytes);
  const context = Buffer.from(JSON.stringify(metadata)).toString("base64url");
  return {
    "content-type": type,
    "x-media-timestamp": timestamp,
    "x-media-nonce": nonce,
    "x-media-hash": digest,
    "x-media-context": context,
    "x-media-signature": signature(secret, "POST", "/v1/uploads", timestamp, nonce, digest, context, type),
  };
}

export function authenticateUpload(secret, headers, now = Date.now()) {
  const timestamp = headers["x-media-timestamp"];
  const nonce = headers["x-media-nonce"];
  const digest = headers["x-media-hash"];
  const context = headers["x-media-context"];
  const received = headers["x-media-signature"];
  const type = headers["content-type"];
  if (![timestamp, nonce, digest, context, received, type].every((value) => typeof value === "string") ||
      !/^\d{10}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 60 ||
      !/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(digest) ||
      !/^[a-f0-9]{64}$/.test(received) || context.length > 4096 ||
      !/^[A-Za-z0-9_-]+$/.test(context)) return null;
  const expected = signature(secret, "POST", "/v1/uploads", timestamp, nonce, digest, context, type);
  if (!timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"))) return null;
  try {
    const metadata = JSON.parse(Buffer.from(context, "base64url").toString("utf8"));
    if (!metadata || !["admin", "garage", "migration"].includes(metadata.scope) ||
        (metadata.scope === "garage" && !/^[a-f0-9-]{36}$/i.test(metadata.ownerId || "")) ||
        (metadata.title !== undefined && (typeof metadata.title !== "string" || metadata.title.length > 120)) ||
        (metadata.description !== undefined && (typeof metadata.description !== "string" || metadata.description.length > 500))) return null;
    return { nonce, digest, metadata, type };
  } catch { return null; }
}

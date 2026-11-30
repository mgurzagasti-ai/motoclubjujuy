import { createHmac, timingSafeEqual } from "node:crypto";
import { open } from "node:fs/promises";
import { assertSecret, UUID_PATTERN } from "./protocol.mjs";

export const UUID = new RegExp(`^${UUID_PATTERN}$`);
export const VIDEO_TYPES = { "video/mp4": "mp4", "video/webm": "webm" };
export const POSTER_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export function videoLimits(env = process.env) {
  const integer = (name, fallback, minimum = 1) => {
    const value = Number(env[name] || fallback);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} inválido.`);
    return value;
  };
  return {
    maxVideoBytes: integer("MEDIA_MAX_VIDEO_BYTES", 512 * 1024 ** 2),
    maxPhotoBytes: integer("MEDIA_MAX_PHOTO_BYTES", 4 * 1024 ** 2),
    minFreeBytes: integer("MEDIA_MIN_FREE_BYTES", 1024 ** 3),
    concurrency: integer("MEDIA_MAX_CONCURRENT_UPLOADS", 4),
    uploadTimeoutMs: integer("MEDIA_UPLOAD_TIMEOUT_MS", 30 * 60 * 1000),
  };
}

export function signCapability(secret, claims, now = Date.now()) {
  assertSecret(secret);
  const payload = Buffer.from(JSON.stringify({ ...claims, expires: claims.expires ?? Math.floor(now / 1000) + 1800 })).toString("base64url");
  const mac = createHmac("sha256", Buffer.from(secret, "hex")).update(`video-v1.${payload}`).digest("base64url");
  return `${payload}.${mac}`;
}

export function verifyCapability(secret, token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null;
  const expected = createHmac("sha256", Buffer.from(secret, "hex")).update(`video-v1.${parts[0]}`).digest();
  const received = Buffer.from(parts[1], "base64url");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const seconds = Math.floor(now / 1000);
    if (!Number.isSafeInteger(claims.expires) || claims.expires < seconds || claims.expires > seconds + 3600) return null;
    return claims;
  } catch { return null; }
}

// Container validation uses bounded reads, including MP4 boxes at the end of large files.
// This is not transcoding: playback still requires browser-supported codecs.
export async function validateVideoContainer(path, type, size) {
  const handle = await open(path, "r");
  try {
    if (type === "video/mp4") {
      let offset = 0, boxes = 0, ftyp = false, moov = false, mdat = false;
      while (offset + 8 <= size && boxes++ < 10000) {
        const header = Buffer.alloc(32);
        const { bytesRead } = await handle.read(header, 0, Math.min(32, size - offset), offset);
        if (bytesRead < 8) return false;
        let length = header.readUInt32BE(0), headerSize = 8;
        const name = header.toString("ascii", 4, 8);
        if (length === 1) {
          if (bytesRead < 16) return false;
          const large = header.readBigUInt64BE(8);
          if (large > BigInt(Number.MAX_SAFE_INTEGER)) return false;
          length = Number(large); headerSize = 16;
        } else if (length === 0) length = size - offset;
        if (length < headerSize || offset + length > size) return false;
        if (name === "ftyp") {
          if (offset !== 0 || length < 16) return false;
          ftyp = /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)/.test(header.toString("ascii", headerSize, headerSize + 4));
        }
        if (name === "moov") moov = length > headerSize;
        if (name === "mdat") mdat = length > headerSize;
        offset += length;
      }
      return offset === size && ftyp && moov && mdat;
    }
    if (type === "video/webm") {
      const head = Buffer.alloc(Math.min(65536, size));
      await handle.read(head, 0, head.length, 0);
      if (head.length < 32 || head.readUInt32BE(0) !== 0x1a45dfa3) return false;
      const docType = head.indexOf(Buffer.from([0x42, 0x82]));
      return docType >= 0 && head[docType + 2] === 0x84 && head.toString("ascii", docType + 3, docType + 7) === "webm" &&
        head.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) > 0 &&
        head.indexOf(Buffer.from([0x16, 0x54, 0xae, 0x6b])) > 0;
    }
    return false;
  } finally { await handle.close(); }
}

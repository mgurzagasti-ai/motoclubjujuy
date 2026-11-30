import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Explicit local setup only. Never edits .env.local or a hosted environment.
async function extend(file, values) {
  const path = resolve(file);
  const current = await readFile(path, "utf8");
  const additions = Object.entries(values).filter(([key]) => !new RegExp(`^\\s*${key}\\s*=`, "m").test(current));
  if (additions.length) await writeFile(path, `${current.trimEnd()}\n${additions.map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
}
const limits = {
  MEDIA_MAX_VIDEO_BYTES: "536870912", MEDIA_MAX_PHOTO_BYTES: "4194304",
  MEDIA_MIN_FREE_BYTES: "1073741824", MEDIA_MAX_CONCURRENT_UPLOADS: "4",
  MEDIA_UPLOAD_TIMEOUT_MS: "1800000",
  MEDIA_ALLOWED_ORIGINS: "http://localhost:3005,http://127.0.0.1:3005",
};
await extend(".env.media.local", limits);
await extend(".env.development.local", { ...limits, MEDIA_UPLOADS_ENABLED: "true", MEDIA_VIDEOS_ENABLED: "true", ADMIN_USERNAME: "admin-local", ADMIN_PASSWORD: randomBytes(24).toString("hex") });
console.log("Configuración exclusivamente local completada. Las credenciales ADMIN permanecen en .env.development.local; no se imprimen.");

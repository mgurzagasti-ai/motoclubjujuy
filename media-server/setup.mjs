import { randomBytes } from "node:crypto";
import { access, appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Local development only. Never edits .env.local, Supabase variables, registry or PATH.
const root = "C:\\MotoClubMedia";
const serverFile = resolve(".env.media.local"), nextFile = resolve(".env.development.local");
async function exists(file) { try { await access(file); return true; } catch { return false; } }
const serverExists = await exists(serverFile), nextExists = await exists(nextFile);
if (serverExists) {
  console.log("Ya existe .env.media.local; no se reemplazaron claves ni configuraciones.");
} else {
  const currentNext = nextExists ? await readFile(nextFile, "utf8") : "";
  if (/^\s*MEDIA_(SERVER_URL|PUBLIC_URL|SERVER_SECRET)\s*=/m.test(currentNext))
    throw new Error("Ya hay configuración MEDIA en .env.development.local; revisarla manualmente antes de continuar.");
  for (const directory of [root, `${root}\\files`, `${root}\\metadata`, `${root}\\migration`])
    await mkdir(directory, { recursive: true });
  const secret = randomBytes(32).toString("hex");
  await writeFile(serverFile, `MEDIA_ROOT=C:\\MotoClubMedia\nMEDIA_HOST=127.0.0.1\nMEDIA_PORT=4310\nMEDIA_SERVER_URL=http://127.0.0.1:4310\nMEDIA_PUBLIC_URL=http://localhost:4310\nMEDIA_SERVER_SECRET=${secret}\nMEDIA_QUOTA_BYTES=53687091200\n`, { flag: "wx", mode: 0o600 });
  const values = `\n# Solo desarrollo local: servidor de imágenes propio\nMEDIA_SERVER_URL=http://127.0.0.1:4310\nMEDIA_PUBLIC_URL=http://localhost:4310\nMEDIA_SERVER_SECRET=${secret}\n`;
  if (nextExists) await appendFile(nextFile, values);
  else await writeFile(nextFile, values, { flag: "wx", mode: 0o600 });
  console.log("Preparados C:\\MotoClubMedia y archivos locales ignorados por Git. No se muestran las claves.");
}

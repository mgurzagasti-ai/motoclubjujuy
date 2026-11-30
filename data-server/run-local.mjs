import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
// Same development environment precedence as Next. Values never appear in argv or output.
const require = createRequire(import.meta.url);
require("@next/env").loadEnvConfig(root, true, { info() {}, error() {} });
function protectedConfig(api) {
  const script = `$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString ([IO.File]::ReadAllText('C:\\MotoClubData\\Private\\data-api-secret.dpapi')); $p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try {$v=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)} finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p); $s.Dispose()}; $r=@{secret=$v}; ${api ? "$c=Import-Clixml -LiteralPath 'C:\\MotoClubData\\Private\\mcj_runtime.credential.xml'; $r.password=$c.GetNetworkCredential().Password;" : ""} $r | ConvertTo-Json -Compress`;
  const child = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, encoding: "utf8", maxBuffer: 65536 });
  if (child.status !== 0) throw new Error("No se pudieron abrir las credenciales DPAPI de esta cuenta Windows.");
  try { return JSON.parse(child.stdout.replace(/^\uFEFF/, "")); } catch { throw new Error("Configuración protegida inválida."); }
}
const component = process.argv[2], backend = process.argv[3] || "postgres";
if (!["api", "web"].includes(component) || !["postgres", "supabase"].includes(backend)) throw new Error("Usar run-local.mjs api|web postgres|supabase.");
try {
  if (component === "api" || backend === "postgres") {
    const credentials = protectedConfig(component === "api");
    if (!/^[a-f0-9]{64}$/i.test(credentials.secret || "")) throw new Error();
    process.env.DATA_API_SECRET = credentials.secret;
    if (component === "api") process.env.MCJ_PG_RUNTIME_PASSWORD = credentials.password;
    credentials.secret = ""; credentials.password = "";
  }
  process.env.DATA_BACKEND = backend;
  process.env.DATA_API_URL = "http://127.0.0.1:4310";
  if (component === "api") {
    // Load media-only configuration without replacing the development Auth settings.
    const { loadEnvFile } = await import("node:process");
    loadEnvFile(resolve(root, ".env.media.local"));
    process.env.DATA_API_ENABLED = "true";
    const { createMediaServer } = await import("../media-server/server.mjs");
    const server = await createMediaServer();
    server.on("error", () => { console.error("No se pudo iniciar la API local. Comprobar el puerto 4310."); process.exitCode = 1; });
    server.listen(4310, "127.0.0.1", () => console.log("API Windows: 127.0.0.1:4310; PostgreSQL privado habilitado."));
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { server.close(); server.closeIdleConnections(); });
  } else {
    const child = spawn(process.execPath, [resolve(root, "scripts/run-next.cjs"), "dev", "-p", "3005", "-H", "127.0.0.1"], { windowsHide: true, stdio: "inherit", env: process.env });
    child.on("exit", (code) => { process.exitCode = code ?? 1; });
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  }
} catch {
  console.error("No se pudo iniciar el componente local. Revisar configuración protegida, entorno y permisos.");
  process.exitCode = 1;
}

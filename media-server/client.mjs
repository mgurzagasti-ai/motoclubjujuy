import { assertSecret, FILE_PATTERN, KEY_PATTERN, MAX_IMAGE_BYTES, mediaBaseUrl, sha256, signUpload } from "./protocol.mjs";

export function getMediaConfig(env = process.env) {
  if (!env.MEDIA_SERVER_URL || !env.MEDIA_PUBLIC_URL || !env.MEDIA_SERVER_SECRET) return null;
  assertSecret(env.MEDIA_SERVER_SECRET);
  return {
    serverUrl: mediaBaseUrl(env.MEDIA_SERVER_URL, "MEDIA_SERVER_URL"),
    publicUrl: mediaBaseUrl(env.MEDIA_PUBLIC_URL, "MEDIA_PUBLIC_URL"),
    secret: env.MEDIA_SERVER_SECRET,
  };
}

export function isLocalMediaUrlForKey(value, key, publicUrl = process.env.MEDIA_PUBLIC_URL) {
  const id = KEY_PATTERN.exec(key)?.[1];
  if (!id || !publicUrl) return false;
  try {
    const base = mediaBaseUrl(publicUrl, "MEDIA_PUBLIC_URL");
    const url = new URL(value);
    const file = FILE_PATTERN.exec(url.pathname.replace(/^\/media\//, ""));
    return url.origin === base && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname.startsWith("/media/") && file?.[1] === id;
  } catch { return false; }
}

export async function uploadMedia(bytes, type, metadata, config = getMediaConfig()) {
  if (!config) throw new Error("Configurar MEDIA_SERVER_URL, MEDIA_PUBLIC_URL y MEDIA_SERVER_SECRET para las nuevas cargas.");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("La imagen debe tener hasta 4 MB.");
  const response = await fetch(`${config.serverUrl}/v1/uploads`, {
    method: "POST", headers: signUpload(config.secret, bytes, type, metadata), body: bytes,
    redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`El servidor de imágenes rechazó la carga (${response.status}).`);
  const result = await response.json();
  if (result.provider !== "local" || !isLocalMediaUrlForKey(result.url, result.storageKey, config.publicUrl) ||
      result.sha256 !== sha256(bytes) || result.size !== bytes.length)
    throw new Error("El servidor de imágenes devolvió una respuesta inválida.");
  return result;
}

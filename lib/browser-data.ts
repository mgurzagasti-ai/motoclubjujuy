"use client";
import { createQueryClient } from "../data-server/query-client.mjs";

export const browserData = createQueryClient(async (plan) => {
  try {
    const response = await fetch("/api/public-data", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(plan), cache: "no-store" });
    const result = await response.json();
    if (!response.ok && !result?.error) throw new Error();
    return result;
  } catch { return { data: null, count: null, error: { message: "No se pudo conectar con el servidor de datos." } }; }
});
// Configuration is resolved on the server, never through NEXT_PUBLIC_DATA_BACKEND.
export function hasDataConfig() { return true; }

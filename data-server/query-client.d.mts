import type { SupabaseClient } from "@supabase/supabase-js";
export type DataClient = Pick<SupabaseClient, "from" | "rpc">;
export function createQueryClient(transport: (plan: Record<string, unknown>) => Promise<unknown>): DataClient;

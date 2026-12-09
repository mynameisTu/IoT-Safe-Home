import type { AppConfig } from "./config.js";
import { MemoryDataRepository } from "./memory-repository.js";
import type { DataRepository } from "./repository.js";
import { SupabaseDataRepository } from "./supabase-repository.js";

export function createRepository(config: AppConfig): DataRepository {
  if (config.DATA_STORE === "memory") return new MemoryDataRepository();
  if (!config.SUPABASE_URL || !config.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when DATA_STORE=supabase");
  }
  return new SupabaseDataRepository({
    url: config.SUPABASE_URL,
    serviceRoleKey: config.SUPABASE_SERVICE_ROLE_KEY,
    timeoutMs: config.DATABASE_TIMEOUT_MS
  });
}

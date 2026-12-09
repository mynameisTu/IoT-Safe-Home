import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "./config.js";
import { createRepository } from "./repository-factory.js";
import { MemoryDataRepository } from "./memory-repository.js";
import { SupabaseDataRepository } from "./supabase-repository.js";

test("memory mode remains the default and needs no Supabase credentials", () => {
  const config = loadConfig({ NODE_ENV: "test" });
  assert.equal(config.DATA_STORE, "memory");
  assert.ok(createRepository(config) instanceof MemoryDataRepository);
});

test("memory mode accepts empty optional Supabase settings from the environment template", () => {
  const config = loadConfig({
    DATA_STORE: "memory",
    SUPABASE_URL: "",
    SUPABASE_SERVICE_ROLE_KEY: ""
  });
  assert.equal(config.DATA_STORE, "memory");
});

test("MQTT credentials are paired and are not accepted inside broker URLs", () => {
  assert.throws(() => loadConfig({
    MQTT_URL: "mqtt://broker.local",
    MQTT_USERNAME: "backend_ingest"
  }));
  assert.throws(() => loadConfig({
    MQTT_URL: "mqtt://backend_ingest:password@broker.local"
  }));
  const config = loadConfig({
    MQTT_URL: "mqtts://broker.local",
    MQTT_USERNAME: "backend_ingest",
    MQTT_PASSWORD_FILE: "/run/secrets/mqtt-password",
    MQTT_CA_FILE: "/run/secrets/mqtt-ca.crt"
  });
  assert.equal(config.MQTT_URL, "mqtts://broker.local");
});

test("Supabase mode requires a URL and backend service role key", () => {
  assert.throws(() => loadConfig({ DATA_STORE: "supabase" }));
  const config = loadConfig({
    DATA_STORE: "supabase",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "server-only-secret"
  });
  assert.ok(createRepository(config) instanceof SupabaseDataRepository);
});

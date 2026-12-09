import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { loadConfig } from "./config.js";
import { MemoryDataRepository } from "./memory-repository.js";
import { PersistenceWriter } from "./persistence-writer.js";
import type { Alert, DeviceRecord } from "./store.js";
import { DeviceStore } from "./store.js";
import type { SensorData } from "./protocol.js";
import { SupabaseDataRepository } from "./supabase-repository.js";
import { RepositoryError } from "./repository.js";

const sample: SensorData = {
  schemaVersion: 1,
  deviceId: "safe-home-01",
  timestamp: "2026-12-08T14:00:00.000Z",
  source: "simulated",
  temperatureC: 25,
  humidityPercent: 50,
  mq2Raw: 400,
  mq2Percent: 39.1
};

const device: DeviceRecord = {
  deviceId: sample.deviceId,
  source: sample.source,
  connection: "online",
  lastSeenAt: sample.timestamp,
  latest: sample,
  severity: "normal"
};

class FakePostgrest {
  readonly tables = new Map<string, Map<string, Record<string, unknown>>>();
  fetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const table = url.pathname.split("/").at(-1) ?? "";
    const rows = this.tables.get(table) ?? new Map<string, Record<string, unknown>>();
    this.tables.set(table, rows);
    const method = init.method ?? "GET";

    if (method === "POST") {
      const requestRows = JSON.parse(String(init.body)) as Record<string, unknown> | Record<string, unknown>[];
      const payload = Array.isArray(requestRows) ? requestRows : [requestRows];
      const conflictColumn = url.searchParams.get("on_conflict") ?? "id";
      const ignoreDuplicates = new Headers(init.headers).get("prefer")?.includes("resolution=ignore-duplicates") ?? false;
      for (const row of payload) {
        const key = conflictColumn === "device_id,recorded_at"
          ? `${row.device_id}:${row.recorded_at}`
          : String(row[conflictColumn] ?? row.id ?? row.device_id);
        const previous = rows.get(key);
        if (previous && ignoreDuplicates) continue;
        rows.set(key, { ...previous, ...row });
      }
      return new Response(null, { status: 201 });
    }

    let result = [...rows.values()];
    if (table === "device_latest") {
      const devices = [...(this.tables.get("devices")?.values() ?? [])];
      const readings = [...(this.tables.get("sensor_readings")?.values() ?? [])];
      result = devices.map(row => {
        const latest = readings
          .filter(reading => reading.device_id === row.device_id)
          .sort((left, right) => String(right.recorded_at).localeCompare(String(left.recorded_at)))[0];
        return {
          ...row,
          recorded_at: latest?.recorded_at ?? null,
          temperature_c: latest?.temperature_c ?? null,
          humidity_percent: latest?.humidity_percent ?? null,
          mq2_raw: latest?.mq2_raw ?? null,
          mq2_percent: latest?.mq2_percent ?? null
        };
      });
    }
    for (const [key, value] of url.searchParams) {
      if (key === "select" || key === "order" || key === "limit" || key === "on_conflict") continue;
      if (value.startsWith("eq.")) {
        const expected = decodeURIComponent(value.slice(3));
        result = result.filter(row => String(row[key]) === expected);
      } else if (value.startsWith("in.(")) {
        const values = value.slice(4, -1).split(",").map(item => item.replace(/^"|"$/g, ""));
        result = result.filter(row => values.includes(String(row[key])));
      }
    }
    const order = url.searchParams.get("order");
    if (order) {
      const [column, direction] = order.split(".");
      if (column) {
        result.sort((left, right) => String(left[column]).localeCompare(String(right[column])));
        if (direction === "desc") result.reverse();
      }
    }
    const limit = Number(url.searchParams.get("limit"));
    if (limit > 0) result = result.slice(0, limit);
    if (new Headers(init.headers).get("accept")?.includes("vnd.pgrst.object+json")) {
      if (result.length === 0) {
        return Response.json({ code: "PGRST116", details: "The result contains 0 rows", hint: null, message: "No rows" }, { status: 406 });
      }
      return Response.json(result[0]);
    }
    return Response.json(result);
  };
}

function createSupabaseRepository(database: FakePostgrest): SupabaseDataRepository {
  return new SupabaseDataRepository({
    url: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test-key",
    timeoutMs: 1000,
    fetcher: database.fetch
  });
}

class SupabaseModeMemoryRepository extends MemoryDataRepository {
  override readonly mode: "supabase" = "supabase";
}

test("Supabase adapter sends sb_secret credentials and redacts them from errors", async () => {
  const secret = "sb_secret_test-key";
  let credentialsSent = false;
  const repository = new SupabaseDataRepository({
    url: "https://example.supabase.co",
    serviceRoleKey: secret,
    timeoutMs: 1000,
    fetcher: async (_input, init) => {
      const headers = new Headers(init?.headers);
      credentialsSent =
        headers.get("apikey") === secret &&
        headers.get("authorization") === `Bearer ${secret}`;
      return Response.json({ message: `Rejected credential ${secret}` }, { status: 401 });
    }
  });

  await assert.rejects(repository.checkConnection(), (error: unknown) => {
    assert.ok(error instanceof RepositoryError);
    assert.equal(credentialsSent, true);
    assert.doesNotMatch(error.message, new RegExp(secret));
    return true;
  });
});

test("in-memory repository persists devices, unique readings, alerts and device events", async () => {
  const repository = new MemoryDataRepository();
  await repository.saveDevice(device);
  await repository.saveDeviceEvent({
    id: "event-online",
    deviceId: device.deviceId,
    connection: "online",
    source: device.source,
    occurredAt: device.lastSeenAt
  });
  await repository.saveReading({ data: sample, severity: "normal", receivedAt: sample.timestamp });
  await repository.saveReading({ data: sample, severity: "normal", receivedAt: sample.timestamp });
  const alert: Alert = {
    id: "stable-alert-id",
    deviceId: device.deviceId,
    type: "mq2",
    severity: "warning",
    message: "MQ-2 crossed warning threshold",
    timestamp: sample.timestamp,
    source: "simulated"
  };
  await repository.saveAlert(alert);
  await repository.saveAlert(alert);

  assert.equal((await repository.listDevices()).length, 1);
  assert.equal((await repository.getDevice(device.deviceId))?.latest?.mq2Raw, 400);
  assert.equal((await repository.listReadings(device.deviceId, 20)).length, 1);
  assert.equal((await repository.listAlerts(20)).length, 1);
  assert.equal(repository.getDeviceEventCount(), 1);
});

test("Supabase adapter persists idempotently and data survives adapter restart", async () => {
  const database = new FakePostgrest();
  const firstProcessRepository = createSupabaseRepository(database);
  await firstProcessRepository.saveDevice(device);
  await firstProcessRepository.saveReading({ data: sample, severity: "normal", receivedAt: sample.timestamp });
  await firstProcessRepository.saveReading({ data: sample, severity: "normal", receivedAt: sample.timestamp });
  const alert: Alert = {
    id: "stable-alert-id",
    deviceId: device.deviceId,
    type: "temperature",
    severity: "danger",
    message: "Temperature crossed danger threshold",
    timestamp: sample.timestamp,
    source: "simulated"
  };
  await firstProcessRepository.saveAlert(alert);
  await firstProcessRepository.saveAlert(alert);
  await firstProcessRepository.saveDeviceEvent({
    id: "stable-event-id",
    deviceId: device.deviceId,
    connection: "online",
    source: "simulated",
    occurredAt: sample.timestamp
  });

  test("Supabase adapter applies a database request timeout", async () => {
    const repository = new SupabaseDataRepository({
      url: "https://example.supabase.co",
      serviceRoleKey: "sb_secret_test-key",
      timeoutMs: 500,
      fetcher: async (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      })
    });
    await assert.rejects(repository.checkConnection(), (error: unknown) => {
      assert.ok(error instanceof RepositoryError);
      return true;
    });
  });

  const afterRestart = createSupabaseRepository(database);
  const restored = await afterRestart.getDevice(device.deviceId);
  assert.equal(restored?.latest?.mq2Raw, sample.mq2Raw);
  assert.equal((await afterRestart.listDevices())[0]?.latest?.mq2Raw, sample.mq2Raw);
  assert.equal((await afterRestart.listReadings(device.deviceId, 20)).length, 1);
  assert.equal((await afterRestart.listAlerts(20)).length, 1);
  assert.equal(database.tables.get("device_events")?.size, 1);
});

test("persistence writer stores state transitions, readings and deterministic alerts", async () => {
  const store = new DeviceStore(loadConfig({ NODE_ENV: "test" }));
  const repository = new MemoryDataRepository();
  const writer = new PersistenceWriter(store, repository);
  writer.start();
  store.processSensorData({ ...sample, mq2Raw: 720 });
  await writer.flush(2000);

  assert.equal((await repository.listReadings(sample.deviceId, 10)).length, 1);
  assert.equal((await repository.listAlerts(10)).length, 1);
  const firstAlert = (await repository.listAlerts(10))[0];
  assert.ok(firstAlert);
  store.processSensorData({ ...sample, mq2Raw: 720 });
  await writer.flush(2000);
  assert.equal((await repository.listAlerts(10)).length, 1);
  assert.equal((await repository.listReadings(sample.deviceId, 10)).length, 1);
});

test("durable outbox replays pending operations after writer restart", async context => {
  const directory = mkdtempSync(join(tmpdir(), "iot-safe-home-outbox-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const outboxPath = join(directory, "outbox.jsonl");
  const repository = new SupabaseModeMemoryRepository();
  const writer = new PersistenceWriter(new DeviceStore(loadConfig({ NODE_ENV: "test" })), repository, outboxPath);
  const entry = {
    id: "c1ff7000-19ea-43ea-a3de-20fce9f16a9a",
    operation: { kind: "device", device }
  };
  writeFileSync(outboxPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });

  const restartedWriter = new PersistenceWriter(new DeviceStore(loadConfig({ NODE_ENV: "test" })), repository, outboxPath);
  assert.equal(restartedWriter.getStatus().pending, 1);
  restartedWriter.start();
  await restartedWriter.flush(2_000);
  assert.equal((await repository.getDevice(device.deviceId))?.deviceId, device.deviceId);
  assert.equal(existsSync(outboxPath), false);
});

test("migration is repeatable and contains required constraints, indexes and RLS", async () => {
  const migration = await readFile(resolve(process.cwd(), "../database/migrations/202612080001_initial_schema.sql"), "utf8");
  assert.match(migration, /create table if not exists public\.devices/i);
  assert.match(migration, /create table if not exists public\.sensor_readings/i);
  assert.match(migration, /create table if not exists public\.alerts/i);
  assert.match(migration, /create table if not exists public\.device_events/i);
  assert.match(migration, /references public\.devices\(device_id\)/i);
  assert.match(migration, /unique \(device_id, recorded_at\)/i);
  assert.match(migration, /create index if not exists/i);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /grant select, insert, update on public\.devices to service_role/i);
  assert.match(migration, /grant select on public\.device_latest to service_role/i);
  assert.match(migration, /grant usage, select on sequence public\.sensor_readings_id_seq to service_role/i);
});

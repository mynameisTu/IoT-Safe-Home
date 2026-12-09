import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import type { MqttConnectionState } from "./mqtt-service.js";
import { MemoryDataRepository } from "./memory-repository.js";
import { PersistenceWriter } from "./persistence-writer.js";
import { RepositoryError, type DataRepository } from "./repository.js";
import { DeviceStore } from "./store.js";

function mockMqtt(state: MqttConnectionState) {
  return { getConnectionState: () => state };
}

test("serves health, device, sample and alert API responses with validation", async (context) => {
  const config = loadConfig({ NODE_ENV: "test" });
  const store = new DeviceStore(config);
  const repository = new MemoryDataRepository();
  const persistence = new PersistenceWriter(store, repository);
  persistence.start();
  const app = createApp(config, store, mockMqtt("connected"), repository, persistence);
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json() as { mqtt: string }).mqtt, "connected");

  const missing = await fetch(`${baseUrl}/api/devices/missing`);
  assert.equal(missing.status, 404);

  const badLimit = await fetch(`${baseUrl}/api/alerts?limit=999`);
  assert.equal(badLimit.status, 400);

  const malformedJson = await fetch(`${baseUrl}/api/alerts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{"
  });

  test("returns a service-unavailable response for repository failures", async context => {
    const config = loadConfig({ NODE_ENV: "test" });
    const store = new DeviceStore(config);
    const repository = new MemoryDataRepository();
    const persistence = new PersistenceWriter(store, repository);
    persistence.start();
    const failingRepository = new Proxy(repository as DataRepository, {
      get(target, property, receiver) {
        if (property === "listDevices") {
          return async () => { throw new RepositoryError("database unavailable"); };
        }
        return Reflect.get(target, property, receiver);
      }
    });
    const app = createApp(config, store, mockMqtt("connected"), failingRepository, persistence);
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    context.after(() => new Promise<void>(resolve => server.close(() => resolve())));

    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/devices`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "database_unavailable" });
  });
  assert.equal(malformedJson.status, 400);

  const notFound = await fetch(`${baseUrl}/unknown`);
  assert.equal(notFound.status, 404);
});

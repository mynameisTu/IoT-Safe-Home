import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "./config.js";
import type { SensorData } from "./protocol.js";
import { DeviceStore } from "./store.js";

const base: SensorData = {
  schemaVersion: 1,
  deviceId: "safe-home-01",
  timestamp: "2026-12-08T14:00:00.000Z",
  source: "simulated",
  temperatureC: 25,
  humidityPercent: 50,
  mq2Raw: 400,
  mq2Percent: 39
};

test("retains latest readings and returns newest bounded history first", () => {
  const store = new DeviceStore(loadConfig({ NODE_ENV: "test" }));
  store.processSensorData(base, new Date("2026-12-08T14:00:00.000Z"));
  store.processSensorData({ ...base, mq2Raw: 410 }, new Date("2026-12-08T14:00:01.000Z"));

  assert.equal(store.getDevice(base.deviceId)?.latest?.mq2Raw, 410);
  assert.deepEqual(store.getSamples(base.deviceId, 1).map((sample) => sample.mq2Raw), [410]);
  assert.equal(store.getDevice(base.deviceId)?.connection, "online");
});

test("emits alerts on severity transitions and avoids duplicate alerts while sustained", () => {
  const store = new DeviceStore(loadConfig({ NODE_ENV: "test" }));
  store.processSensorData(base);
  store.processSensorData({ ...base, mq2Raw: 720 });
  store.processSensorData({ ...base, mq2Raw: 750 });
  store.processSensorData({ ...base, mq2Raw: 900 });
  store.processSensorData({ ...base, mq2Raw: 920 });

  assert.deepEqual(store.getAlerts().filter((alert) => alert.type === "mq2").map((alert) => alert.severity), ["danger", "warning"]);
  assert.equal(store.getDevice(base.deviceId)?.severity, "danger");
});

test("marks stale devices offline once and comes back online on the next reading", () => {
  const store = new DeviceStore(loadConfig({
    NODE_ENV: "test",
    DEVICE_OFFLINE_MS: "5000"
  }));
  store.processSensorData(base, new Date("2026-12-08T14:00:00.000Z"));
  store.markStaleDevicesOffline(Date.parse("2026-12-08T14:00:06.000Z"));
  store.markStaleDevicesOffline(Date.parse("2026-12-08T14:00:07.000Z"));
  assert.equal(store.getDevice(base.deviceId)?.connection, "offline");
  assert.equal(store.getAlerts().filter((alert) => alert.type === "device").length, 1);

  store.processSensorData(base, new Date("2026-12-08T14:00:08.000Z"));
  assert.equal(store.getDevice(base.deviceId)?.connection, "online");
});

test("keeps device state bounded and evicts only an offline device", () => {
  const store = new DeviceStore(loadConfig({ NODE_ENV: "test" }));
  for (let index = 0; index < 100; index += 1) {
    store.processSensorData({ ...base, deviceId: `device-${index}` });
  }
  assert.equal(store.processSensorData({ ...base, deviceId: "overflow" }), null);

  store.setConnection("device-0", "offline", "simulated");
  assert.ok(store.processSensorData({ ...base, deviceId: "overflow" }));
  assert.equal(store.getDevice("device-0"), undefined);
  assert.equal(store.snapshot().devices.length, 100);
});

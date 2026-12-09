import assert from "node:assert/strict";
import test from "node:test";
import { deviceIdFromTopic, deviceStatusSchema, mqttTopics, sensorDataSchema } from "./protocol.js";

const validPayload = {
  schemaVersion: 1,
  deviceId: "safe-home-01",
  timestamp: "2026-12-08T14:00:00.000Z",
  source: "simulated",
  temperatureC: 25.5,
  humidityPercent: 48,
  mq2Raw: 400,
  mq2Percent: 39.1
};

test("accepts the shared versioned sensor payload", () => {
  assert.equal(sensorDataSchema.safeParse(validPayload).success, true);
});

test("rejects malformed, out-of-range and unknown sensor fields", () => {
  assert.equal(sensorDataSchema.safeParse({ ...validPayload, mq2Raw: 1024 }).success, false);
  assert.equal(sensorDataSchema.safeParse({ ...validPayload, deviceId: "../other" }).success, false);
  assert.equal(sensorDataSchema.safeParse({ ...validPayload, undocumented: true }).success, false);
});

test("uses a consistent versioned topic contract and checks topic device identity", () => {
  assert.equal(mqttTopics.sensorData("safe-home-01"), "iot-safe-home/sensors/safe-home-01/data");
  assert.equal(deviceIdFromTopic("iot-safe-home/sensors/safe-home-01/data", "sensors"), "safe-home-01");
  assert.equal(deviceIdFromTopic("iot-safe-home/sensors/safe-home-01/status", "sensors"), null);
});

test("validates device heartbeat and last-will status payloads", () => {
  assert.equal(deviceStatusSchema.safeParse({
    schemaVersion: 1,
    deviceId: "safe-home-01",
    timestamp: validPayload.timestamp,
    state: "offline",
    source: "real"
  }).success, true);
});

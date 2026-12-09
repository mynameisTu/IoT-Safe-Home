import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "./config.js";
import { mqttTopics } from "./protocol.js";
import { processMqttMessage } from "./mqtt-service.js";
import { DeviceStore } from "./store.js";

const sensorPayload = {
  schemaVersion: 1,
  deviceId: "safe-home-01",
  timestamp: "2026-12-08T14:00:00.000Z",
  source: "simulated",
  temperatureC: 25.5,
  humidityPercent: 48,
  mq2Raw: 400,
  mq2Percent: 39.1
};

test("ingests valid MQTT sensor messages and rejects invalid topic/payload pairs", () => {
  const store = new DeviceStore(loadConfig({ NODE_ENV: "test" }));
  processMqttMessage(
    mqttTopics.sensorData(sensorPayload.deviceId),
    Buffer.from(JSON.stringify(sensorPayload)),
    store
  );
  assert.equal(store.getDevice(sensorPayload.deviceId)?.latest?.mq2Raw, 400);

  processMqttMessage(
    mqttTopics.sensorData("another-device"),
    Buffer.from(JSON.stringify(sensorPayload)),
    store
  );
  processMqttMessage("iot-safe-home/unexpected/topic", Buffer.from(JSON.stringify(sensorPayload)), store);
  processMqttMessage(mqttTopics.sensorData(sensorPayload.deviceId), Buffer.from("{"), store);
  assert.equal(store.snapshot().devices.length, 1);
  assert.equal(store.getSamples(sensorPayload.deviceId).length, 1);
});

test("ingests valid device status messages through the same MQTT boundary", () => {
  const store = new DeviceStore(loadConfig({ NODE_ENV: "test" }));
  processMqttMessage(
    mqttTopics.deviceStatus("safe-home-01"),
    Buffer.from(JSON.stringify({
      schemaVersion: 1,
      deviceId: "safe-home-01",
      timestamp: "2026-12-08T14:00:00.000Z",
      state: "offline",
      source: "real"
    })),
    store
  );
  assert.equal(store.getDevice("safe-home-01")?.connection, "offline");
});

test("production configuration rejects plaintext or unauthenticated MQTT", () => {
  assert.throws(() => loadConfig({
    NODE_ENV: "production",
    MQTT_URL: "mqtt://broker.local",
    MQTT_USERNAME: "backend_ingest",
    MQTT_PASSWORD: "test-password"
  }));
  assert.throws(() => loadConfig({
    NODE_ENV: "production",
    MQTT_URL: "mqtts://broker.local"
  }));
});

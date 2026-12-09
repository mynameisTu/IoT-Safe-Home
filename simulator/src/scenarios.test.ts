import assert from "node:assert/strict";
import test from "node:test";
import { deviceStatusSchema, sensorDataSchema } from "@iot-safe-home/protocol";
import { continuousSensorData, createScenario, scenarioNames, type SimulatorSettings } from "./scenarios.js";

const settings: SimulatorSettings = {
  deviceId: "test-device",
  temperatureC: 25,
  humidityPercent: 50,
  mq2Raw: 400,
  now: new Date("2026-12-08T14:00:00.000Z")
};

test("all simulated sensor scenarios conform to the shared MQTT Protocol v1", () => {
  for (const name of scenarioNames) {
    for (const step of createScenario(name, settings)) {
      if (step.kind === "sensor") {
        assert.equal(sensorDataSchema.safeParse(step.data).success, true, name);
        assert.equal(step.data.source, "simulated");
      } else {
        assert.equal(deviceStatusSchema.safeParse(step.status).success, true, name);
        assert.equal(step.status.source, "simulated");
      }
    }
  }
});

test("alert scenarios exceed initial experimental backend thresholds", () => {
  assert.ok(createScenario("mq2-high", settings)[0]?.kind === "sensor");
  const mq2 = createScenario("mq2-high", settings)[0];
  assert.ok(mq2?.kind === "sensor" && mq2.data.mq2Raw > 850);

  const temperature = createScenario("temperature-high", settings)[0];
  assert.ok(temperature?.kind === "sensor" && temperature.data.temperatureC > 45);

  const multiple = createScenario("multi-alert", settings)[0];
  assert.ok(multiple?.kind === "sensor");
  if (multiple?.kind === "sensor") {
    assert.ok(multiple.data.mq2Raw > 850);
    assert.ok(multiple.data.temperatureC > 45);
    assert.ok(multiple.data.humidityPercent > 90);
  }
});

test("sequence covers normal, individual alarms, multiple alarms, disconnect and reconnect", () => {
  const steps = createScenario("sequence", settings);
  assert.deepEqual(steps.map(step => step.name), [
    "normal", "mq2-high", "temperature-high", "multi-alert", "disconnect", "reconnect"
  ]);
  assert.equal(steps[4]?.kind, "status");
  assert.equal(steps[5]?.kind, "status");
  const timestamps = steps.flatMap(step => step.kind === "sensor" ? [step.data.timestamp] : [step.status.timestamp]);
  assert.equal(new Set(timestamps).size, timestamps.length);
});

test("continuous readings vary over time while respecting protocol limits and source", () => {
  const first = continuousSensorData(settings, 0);
  const later = continuousSensorData(settings, 10);
  assert.equal(first.source, "simulated");
  assert.notDeepEqual(first, later);
  assert.equal(sensorDataSchema.safeParse(later).success, true);
});

test("custom values and device ID are preserved in generated readings", () => {
  const data = continuousSensorData({ ...settings, temperatureC: 31, humidityPercent: 60, mq2Raw: 600 }, 0);
  assert.equal(data.deviceId, "test-device");
  assert.equal(data.temperatureC, 31);
  assert.equal(data.humidityPercent, 60);
  assert.equal(data.mq2Raw, 600);
});

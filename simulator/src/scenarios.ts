import { deviceStatusSchema, sensorDataSchema, type DeviceStatusMessage, type SensorData } from "@iot-safe-home/protocol";

export type ScenarioName = "normal" | "mq2-high" | "temperature-high" | "multi-alert" | "disconnect" | "reconnect" | "sequence";

export interface SimulatorSettings {
  deviceId: string;
  temperatureC: number;
  humidityPercent: number;
  mq2Raw: number;
  now?: Date;
}

export type ScenarioStep =
  | { kind: "sensor"; name: Exclude<ScenarioName, "disconnect" | "reconnect" | "sequence">; data: SensorData }
  | { kind: "status"; name: "disconnect" | "reconnect"; status: DeviceStatusMessage; publishSensorAfter: boolean };

export const scenarioNames: readonly ScenarioName[] = [
  "normal", "mq2-high", "temperature-high", "multi-alert", "disconnect", "reconnect", "sequence"
];

export function createSensorData(settings: SimulatorSettings, overrides: Partial<SensorData> = {}): SensorData {
  return sensorDataSchema.parse({
    schemaVersion: 1,
    deviceId: settings.deviceId,
    timestamp: (settings.now ?? new Date()).toISOString(),
    source: "simulated",
    temperatureC: settings.temperatureC,
    humidityPercent: settings.humidityPercent,
    mq2Raw: settings.mq2Raw,
    mq2Percent: Number((settings.mq2Raw / 10.23).toFixed(1)),
    ...overrides
  });
}

function createStatus(settings: SimulatorSettings, state: "online" | "offline"): DeviceStatusMessage {
  return deviceStatusSchema.parse({
    schemaVersion: 1,
    deviceId: settings.deviceId,
    timestamp: (settings.now ?? new Date()).toISOString(),
    state,
    source: "simulated"
  });
}

export function createScenario(name: ScenarioName, settings: SimulatorSettings): ScenarioStep[] {
  let nextTimestamp = settings.now?.getTime() ?? Date.now();
  const timestampedSettings = (): SimulatorSettings => ({
    ...settings,
    now: new Date(nextTimestamp++)
  });
  const normal = (): ScenarioStep => ({
    kind: "sensor",
    name: "normal",
    data: createSensorData(timestampedSettings(), {
      temperatureC: Math.min(settings.temperatureC, 30),
      humidityPercent: Math.min(settings.humidityPercent, 65),
      mq2Raw: Math.min(settings.mq2Raw, 550)
    })
  });
  const mq2High = (): ScenarioStep => ({
    kind: "sensor",
    name: "mq2-high",
    data: createSensorData(timestampedSettings(), { mq2Raw: 900, mq2Percent: 87.98 })
  });
  const temperatureHigh = (): ScenarioStep => ({
    kind: "sensor",
    name: "temperature-high",
    data: createSensorData(timestampedSettings(), { temperatureC: 55 })
  });
  const multiAlert = (): ScenarioStep => ({
    kind: "sensor",
    name: "multi-alert",
    data: createSensorData(timestampedSettings(), {
      mq2Raw: 920,
      mq2Percent: 89.9,
      temperatureC: 60,
      humidityPercent: 95
    })
  });
  const disconnect = (): ScenarioStep => ({
    kind: "status",
    name: "disconnect",
    status: createStatus(timestampedSettings(), "offline"),
    publishSensorAfter: false
  });
  const reconnect = (): ScenarioStep => ({
    kind: "status",
    name: "reconnect",
    status: createStatus(timestampedSettings(), "online"),
    publishSensorAfter: true
  });

  const steps: Record<ScenarioName, () => ScenarioStep[]> = {
    normal: () => [normal()],
    "mq2-high": () => [mq2High()],
    "temperature-high": () => [temperatureHigh()],
    "multi-alert": () => [multiAlert()],
    disconnect: () => [disconnect()],
    reconnect: () => [reconnect()],
    sequence: () => [normal(), mq2High(), temperatureHigh(), multiAlert(), disconnect(), reconnect()]
  };
  return steps[name]();
}

export function continuousSensorData(settings: SimulatorSettings, tick: number): SensorData {
  const phase = tick / 5;
  return createSensorData(settings, {
    temperatureC: roundClamped(settings.temperatureC + Math.sin(phase) * 0.8, -20, 100, 1),
    humidityPercent: roundClamped(settings.humidityPercent + Math.sin(phase / 2) * 2, 0, 100, 1),
    mq2Raw: Math.round(roundClamped(settings.mq2Raw + Math.sin(phase / 3) * 12, 0, 1023, 0))
  });
}

function roundClamped(value: number, min: number, max: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(Math.min(max, Math.max(min, value)) * factor) / factor;
}

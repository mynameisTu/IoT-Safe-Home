export type Source = "real" | "simulated";
export type Severity = "normal" | "warning" | "danger";

export interface SensorData {
  schemaVersion: 1;
  deviceId: string;
  timestamp: string;
  source: Source;
  temperatureC: number;
  humidityPercent: number;
  mq2Raw: number;
  mq2Percent: number;
}

export interface Device {
  deviceId: string;
  source: Source;
  connection: "online" | "offline";
  lastSeenAt: string;
  severity: Severity;
  latest: SensorData | null;
}

export interface Alert {
  id: string;
  deviceId: string;
  type: "mq2" | "temperature" | "humidity" | "device";
  severity: "warning" | "danger";
  message: string;
  timestamp: string;
  source: Source;
}

export interface Health {
  status: "ok" | "degraded";
  mqtt: string;
  persistence: { mode: "memory" | "supabase"; state: "ready" | "degraded"; pending: number };
}

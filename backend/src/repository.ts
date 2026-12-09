import type { Alert, DeviceRecord } from "./store.js";
import type { SensorData } from "./protocol.js";

export class RepositoryError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RepositoryError";
  }
}

export interface PersistedReading {
  data: SensorData;
  severity: DeviceRecord["severity"];
  receivedAt: string;
}

export interface DeviceEventRecord {
  id: string;
  deviceId: string;
  connection: DeviceRecord["connection"];
  source: DeviceRecord["source"];
  occurredAt: string;
}

export interface RepositorySnapshot {
  devices: DeviceRecord[];
  alerts: Alert[];
}

export interface DataRepository {
  readonly mode: "memory" | "supabase";
  checkConnection(): Promise<void>;
  saveDevice(device: DeviceRecord): Promise<void>;
  saveReading(reading: PersistedReading): Promise<void>;
  saveAlert(alert: Alert): Promise<void>;
  saveDeviceEvent(event: DeviceEventRecord): Promise<void>;
  listDevices(): Promise<DeviceRecord[]>;
  getDevice(deviceId: string): Promise<DeviceRecord | undefined>;
  listReadings(deviceId: string, limit: number): Promise<SensorData[]>;
  listAlerts(limit: number): Promise<Alert[]>;
  snapshot(): Promise<RepositorySnapshot>;
}

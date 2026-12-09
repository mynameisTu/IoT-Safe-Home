import type { Alert, DeviceRecord } from "./store.js";
import type { SensorData } from "./protocol.js";
import type { DataRepository, DeviceEventRecord, PersistedReading, RepositorySnapshot } from "./repository.js";

const HISTORY_LIMIT = 500;
const DEVICE_LIMIT = 100;
const ALERT_LIMIT = 200;
const DEVICE_EVENT_LIMIT = 5_000;

export class MemoryDataRepository implements DataRepository {
  readonly mode: DataRepository["mode"] = "memory";
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly readings = new Map<string, SensorData[]>();
  private readonly readingKeys = new Map<string, Set<string>>();
  private readonly alerts = new Map<string, Alert>();
  private readonly deviceEvents = new Map<string, DeviceEventRecord>();

  async checkConnection(): Promise<void> {}

  async saveDevice(device: DeviceRecord): Promise<void> {
    if (!this.devices.has(device.deviceId) && this.devices.size >= DEVICE_LIMIT) {
      const oldestOffline = [...this.devices.values()]
        .filter(existing => existing.connection === "offline")
        .sort((left, right) => Date.parse(left.lastSeenAt) - Date.parse(right.lastSeenAt))[0];
      if (oldestOffline) {
        this.devices.delete(oldestOffline.deviceId);
        this.readings.delete(oldestOffline.deviceId);
        this.readingKeys.delete(oldestOffline.deviceId);
      }
    }
    this.devices.set(device.deviceId, cloneDevice(device));
  }

  async saveReading(reading: PersistedReading): Promise<void> {
    const { data } = reading;
    const keys = this.readingKeys.get(data.deviceId) ?? new Set<string>();
    const key = `${data.deviceId}:${data.timestamp}`;
    if (keys.has(key)) return;
    const deviceReadings = this.readings.get(data.deviceId) ?? [];
    deviceReadings.push({ ...data });
    if (deviceReadings.length > HISTORY_LIMIT) {
      const removed = deviceReadings.splice(0, deviceReadings.length - HISTORY_LIMIT);
      for (const old of removed) keys.delete(`${old.deviceId}:${old.timestamp}`);
    }
    keys.add(key);
    this.readings.set(data.deviceId, deviceReadings);
    this.readingKeys.set(data.deviceId, keys);
  }

  async saveAlert(alert: Alert): Promise<void> {
    if (!this.alerts.has(alert.id)) this.alerts.set(alert.id, { ...alert });
    if (this.alerts.size > ALERT_LIMIT) {
      const oldest = [...this.alerts.values()].sort((left, right) => left.timestamp.localeCompare(right.timestamp))[0];
      if (oldest) this.alerts.delete(oldest.id);
    }
  }

  async saveDeviceEvent(event: DeviceEventRecord): Promise<void> {
    if (!this.deviceEvents.has(event.id)) this.deviceEvents.set(event.id, { ...event });
    if (this.deviceEvents.size > DEVICE_EVENT_LIMIT) {
      const oldestId = this.deviceEvents.keys().next().value;
      if (typeof oldestId === "string") this.deviceEvents.delete(oldestId);
    }
  }

  async listDevices(): Promise<DeviceRecord[]> {
    return [...this.devices.values()].map(device => ({
      ...cloneDevice(device),
      latest: this.listReadingsSync(device.deviceId, 1)[0] ?? null
    }));
  }

  async getDevice(deviceId: string): Promise<DeviceRecord | undefined> {
    const device = this.devices.get(deviceId);
    return device
      ? { ...cloneDevice(device), latest: this.listReadingsSync(deviceId, 1)[0] ?? null }
      : undefined;
  }

  async listReadings(deviceId: string, limit: number): Promise<SensorData[]> {
    return this.listReadingsSync(deviceId, limit);
  }

  async listAlerts(limit: number): Promise<Alert[]> {
    return [...this.alerts.values()]
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .slice(0, limit)
      .map(alert => ({ ...alert }));
  }

  async snapshot(): Promise<RepositorySnapshot> {
    return { devices: await this.listDevices(), alerts: await this.listAlerts(200) };
  }

  getDeviceEventCount(): number {
    return this.deviceEvents.size;
  }

  private listReadingsSync(deviceId: string, limit: number): SensorData[] {
    return [...(this.readings.get(deviceId) ?? [])]
      .slice(-limit)
      .reverse()
      .map(reading => ({ ...reading }));
  }
}

function cloneDevice(device: DeviceRecord): DeviceRecord {
  return {
    ...device,
    latest: device.latest ? { ...device.latest } : null
  };
}

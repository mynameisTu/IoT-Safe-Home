import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import type { AppConfig } from "./config.js";
import type { SensorData } from "./protocol.js";

export type Severity = "normal" | "warning" | "danger";
export type DeviceConnection = "online" | "offline";
export type AlertType = "mq2" | "temperature" | "humidity" | "device";

export interface Alert {
  id: string;
  deviceId: string;
  type: AlertType;
  severity: Exclude<Severity, "normal">;
  message: string;
  timestamp: string;
  source: SensorData["source"];
}

export interface DeviceRecord {
  deviceId: string;
  source: SensorData["source"];
  connection: DeviceConnection;
  lastSeenAt: string;
  latest: SensorData | null;
  severity: Severity;
}

export interface StoreSnapshot {
  devices: DeviceRecord[];
  alerts: Alert[];
}

export type StoreEvent =
  | { type: "sensor:update"; device: DeviceRecord }
  | { type: "device:update"; device: DeviceRecord }
  | { type: "device:heartbeat"; device: DeviceRecord }
  | { type: "alert:new"; alert: Alert };

const SAMPLE_LIMIT = 500;
const ALERT_LIMIT = 200;
const DEVICE_LIMIT = 100;

export class DeviceStore extends EventEmitter {
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly samples = new Map<string, SensorData[]>();
  private readonly alerts: Alert[] = [];
  private readonly metricSeverity = new Map<string, Severity>();
  constructor(private readonly config: AppConfig) {
    super();
  }

  snapshot(): StoreSnapshot {
    return {
      devices: [...this.devices.values()].map((device) => ({ ...device })),
      alerts: [...this.alerts]
    };
  }

  getDevice(deviceId: string): DeviceRecord | undefined {
    const device = this.devices.get(deviceId);
    return device ? { ...device } : undefined;
  }

  getSamples(deviceId: string, limit = 100): SensorData[] {
    return [...(this.samples.get(deviceId) ?? [])].slice(-limit).reverse();
  }

  getAlerts(limit = 50): Alert[] {
    return this.alerts.slice(0, limit);
  }

  processSensorData(data: SensorData, receivedAt = new Date()): DeviceRecord | null {
    if (!this.ensureDeviceCapacity(data.deviceId)) return null;
    const previous = this.devices.get(data.deviceId);
    const device: DeviceRecord = {
      deviceId: data.deviceId,
      source: data.source,
      connection: "online",
      lastSeenAt: receivedAt.toISOString(),
      latest: data,
      severity: this.evaluateSeverity(data)
    };
    this.devices.set(data.deviceId, device);

    const samples = this.samples.get(data.deviceId) ?? [];
    samples.push(data);
    if (samples.length > SAMPLE_LIMIT) samples.splice(0, samples.length - SAMPLE_LIMIT);
    this.samples.set(data.deviceId, samples);

    if (previous?.connection !== "online") this.emitDevice(device);
    this.evaluateAlerts(data);
    this.emitEvent({ type: "sensor:update", device: { ...device } });
    return { ...device };
  }

  setConnection(deviceId: string, connection: DeviceConnection, source: SensorData["source"], at = new Date()): boolean {
    if (!this.ensureDeviceCapacity(deviceId)) return false;
    const existing = this.devices.get(deviceId);
    if (existing?.connection === connection) {
      if (connection === "online" && at.getTime() > Date.parse(existing.lastSeenAt)) {
        existing.lastSeenAt = at.toISOString();
        this.emitEvent({ type: "device:heartbeat", device: { ...existing } });
      }
      return true;
    }

    const device: DeviceRecord = existing
      ? { ...existing, connection, source, lastSeenAt: at.toISOString() }
      : { deviceId, source, connection, lastSeenAt: at.toISOString(), latest: null, severity: "normal" };
    this.devices.set(deviceId, device);
    this.emitDevice(device);

    if (connection === "offline") {
      this.createAlert({
        deviceId,
        type: "device",
        severity: "warning",
        message: "Device is offline",
        source
      }, at);
    }
    return true;
  }

  markStaleDevicesOffline(now = Date.now()): void {
    for (const device of this.devices.values()) {
      const lastSeen = Date.parse(device.lastSeenAt);
      if (device.connection === "online" && now - lastSeen > this.config.DEVICE_OFFLINE_MS) {
        this.setConnection(device.deviceId, "offline", device.source, new Date(now));
      }
    }
  }

  private evaluateSeverity(data: SensorData): Severity {
    const readings = [
      [data.mq2Raw, this.config.MQ2_WARNING_THRESHOLD, this.config.MQ2_DANGER_THRESHOLD],
      [data.temperatureC, this.config.TEMPERATURE_WARNING_C, this.config.TEMPERATURE_DANGER_C],
      [data.humidityPercent, this.config.HUMIDITY_WARNING_PERCENT, this.config.HUMIDITY_DANGER_PERCENT]
    ] as const;
    if (readings.some(([value, , danger]) => value >= danger)) return "danger";
    if (readings.some(([value, warning]) => value >= warning)) return "warning";
    return "normal";
  }

  private evaluateAlerts(data: SensorData): void {
    const metrics: Array<{
      type: Exclude<AlertType, "device">;
      value: number;
      warning: number;
      danger: number;
      label: string;
    }> = [
      { type: "mq2", value: data.mq2Raw, warning: this.config.MQ2_WARNING_THRESHOLD, danger: this.config.MQ2_DANGER_THRESHOLD, label: "MQ-2" },
      { type: "temperature", value: data.temperatureC, warning: this.config.TEMPERATURE_WARNING_C, danger: this.config.TEMPERATURE_DANGER_C, label: "Temperature" },
      { type: "humidity", value: data.humidityPercent, warning: this.config.HUMIDITY_WARNING_PERCENT, danger: this.config.HUMIDITY_DANGER_PERCENT, label: "Humidity" }
    ];

    for (const metric of metrics) {
      const severity: Severity = metric.value >= metric.danger ? "danger" : metric.value >= metric.warning ? "warning" : "normal";
      const key = `${data.deviceId}:${metric.type}`;
      const previous = this.metricSeverity.get(key) ?? "normal";
      this.metricSeverity.set(key, severity);
      if (severity !== "normal" && severity !== previous) {
        this.createAlert({
          deviceId: data.deviceId,
          type: metric.type,
          severity,
          message: `${metric.label} crossed the ${severity} threshold (${metric.value})`,
          source: data.source
        }, new Date(data.timestamp));
      }
    }
  }

  private createAlert(alert: Omit<Alert, "id" | "timestamp">, at: Date): void {
    const timestamp = at.toISOString();
    const entry: Alert = {
      ...alert,
      id: createHash("sha256")
        .update(`${alert.deviceId}|${alert.type}|${alert.severity}|${timestamp}`)
        .digest("hex"),
      timestamp
    };
    this.alerts.unshift(entry);
    if (this.alerts.length > ALERT_LIMIT) this.alerts.length = ALERT_LIMIT;
    this.emitEvent({ type: "alert:new", alert: entry });
  }

  private emitDevice(device: DeviceRecord): void {
    this.emitEvent({ type: "device:update", device: { ...device } });
  }

  private ensureDeviceCapacity(deviceId: string): boolean {
    if (this.devices.has(deviceId) || this.devices.size < DEVICE_LIMIT) return true;
    const oldestOffline = [...this.devices.values()]
      .filter((device) => device.connection === "offline")
      .sort((left, right) => Date.parse(left.lastSeenAt) - Date.parse(right.lastSeenAt))[0];
    if (!oldestOffline) return false;

    this.devices.delete(oldestOffline.deviceId);
    this.samples.delete(oldestOffline.deviceId);
    for (const key of this.metricSeverity.keys()) {
      if (key.startsWith(`${oldestOffline.deviceId}:`)) this.metricSeverity.delete(key);
    }
    return true;
  }

  private emitEvent(event: StoreEvent): void {
    this.emit(event.type, event);
  }
}

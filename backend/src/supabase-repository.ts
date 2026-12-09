import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Alert, DeviceRecord, Severity } from "./store.js";
import type { SensorData } from "./protocol.js";
import { RepositoryError, type DataRepository, type DeviceEventRecord, type PersistedReading, type RepositorySnapshot } from "./repository.js";

interface DeviceRow {
  device_id: string;
  source: SensorData["source"];
  connection_state: DeviceRecord["connection"];
  severity: Severity;
  last_seen_at: string;
}

interface DeviceLatestRow extends DeviceRow {
  recorded_at: string | null;
  temperature_c: number | null;
  humidity_percent: number | null;
  mq2_raw: number | null;
  mq2_percent: number | null;
}

interface ReadingRow {
  device_id: string;
  recorded_at: string;
  source: SensorData["source"];
  temperature_c: number;
  humidity_percent: number;
  mq2_raw: number;
  mq2_percent: number;
}

interface AlertRow {
  id: string;
  device_id: string;
  alert_type: Alert["type"];
  severity: Alert["severity"];
  message: string;
  occurred_at: string;
  source: Alert["source"];
}

export interface SupabaseRepositoryOptions {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
  fetcher?: typeof fetch;
}

export class SupabaseDataRepository implements DataRepository {
  readonly mode = "supabase" as const;
  private readonly client: SupabaseClient;
  private readonly projectUrl: string;
  private readonly serviceRoleKey: string;

  constructor(options: SupabaseRepositoryOptions) {
    this.projectUrl = options.url;
    this.serviceRoleKey = options.serviceRoleKey;
    const fetcher = options.fetcher ?? fetch;
    const timedFetch: typeof fetch = (input, init = {}) => {
      const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
      const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
      return fetcher(input, { ...init, signal }).catch(error => {
        const name = error instanceof Error ? error.name : "UnknownError";
        throw new Error(`Supabase HTTP request failed (${name})`);
      });
    };
    this.client = createClient(options.url, options.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false
      },
      global: { fetch: timedFetch }
    });
  }

  async checkConnection(): Promise<void> {
    const { error } = await this.client.from("devices").select("device_id").limit(1);
    if (error) throw this.repositoryError("connectivity check", error);
  }

  async saveDevice(device: DeviceRecord): Promise<void> {
    const { error } = await this.client.from("devices").upsert({
      device_id: device.deviceId,
      source: device.source,
      connection_state: device.connection,
      severity: device.severity,
      last_seen_at: device.lastSeenAt,
      updated_at: new Date().toISOString()
    }, { onConflict: "device_id" });
    if (error) throw this.repositoryError("device upsert", error);
  }

  async saveReading(reading: PersistedReading): Promise<void> {
    const { data, severity, receivedAt } = reading;
    const { error } = await this.client.from("sensor_readings").upsert({
      device_id: data.deviceId,
      recorded_at: data.timestamp,
      received_at: receivedAt,
      source: data.source,
      temperature_c: data.temperatureC,
      humidity_percent: data.humidityPercent,
      mq2_raw: data.mq2Raw,
      mq2_percent: data.mq2Percent,
      severity
    }, { onConflict: "device_id,recorded_at", ignoreDuplicates: true });
    if (error) throw this.repositoryError("sensor reading insert", error);
  }

  async saveAlert(alert: Alert): Promise<void> {
    const { error } = await this.client.from("alerts").upsert({
      id: alert.id,
      device_id: alert.deviceId,
      alert_type: alert.type,
      severity: alert.severity,
      message: alert.message,
      occurred_at: alert.timestamp,
      source: alert.source
    }, { onConflict: "id", ignoreDuplicates: true });
    if (error) throw this.repositoryError("alert insert", error);
  }

  async saveDeviceEvent(event: DeviceEventRecord): Promise<void> {
    const { error } = await this.client.from("device_events").upsert({
      id: event.id,
      device_id: event.deviceId,
      event_type: event.connection,
      source: event.source,
      occurred_at: event.occurredAt
    }, { onConflict: "id", ignoreDuplicates: true });
    if (error) throw this.repositoryError("device event insert", error);
  }

  async listDevices(): Promise<DeviceRecord[]> {
    const { data, error } = await this.client
      .from("device_latest")
      .select("device_id,source,connection_state,severity,last_seen_at,recorded_at,temperature_c,humidity_percent,mq2_raw,mq2_percent")
      .order("last_seen_at", { ascending: false })
      .limit(500);
    if (error) throw this.repositoryError("device query", error);
    return ((data ?? []) as DeviceLatestRow[]).map(row => mapDevice(row, mapLatestReading(row)));
  }

  async getDevice(deviceId: string): Promise<DeviceRecord | undefined> {
    const { data, error } = await this.client
      .from("devices")
      .select("device_id,source,connection_state,severity,last_seen_at")
      .eq("device_id", deviceId)
      .maybeSingle();
    if (error) throw this.repositoryError("device query", error);
    if (!data) return undefined;
    const row = data as DeviceRow;
    const latest = (await this.latestReadings([deviceId])).get(deviceId) ?? null;
    return mapDevice(row, latest);
  }

  async listReadings(deviceId: string, limit: number): Promise<SensorData[]> {
    const { data, error } = await this.client
      .from("sensor_readings")
      .select("device_id,recorded_at,source,temperature_c,humidity_percent,mq2_raw,mq2_percent")
      .eq("device_id", deviceId)
      .order("recorded_at", { ascending: false })
      .limit(limit);
    if (error) throw this.repositoryError("sensor history query", error);
    return ((data ?? []) as ReadingRow[]).map(mapReading);
  }

  async listAlerts(limit: number): Promise<Alert[]> {
    const { data, error } = await this.client
      .from("alerts")
      .select("id,device_id,alert_type,severity,message,occurred_at,source")
      .order("occurred_at", { ascending: false })
      .limit(limit);
    if (error) throw this.repositoryError("alert query", error);
    return ((data ?? []) as AlertRow[]).map(mapAlert);
  }

  async snapshot(): Promise<RepositorySnapshot> {
    const [devices, alerts] = await Promise.all([this.listDevices(), this.listAlerts(200)]);
    return { devices, alerts };
  }

  private async latestReadings(deviceIds: string[]): Promise<Map<string, SensorData>> {
    if (deviceIds.length === 0) return new Map();
    const { data, error } = await this.client
      .from("sensor_readings")
      .select("device_id,recorded_at,source,temperature_c,humidity_percent,mq2_raw,mq2_percent")
      .in("device_id", deviceIds)
      .order("recorded_at", { ascending: false })
      .limit(deviceIds.length * 2);
    if (error) throw this.repositoryError("latest reading query", error);
    const latest = new Map<string, SensorData>();
    for (const row of (data ?? []) as ReadingRow[]) {
      if (!latest.has(row.device_id)) latest.set(row.device_id, mapReading(row));
    }
    return latest;
  }

  private repositoryError(operation: string, error: { message: string }): RepositoryError {
    const safeMessage = error.message
      .split(this.serviceRoleKey)
      .join("[REDACTED]")
      .split(this.projectUrl)
      .join("[SUPABASE_URL]");
    return new RepositoryError(`Supabase ${operation} failed: ${safeMessage}`);
  }
}

function mapReading(row: ReadingRow): SensorData {
  return {
    schemaVersion: 1,
    deviceId: row.device_id,
    timestamp: new Date(row.recorded_at).toISOString(),
    source: row.source,
    temperatureC: row.temperature_c,
    humidityPercent: row.humidity_percent,
    mq2Raw: row.mq2_raw,
    mq2Percent: row.mq2_percent
  };
}

function mapDevice(row: DeviceRow, latest: SensorData | null): DeviceRecord {
  return {
    deviceId: row.device_id,
    source: row.source,
    connection: row.connection_state,
    lastSeenAt: row.last_seen_at,
    severity: row.severity,
    latest
  };
}

function mapLatestReading(row: DeviceLatestRow): SensorData | null {
  if (
    row.recorded_at === null ||
    row.temperature_c === null ||
    row.humidity_percent === null ||
    row.mq2_raw === null ||
    row.mq2_percent === null
  ) return null;
  return {
    schemaVersion: 1,
    deviceId: row.device_id,
    timestamp: new Date(row.recorded_at).toISOString(),
    source: row.source,
    temperatureC: row.temperature_c,
    humidityPercent: row.humidity_percent,
    mq2Raw: row.mq2_raw,
    mq2Percent: row.mq2_percent
  };
}

function mapAlert(row: AlertRow): Alert {
  return {
    id: row.id,
    deviceId: row.device_id,
    type: row.alert_type,
    severity: row.severity,
    message: row.message,
    timestamp: row.occurred_at,
    source: row.source
  };
}

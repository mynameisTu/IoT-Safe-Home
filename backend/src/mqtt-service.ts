import mqtt, { type MqttClient } from "mqtt";
import { readFile } from "node:fs/promises";
import type { AppConfig } from "./config.js";
import { deviceIdFromTopic, deviceStatusSchema, mqttTopics, sensorDataSchema } from "./protocol.js";
import { DeviceStore } from "./store.js";

export type MqttConnectionState = "connecting" | "connected" | "reconnecting" | "disconnected";

function safeErrorCode(error: Error): string {
  return "code" in error && typeof error.code === "string" ? error.code : "unknown";
}

export function processMqttMessage(topic: string, payload: Buffer, store: DeviceStore): void {
  if (payload.length > 8_192) {
    console.warn("Ignoring oversized MQTT payload", { topic, bytes: payload.length });
    return;
  }
  const sensorDeviceId = deviceIdFromTopic(topic, "sensors");
  const statusDeviceId = deviceIdFromTopic(topic, "devices");
  if (!sensorDeviceId && !statusDeviceId) {
    console.warn("Ignoring MQTT message on unexpected topic", { topic });
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString("utf8"));
  } catch {
    console.warn("Ignoring malformed MQTT JSON", { topic });
    return;
  }

  if (sensorDeviceId) {
    const result = sensorDataSchema.safeParse(parsed);
    if (!result.success || result.data.deviceId !== sensorDeviceId) {
      console.warn("Ignoring invalid sensor payload", {
        topic,
        issues: result.success ? ["deviceId does not match topic"] : result.error.issues.map((issue) => issue.message)
      });
      return;
    }
    if (!store.processSensorData(result.data)) {
      console.warn("Ignoring sensor data because the in-memory device limit is reached", {
        deviceId: result.data.deviceId
      });
    }
    return;
  }

  const result = deviceStatusSchema.safeParse(parsed);
  if (!result.success || result.data.deviceId !== statusDeviceId) {
    console.warn("Ignoring invalid device status payload", {
      topic,
      issues: result.success ? ["deviceId does not match topic"] : result.error.issues.map((issue) => issue.message)
    });
    return;
  }
  if (!store.setConnection(
    result.data.deviceId,
    result.data.state,
    result.data.source,
    new Date(result.data.timestamp)
  )) {
    console.warn("Ignoring device status because the in-memory device limit is reached", {
      deviceId: result.data.deviceId
    });
  }
}

export class MqttService {
  private client: MqttClient | undefined;
  private connectionStarting = false;
  private state: MqttConnectionState = "disconnected";
  private readonly offlineTimer: NodeJS.Timeout;

  constructor(
    private readonly config: AppConfig,
    private readonly store: DeviceStore
  ) {
    this.offlineTimer = setInterval(
      () => this.store.markStaleDevicesOffline(),
      Math.min(config.DEVICE_OFFLINE_MS, 10_000)
    );
    this.offlineTimer.unref();
  }

  getConnectionState(): MqttConnectionState {
    return this.state;
  }

  connect(): void {
    if (this.client || this.connectionStarting) return;
    this.connectionStarting = true;
    this.setState("connecting");
    void this.connectWithConfiguredCredentials();
  }

  private async connectWithConfiguredCredentials(): Promise<void> {
    if (this.client) {
      this.connectionStarting = false;
      return;
    }
    let password = this.config.MQTT_PASSWORD;
    if (this.config.MQTT_PASSWORD_FILE) {
      try {
        password = (await readFile(this.config.MQTT_PASSWORD_FILE, "utf8")).replace(/[\r\n]+$/, "");
        if (!password) throw new Error("empty password file");
      } catch {
        this.connectionStarting = false;
        console.error("MQTT password file could not be read");
        this.setState("disconnected");
        return;
      }
    }

    let ca: Buffer | undefined;
    if (this.config.MQTT_CA_FILE) {
      try {
        ca = await readFile(this.config.MQTT_CA_FILE);
      } catch {
        this.connectionStarting = false;
        console.error("MQTT CA certificate file could not be read");
        this.setState("disconnected");
        return;
      }
    }

    this.connectionStarting = false;
    const options = {
      reconnectPeriod: 2_000,
      connectTimeout: 10_000,
      clean: true,
      ...(this.config.MQTT_URL.startsWith("mqtts:") ? { rejectUnauthorized: true } : {}),
      ...(this.config.MQTT_USERNAME ? { username: this.config.MQTT_USERNAME } : {}),
      ...(password ? { password } : {}),
      ...(ca ? { ca } : {})
    };
    const client = mqtt.connect(this.config.MQTT_URL, options);
    this.client = client;

    client.on("connect", () => {
      this.setState("connected");
      client.subscribe([mqttTopics.sensorSubscription, mqttTopics.statusSubscription], (error) => {
        if (error) console.error("MQTT subscription failed", { code: safeErrorCode(error) });
      });
    });
    client.on("reconnect", () => this.setState("reconnecting"));
    client.on("offline", () => this.setState("disconnected"));
    client.on("close", () => this.setState("disconnected"));
    client.on("error", (error) => console.error("MQTT client error", { code: safeErrorCode(error) }));
    client.on("message", (topic, payload) => processMqttMessage(topic, payload, this.store));
  }

  async close(): Promise<void> {
    clearInterval(this.offlineTimer);
    const client = this.client;
    this.client = undefined;
    this.setState("disconnected");
    if (!client) return;
    await new Promise<void>((resolve, reject) => {
      client.end(false, {}, (error) => error ? reject(error) : resolve());
    });
  }

  private setState(state: MqttConnectionState): void {
    if (state === this.state) return;
    this.state = state;
    this.store.emit("mqtt:status", { state });
  }
}

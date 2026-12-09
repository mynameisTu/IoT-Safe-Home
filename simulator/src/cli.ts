import mqtt, { type MqttClient } from "mqtt";
import { readFile } from "node:fs/promises";
import { deviceStatusSchema, mqttTopics } from "@iot-safe-home/protocol";
import { createScenario, continuousSensorData, scenarioNames, type ScenarioName } from "./scenarios.js";

interface Options {
  broker: string;
  deviceId: string;
  mode: "continuous" | "scenario";
  scenario: ScenarioName;
  intervalMs: number;
  temperatureC: number;
  humidityPercent: number;
  mq2Raw: number;
  count?: number;
}

function safeErrorCode(error: Error): string {
  return "code" in error && typeof error.code === "string" ? error.code : "unknown";
}

const help = `IoT Safe Home sensor simulator (MQTT Protocol v1)

Usage:
  npm run dev --workspace=@iot-safe-home/simulator -- [options]

Options:
  --broker <mqtt-url>      Broker URL (default MQTT_URL or mqtt://localhost:1883)
  --device-id <id>         Device ID (default safe-home-simulator)
  --mode <continuous|scenario> (default scenario)
  --scenario <name>        normal|mq2-high|temperature-high|multi-alert|disconnect|reconnect|sequence
                           (default sequence; scenario mode)
  --interval-ms <number>   Publish interval, minimum 250 (default 2000)
  --temperature <celsius>  Baseline temperature (default 25)
  --humidity <percent>     Baseline humidity (default 50)
  --mq2 <0-1023>           Baseline raw MQ-2 value (default 400)
  --count <number>         Stop continuous mode after this many samples
  --help                   Show this help

All telemetry is tagged source=simulated. Scenario values are experimental and are not safety thresholds.
`;

function parseArgs(args: string[]): Options | null {
  const values = new Map<string, string>();
  const booleanFlags = new Set(["--help"]);
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key?.startsWith("--")) throw new Error(`Unexpected argument: ${key ?? ""}`);
    if (booleanFlags.has(key)) {
      if (key === "--help") {
        console.log(help);
        return null;
      }
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${key}`);
    values.set(key, value);
    index += 1;
  }

  const mode = values.get("--mode") ?? "scenario";
  const scenario = values.get("--scenario") ?? "sequence";
  const deviceId = values.get("--device-id") ?? "safe-home-simulator";
  const intervalMs = parseNumber(values.get("--interval-ms") ?? "2000", "--interval-ms", 250, 86_400_000, true);
  const temperatureC = parseNumber(values.get("--temperature") ?? "25", "--temperature", -20, 100);
  const humidityPercent = parseNumber(values.get("--humidity") ?? "50", "--humidity", 0, 100);
  const mq2Raw = parseNumber(values.get("--mq2") ?? "400", "--mq2", 0, 1023, true);
  const countString = values.get("--count");
  const count = countString === undefined ? undefined : parseNumber(countString, "--count", 1, 1_000_000, true);

  if (mode !== "continuous" && mode !== "scenario") throw new Error("--mode must be continuous or scenario");
  if (mode === "scenario" && count !== undefined) throw new Error("--count is only valid in continuous mode");
  if (!scenarioNames.includes(scenario as ScenarioName)) throw new Error(`--scenario must be one of: ${scenarioNames.join(", ")}`);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(deviceId)) throw new Error("--device-id must contain 1-64 letters, numbers, underscores, or hyphens");
  const broker = values.get("--broker") ?? process.env.MQTT_URL ?? "mqtt://localhost:1883";
  const parsedBroker = new URL(broker);
  if (!["mqtt:", "mqtts:", "ws:", "wss:"].includes(parsedBroker.protocol)) throw new Error("--broker must use mqtt, mqtts, ws, or wss");
  if (parsedBroker.username || parsedBroker.password) {
    throw new Error("Broker credentials must be provided through MQTT_USERNAME and MQTT_PASSWORD(_FILE)");
  }

  return {
    broker,
    deviceId,
    mode,
    scenario: scenario as ScenarioName,
    intervalMs,
    temperatureC,
    humidityPercent,
    mq2Raw,
    ...(count === undefined ? {} : { count })
  };
}

function parseNumber(value: string, name: string, min: number, max: number, integer = false): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
    throw new Error(`${name} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
  }
  return parsed;
}

function connectClient(options: Options): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    void connectWithCredentials(options.broker).then(({ username, password, ca }) => {
      const client = mqtt.connect(options.broker, {
      reconnectPeriod: 2_000,
      connectTimeout: 10_000,
      clean: true,
      ...(options.broker.startsWith("mqtts:") ? { rejectUnauthorized: true } : {}),
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      ...(ca ? { ca } : {}),
      will: {
        topic: mqttTopics.deviceStatus(options.deviceId),
        payload: Buffer.from(JSON.stringify(deviceStatusSchema.parse({
          schemaVersion: 1,
          deviceId: options.deviceId,
          timestamp: new Date().toISOString(),
          state: "offline",
          source: "simulated"
        }))),
        qos: 1,
        retain: true
      }
      });
      let connected = false;
      client.on("error", error => {
        console.error("MQTT client error", { code: safeErrorCode(error) });
        if (!connected) {
          client.end(true);
          reject(new Error("MQTT connection failed; check broker address, credentials and TLS trust"));
        }
      });
      const onConnect = () => {
        connected = true;
        resolve(client);
      };
      client.once("connect", onConnect);
    }).catch(() => reject(new Error("MQTT credentials or CA file could not be loaded")));
  });
}

async function connectWithCredentials(broker: string): Promise<{
  username?: string;
  password?: string;
  ca?: Buffer;
}> {
  const username = process.env.MQTT_USERNAME;
  let password = process.env.MQTT_PASSWORD;
  if (process.env.MQTT_PASSWORD_FILE) {
    password = (await readFile(process.env.MQTT_PASSWORD_FILE, "utf8")).replace(/[\r\n]+$/, "");
  }
  if (Boolean(username) !== Boolean(password)) {
    throw new Error("MQTT username and password must both be configured");
  }
  if (process.env.NODE_ENV === "production" && (!username || !broker.startsWith("mqtts:"))) {
    throw new Error("Production simulator MQTT requires credentials and mqtts://");
  }
  const ca = process.env.MQTT_CA_FILE ? await readFile(process.env.MQTT_CA_FILE) : undefined;
  return {
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(ca ? { ca } : {})
  };
}

function publish(client: MqttClient, topic: string, value: unknown, retain = false): Promise<void> {
  return new Promise((resolve, reject) => {
    client.publish(topic, JSON.stringify(value), { qos: 1, retain }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function main(): Promise<void> {
  let options: Options | null;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.error("Use --help to see available options.");
    process.exitCode = 2;
    return;
  }
  if (!options) return;

  const settings = {
    deviceId: options.deviceId,
    temperatureC: options.temperatureC,
    humidityPercent: options.humidityPercent,
    mq2Raw: options.mq2Raw
  };
  const client = await connectClient(options);
  let shuttingDown = false;
  let interval: NodeJS.Timeout | undefined;
  let tick = 0;
  let exitCode = 0;

  const stop = async (signal?: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (signal) console.info(`Received ${signal}; simulator shutting down`);
    if (interval) clearInterval(interval);
    try {
      await publish(client, mqttTopics.deviceStatus(options.deviceId), deviceStatusSchema.parse({
        schemaVersion: 1,
        deviceId: options.deviceId,
        timestamp: new Date().toISOString(),
        state: "offline",
        source: "simulated"
      }), true);
      await new Promise<void>((resolve, reject) => client.end(false, {}, error => error ? reject(error) : resolve()));
    } catch (error) {
      console.error("Simulator shutdown failed:", error);
      exitCode = 1;
    }
    process.exitCode = exitCode;
  };
  process.once("SIGINT", () => void stop("SIGINT"));
  process.once("SIGTERM", () => void stop("SIGTERM"));

  client.on("reconnect", () => console.info("MQTT reconnecting..."));
  const publishSensor = async (data: ReturnType<typeof continuousSensorData>) => {
    await publish(client, mqttTopics.sensorData(options.deviceId), data);
    console.info(`${data.timestamp} source=${data.source} mq2=${data.mq2Raw} temperature=${data.temperatureC}C humidity=${data.humidityPercent}%`);
  };
  const publishStatus = async (state: "online" | "offline") => {
    const status = deviceStatusSchema.parse({
      schemaVersion: 1,
      deviceId: options.deviceId,
      timestamp: new Date().toISOString(),
      state,
      source: "simulated"
    });
    await publish(client, mqttTopics.deviceStatus(options.deviceId), status, true);
    console.info(`device status=${state} source=simulated`);
  };

  client.on("connect", () => {
    if (tick > 0) {
      console.info("MQTT reconnected");
      void publishStatus("online").catch(error => {
        console.error("Failed to publish online status after reconnect:", error);
        exitCode = 1;
      });
    }
  });
  client.on("offline", () => console.info("MQTT connection offline"));

  await publishStatus("online");

  if (options.mode === "scenario") {
    const steps = createScenario(options.scenario, settings);
    for (const step of steps) {
      if (step.kind === "sensor") {
        await publishSensor(step.data);
      } else {
        await publish(client, mqttTopics.deviceStatus(options.deviceId), step.status, true);
        console.info(`scenario=${step.name} status=${step.status.state} source=simulated`);
        if (step.publishSensorAfter) {
          await publishSensor(continuousSensorData(settings, tick));
          tick += 1;
        }
      }
      if (steps.length > 1) await new Promise(resolve => setTimeout(resolve, options.intervalMs));
    }
    await stop();
    return;
  }

  console.info(`Continuous simulation started; deviceId=${options.deviceId}; interval=${options.intervalMs}ms`);
  const emit = async () => {
    if (shuttingDown) return;
    try {
      await publishSensor(continuousSensorData(settings, tick));
      tick += 1;
      if (options.count !== undefined && tick >= options.count) await stop();
    } catch (error) {
      console.error("Failed to publish simulated sensor data:", error);
      exitCode = 1;
      await stop();
    }
  };
  await emit();
  if (!shuttingDown) interval = setInterval(() => void emit(), options.intervalMs);
}

void main().catch(error => {
  console.error("Simulator failed:", error);
  process.exitCode = 1;
});

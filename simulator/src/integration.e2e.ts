import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const brokerUrl = process.env.MQTT_URL ?? "mqtt://127.0.0.1:1883";

async function findFreePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolveClose, reject) => {
    server.close(error => error ? reject(error) : resolveClose());
  });
  return address.port;
}

async function waitFor<T>(description: string, probe: () => Promise<T | false>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await probe();
      if (result !== false) return result;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${String(lastError)}` : ""}`);
}

test("simulator publishes Protocol v1 scenarios to Mosquitto and backend REST/Socket.IO", async context => {
  const port = await findFreePort();
  const apiUrl = `http://127.0.0.1:${port}`;
  const backend = spawn(process.execPath, [resolve(projectRoot, "backend/dist/server.js")], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      BACKEND_HOST: "127.0.0.1",
      MQTT_URL: brokerUrl,
      DEVICE_OFFLINE_MS: "10000"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let backendLogs = "";
  backend.stdout.on("data", chunk => { backendLogs += chunk.toString(); });
  backend.stderr.on("data", chunk => { backendLogs += chunk.toString(); });

  let socket: WebSocket | undefined;
  context.after(async () => {
    socket?.close();
    if (backend.exitCode === null) {
      backend.kill("SIGTERM");
      await Promise.race([once(backend, "exit"), delay(6_000)]);
      if (backend.exitCode === null) backend.kill("SIGKILL");
    }
  });

  const health = await waitFor("backend MQTT connection", async () => {
    const response = await fetch(`${apiUrl}/api/health`);
    if (!response.ok) return false;
    const body = await response.json() as { mqtt: string };
    return body.mqtt === "connected" ? body : false;
  });
  assert.equal(health.mqtt, "connected", backendLogs);

  const realtimeEvents: Array<{ name: string; data: Record<string, unknown> }> = [];
  let connected = false;
  socket = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
  socket.addEventListener("message", event => {
    const frame = String(event.data);
    if (frame.startsWith("0")) socket?.send("40");
    else if (frame === "2") socket?.send("3");
    else if (frame.startsWith("40")) connected = true;
    else if (frame.startsWith("42")) {
      try {
        const [name, data] = JSON.parse(frame.slice(2)) as [string, Record<string, unknown>];
        realtimeEvents.push({ name, data });
      } catch {
        // Ignore non-JSON frames; connection and test assertions expose protocol failures.
      }
    }
  });
  await waitFor("Socket.IO connection and initial snapshot", async () => (
    connected && realtimeEvents.some(event => event.name === "system:snapshot")
  ));

  const scenarioDevice = `sim-sequence-${process.pid}`;
  const simulatorCli = resolve(projectRoot, "simulator/dist/cli.js");
  const sequenceRun = await execFile(process.execPath, [
    simulatorCli, "--mode", "scenario", "--scenario", "sequence",
    "--device-id", scenarioDevice, "--interval-ms", "250"
  ], { cwd: projectRoot, timeout: 30_000 });
  assert.match(sequenceRun.stdout, /source=simulated/);

  const sampleResponse = await waitFor("scenario samples in backend", async () => {
    const response = await fetch(`${apiUrl}/api/devices/${scenarioDevice}/samples?limit=100`);
    if (!response.ok) return false;
    const body = await response.json() as { samples: Array<{ source: string }> };
    return body.samples.length >= 5 ? body : false;
  });
  assert.ok(sampleResponse.samples.every(sample => sample.source === "simulated"));

  const alertResponse = await fetch(`${apiUrl}/api/alerts?limit=200`);
  assert.equal(alertResponse.status, 200);
  const { alerts } = await alertResponse.json() as {
    alerts: Array<{ deviceId: string; type: string }>;
  };
  const scenarioAlertTypes = new Set(alerts.filter(alert => alert.deviceId === scenarioDevice).map(alert => alert.type));
  assert.ok(scenarioAlertTypes.has("mq2"), "MQ-2 warning/danger alert should be stored");
  assert.ok(scenarioAlertTypes.has("temperature"), "temperature alert should be stored");
  assert.ok(scenarioAlertTypes.has("humidity"), "multi-alert scenario should include humidity");
  assert.ok(scenarioAlertTypes.has("device"), "disconnect status should create a device alert");

  await waitFor("sensor and device updates through Socket.IO", async () => (
    realtimeEvents.some(event => event.name === "sensor:update" && event.data.deviceId === scenarioDevice) &&
    realtimeEvents.some(event => event.name === "device:update" && event.data.deviceId === scenarioDevice)
  ));

  const continuousDevice = `sim-continuous-${process.pid}`;
  await execFile(process.execPath, [
    simulatorCli, "--mode", "continuous", "--device-id", continuousDevice,
    "--interval-ms", "300", "--temperature", "31", "--humidity", "60", "--mq2", "600", "--count", "3"
  ], { cwd: projectRoot, timeout: 30_000 });

  const continuousResponse = await waitFor("custom continuous data in backend", async () => {
    const response = await fetch(`${apiUrl}/api/devices/${continuousDevice}/samples?limit=10`);
    if (!response.ok) return false;
    const body = await response.json() as {
      samples: Array<{ source: string; temperatureC: number; humidityPercent: number; mq2Raw: number }>;
    };
    return body.samples.length === 3 ? body : false;
  });
  assert.ok(continuousResponse.samples.every(sample => sample.source === "simulated"));
  assert.ok(continuousResponse.samples.every(sample =>
    sample.temperatureC >= 30 && sample.humidityPercent >= 58 && sample.mq2Raw >= 588
  ));

  const finalHealthResponse = await fetch(`${apiUrl}/api/health`);
  assert.equal(finalHealthResponse.status, 200);
  const finalHealth = await finalHealthResponse.json() as { mqtt: string };
  assert.equal(finalHealth.mqtt, "connected");
});

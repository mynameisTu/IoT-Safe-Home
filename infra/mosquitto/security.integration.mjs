import assert from "node:assert/strict";
import { spawn, execFile as execFileCallback } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import mqtt from "mqtt";

const execFile = promisify(execFileCallback);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const temp = await mkdtemp(`${tmpdir()}/iot-safe-home-mqtt-security-`);
const container = `iot-safe-home-mqtt-security-${process.pid}`;
const backendPort = await freePort();
const mqttPort = await freePort();
const mqttTlsPort = await freePort();
const authFailurePort = await freePort();
const backendPassword = randomPassword();
const devicePassword = randomPassword();
const otherDevicePassword = randomPassword();
let backend;
let rejectedBackend;
let socket;

function randomPassword() {
  return randomBytes(24).toString("base64url");
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return address.port;
}

async function run(command, args, options = {}) {
  try {
    return await execFile(command, args, { cwd: root, ...options });
  } catch {
    throw new Error(`Security integration command failed: ${command}`);
  }
}

async function brokerClient(url, credentials = {}, ca) {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(url, {
      connectTimeout: 2500,
      reconnectPeriod: 0,
      clean: true,
      ...credentials,
      ...(ca ? { ca, rejectUnauthorized: true } : {})
    });
    client.on("error", () => {});
    const timer = setTimeout(() => {
      client.end(true);
      reject(new Error("MQTT connection timed out"));
    }, 4000);
    client.once("connect", () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once("error", () => {
      clearTimeout(timer);
      client.end(true);
      reject(new Error("MQTT connection rejected"));
    });
  });
}

async function expectConnectionFailure(url, credentials = {}, ca) {
  await assert.rejects(brokerClient(url, credentials, ca));
}

async function publish(client, topic, payload = "test") {
  return new Promise((resolvePublish, reject) => {
    client.publish(topic, payload, { qos: 1 }, error => error ? reject(error) : resolvePublish());
  });
}

async function waitFor(description, probe, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const result = await probe();
      if (result) return result;
    } catch {}
    await new Promise(resolveDelay => setTimeout(resolveDelay, 200));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function setup() {
  await run("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", `${temp}/server.key`, "-out", `${temp}/root-ca.crt`,
    "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=DNS:localhost",
    "-addext", "basicConstraints=critical,CA:TRUE"
  ]);
  const ca = await readFile(`${temp}/root-ca.crt`);
  const brokerConf = [
    "listener 1883",
    "listener 8883",
    "allow_anonymous false",
    "password_file /test/passwords",
    "acl_file /test/acl",
    "certfile /test/root-ca.crt",
    "keyfile /test/server.key",
    "tls_version tlsv1.2",
    "persistence false",
    "log_dest stdout",
    ""
  ].join("\n");
  await writeFile(`${temp}/mosquitto.conf`, brokerConf);
  await writeFile(`${temp}/acl`, await readFile(`${root}/infra/mosquitto/acl`));
  await run("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", `${temp}/wrong-ca.key`, "-out", `${temp}/wrong-ca.crt`,
    "-days", "1", "-subj", "/CN=wrong-test-ca"
  ]);
  await writeFile(`${temp}/backend-password`, backendPassword);
  await chmod(`${temp}/backend-password`, 0o600);
  await run("docker", [
    "run", "--rm", "-v", `${temp}:/test`,
    "--entrypoint", "mosquitto_passwd", "eclipse-mosquitto:2",
    "-b", "-c", "/test/passwords", "backend_ingest", backendPassword
  ]);
  await run("docker", [
    "run", "--rm", "-v", `${temp}:/test`,
    "--entrypoint", "mosquitto_passwd", "eclipse-mosquitto:2",
    "-b", "/test/passwords", "security-device", devicePassword
  ]);
  await run("docker", [
    "run", "--rm", "-v", `${temp}:/test`,
    "--entrypoint", "mosquitto_passwd", "eclipse-mosquitto:2",
    "-b", "/test/passwords", "other-device", otherDevicePassword
  ]);
  await run("docker", [
    "run", "-d", "--name", container,
    "-p", `127.0.0.1:${mqttPort}:1883`,
    "-p", `127.0.0.1:${mqttTlsPort}:8883`,
    "-v", `${temp}:/test:ro`,
    "-v", `${temp}/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro`,
    "eclipse-mosquitto:2"
  ]);
  return ca;
}

async function startBackend(ca) {
  backend = spawn(process.execPath, [resolve(root, "backend/dist/server.js")], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(backendPort),
      BACKEND_HOST: "127.0.0.1",
      DATA_STORE: "memory",
      MQTT_URL: `mqtts://localhost:${mqttTlsPort}`,
      MQTT_USERNAME: "backend_ingest",
      MQTT_PASSWORD_FILE: `${temp}/backend-password`,
      MQTT_CA_FILE: `${temp}/root-ca.crt`
    },
    stdio: "ignore"
  });
  return waitFor("backend MQTT TLS connection", async () => {
    if (backend.exitCode !== null) throw new Error("Backend exited during startup");
    const response = await fetch(`http://127.0.0.1:${backendPort}/api/health`);
    if (!response.ok) return false;
    const health = await response.json();
    return health.mqtt === "connected" ? health : false;
  });
}

async function verifyBackendAuthFailureIsRedacted() {
  const password = randomPassword();
  const passwordFile = `${temp}/rejected-backend-password`;
  await writeFile(passwordFile, password);
  await chmod(passwordFile, 0o600);
  let logs = "";
  const env = {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(authFailurePort),
    BACKEND_HOST: "127.0.0.1",
    DATA_STORE: "memory",
    MQTT_URL: `mqtts://localhost:${mqttTlsPort}`,
    MQTT_USERNAME: "backend_ingest",
    MQTT_PASSWORD: "",
    MQTT_PASSWORD_FILE: passwordFile,
    MQTT_CA_FILE: `${temp}/root-ca.crt`
  };
  rejectedBackend = spawn(process.execPath, [resolve(root, "backend/dist/server.js")], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  rejectedBackend.stdout.on("data", chunk => { logs += chunk.toString(); });
  rejectedBackend.stderr.on("data", chunk => { logs += chunk.toString(); });
  await waitFor("backend with invalid MQTT password to start", async () => {
    const response = await fetch(`http://127.0.0.1:${authFailurePort}/api/health`);
    return response.ok;
  });
  await new Promise(resolveDelay => setTimeout(resolveDelay, 2500));
  const response = await fetch(`http://127.0.0.1:${authFailurePort}/api/health`);
  assert.notEqual((await response.json()).mqtt, "connected");
  assert.equal(logs.includes(password), false, "backend logs must not contain the MQTT password");
  await stopProcess(rejectedBackend);
  rejectedBackend = undefined;
}

async function stopProcess(processHandle) {
  if (!processHandle || processHandle.exitCode !== null) return;
  const exit = once(processHandle, "exit");
  processHandle.kill("SIGTERM");
  let timeout;
  await Promise.race([exit, new Promise(resolveDelay => { timeout = setTimeout(resolveDelay, 5000); })]);
  clearTimeout(timeout);
  if (processHandle.exitCode === null) {
    const killed = once(processHandle, "exit");
    processHandle.kill("SIGKILL");
    await killed;
  }
}

async function waitForSocketSnapshot() {
  socket = new WebSocket(`ws://127.0.0.1:${backendPort}/socket.io/?EIO=4&transport=websocket`);
  let snapshotReceived = false;
  const events = [];
  socket.addEventListener("message", event => {
    const frame = String(event.data);
    if (frame.startsWith("0")) socket.send("40");
    else if (frame === "2") socket.send("3");
    else if (frame.startsWith("42")) {
      try {
        const [name, data] = JSON.parse(frame.slice(2));
        if (name === "system:snapshot") snapshotReceived = true;
        if (name === "sensor:update" && data.deviceId === "security-device") events.push(name);
      } catch {}
    }
  });
  await waitFor("Socket.IO initial snapshot", () => snapshotReceived);
  return events;
}

let ca;
try {
  ca = await setup();
  await waitFor("broker readiness", async () => {
    try {
      const client = await brokerClient(`mqtt://127.0.0.1:${mqttPort}`, {
        username: "backend_ingest",
        password: backendPassword
      });
      client.end(true);
      return true;
    } catch {
      return false;
    }
  });

  await expectConnectionFailure(`mqtt://127.0.0.1:${mqttPort}`);
  await expectConnectionFailure(`mqtt://127.0.0.1:${mqttPort}`, {
    username: "security-device",
    password: "incorrect-test-password"
  });

  const backendClient = await brokerClient(`mqtt://127.0.0.1:${mqttPort}`, {
    username: "backend_ingest",
    password: backendPassword
  });
  const backendMessage = new Promise((resolveMessage, reject) => {
    const timeout = setTimeout(() => reject(new Error("Backend ACL subscription timed out")), 3000);
    backendClient.once("message", (topic, payload) => {
      clearTimeout(timeout);
      resolveMessage({ topic, payload: payload.toString() });
    });
  });
  await new Promise((resolveSubscribe, reject) => backendClient.subscribe("iot-safe-home/sensors/+/data", error => error ? reject(error) : resolveSubscribe()));

  const device = await brokerClient(`mqtt://127.0.0.1:${mqttPort}`, {
    username: "security-device",
    password: devicePassword
  });
  await publish(device, "iot-safe-home/sensors/security-device/data", "authorized");
  const observed = await backendMessage;
  assert.equal(observed.topic, "iot-safe-home/sensors/security-device/data");
  assert.equal(observed.payload, "authorized");

  let leakedToDevice = false;
  device.on("message", () => { leakedToDevice = true; });
  await new Promise((resolveSubscribe, reject) => device.subscribe(
    "iot-safe-home/sensors/+/data",
    error => error ? reject(error) : resolveSubscribe()
  ));
  const otherDevice = await brokerClient(`mqtt://127.0.0.1:${mqttPort}`, {
    username: "other-device",
    password: otherDevicePassword
  });
  await publish(otherDevice, "iot-safe-home/sensors/other-device/data", "private-to-other-device");
  await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
  assert.equal(leakedToDevice, false, "device must not receive another device's telemetry");
  otherDevice.end(true);
  await publish(device, "iot-safe-home/sensors/other-device/data", "unauthorized").catch(() => undefined);
  const foreignDeviceMessage = new Promise(resolveMessage => {
    backendClient.once("message", () => resolveMessage(true));
    setTimeout(() => resolveMessage(false), 500);
  });
  assert.equal(await foreignDeviceMessage, false, "device must not publish to another device's topic");
  device.end(true);
  backendClient.end(true);

  const trustedTlsClient = await brokerClient(`mqtts://localhost:${mqttTlsPort}`, {
    username: "security-device",
    password: devicePassword
  }, ca);
  trustedTlsClient.end(true);
  await expectConnectionFailure(`mqtts://127.0.0.1:${mqttTlsPort}`, {
    username: "security-device",
    password: devicePassword
  }, ca);
  await expectConnectionFailure(`mqtts://localhost:${mqttTlsPort}`, {
    username: "security-device",
    password: devicePassword
  }, await readFile(`${temp}/wrong-ca.crt`));

  await verifyBackendAuthFailureIsRedacted();
  await startBackend(ca);
  const realtimeEvents = await waitForSocketSnapshot();
  const simulatorRun = await run(process.execPath, [
    resolve(root, "simulator/dist/cli.js"),
    "--mode", "scenario",
    "--scenario", "normal",
    "--device-id", "security-device"
  ], {
    timeout: 15_000,
    env: {
      ...process.env,
      MQTT_URL: `mqtts://localhost:${mqttTlsPort}`,
      MQTT_USERNAME: "security-device",
      MQTT_PASSWORD: devicePassword,
      MQTT_PASSWORD_FILE: "",
      MQTT_URL: `mqtts://localhost:${mqttTlsPort}`,
      MQTT_CA_FILE: `${temp}/root-ca.crt`
    }
  });
  const simulatorSamples = await waitFor("secure simulator data in backend", async () => {
    const response = await fetch(`http://127.0.0.1:${backendPort}/api/devices/security-device/samples?limit=10`);
    if (!response.ok) return false;
    const body = await response.json();
    return body.samples.length > 0 ? body.samples : false;
  }).catch(() => {
    throw new Error(`Secure simulator did not reach backend; API/telemetry status: ${simulatorRun.stdout.replace(/[\r\n]+/g, " ").slice(0, 500)}`);
  });
  assert.ok(simulatorSamples.length > 0);
  await waitFor("secure simulator realtime event", () => realtimeEvents.includes("sensor:update"));

  await run("docker", ["stop", container]);
  await waitFor("backend to report the broker outage", async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${backendPort}/api/health`);
      return response.ok && (await response.json()).mqtt !== "connected";
    } catch {
      return false;
    }
  });
  await run("docker", ["start", container]);
  await waitFor("backend secure reconnect", async () => {
    const response = await fetch(`http://127.0.0.1:${backendPort}/api/health`);
    return response.ok && (await response.json()).mqtt === "connected";
  });

  console.log("MQTT security integration passed: auth, anonymous denial, ACL isolation, TLS CA/hostname validation, backend connection and reconnect.");
} finally {
  socket?.close();
  await stopProcess(rejectedBackend);
  await stopProcess(backend);
  await run("docker", ["rm", "-f", container]).catch(() => undefined);
  await rm(temp, { recursive: true, force: true });
}

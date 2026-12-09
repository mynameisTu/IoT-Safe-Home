import { createServer } from "node:http";
import { Server as SocketServer } from "socket.io";
import { attachRealtime, createApp } from "./app.js";
import { corsOrigins, loadConfig } from "./config.js";
import { MqttService } from "./mqtt-service.js";
import { PersistenceWriter } from "./persistence-writer.js";
import { createRepository } from "./repository-factory.js";
import { DeviceStore } from "./store.js";

const config = loadConfig();
const store = new DeviceStore(config);
const repository = createRepository(config);
const persistence = new PersistenceWriter(store, repository, config.PERSISTENCE_OUTBOX_PATH);
const mqttService = new MqttService(config, store);
const app = createApp(config, store, mqttService, repository, persistence);
const httpServer = createServer(app);
const io = new SocketServer(httpServer, {
  cors: { origin: corsOrigins(config) }
});

attachRealtime(io, store, mqttService, repository, persistence);
persistence.start();
void persistence.checkConnection();
mqttService.connect();

httpServer.listen(config.PORT, config.BACKEND_HOST, () => {
  console.info(`IoT Safe Home API listening on http://${config.BACKEND_HOST}:${config.PORT}`);
});

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.info(`Received ${signal}; shutting down`);
  const forceExit = setTimeout(() => process.exit(1), 5_000);
  forceExit.unref();
  io.close(() => {
    void mqttService.close().then(() => persistence.flush(5_000)).then(() => {
      clearTimeout(forceExit);
      process.exit(0);
    }).catch((error: unknown) => {
      console.error("Failed to close MQTT client cleanly:", error);
      process.exit(1);
    });
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

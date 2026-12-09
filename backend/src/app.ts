import cors from "cors";
import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type { Server as SocketServer } from "socket.io";
import { corsOrigins, type AppConfig } from "./config.js";
import type { MqttConnectionState } from "./mqtt-service.js";
import { RepositoryError, type DataRepository } from "./repository.js";
import type { PersistenceWriter } from "./persistence-writer.js";
import { DeviceStore } from "./store.js";

export function createApp(
  config: AppConfig,
  store: DeviceStore,
  mqttService: Pick<{ getConnectionState: () => MqttConnectionState }, "getConnectionState">,
  repository: DataRepository,
  persistence: PersistenceWriter
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors({ origin: corsOrigins(config) }));
  app.use(express.json({ limit: "16kb" }));

  app.get("/api/health", asyncRoute(async (_request, response) => {
    const persistenceStatus = await persistence.checkConnection();
    response.json({
      status: persistenceStatus.state === "ready" ? "ok" : "degraded",
      mqtt: mqttService.getConnectionState(),
      persistence: persistenceStatus,
      timestamp: new Date().toISOString()
    });
  }));

  app.get("/api/devices", asyncRoute(async (_request, response) => {
    response.json({ devices: await repository.listDevices() });
  }));

  app.get("/api/devices/:deviceId", asyncRoute(async (request, response) => {
    const deviceId = singleParam(request.params.deviceId);
    if (!deviceId) return response.status(400).json({ error: "invalid_device_id" });
    const device = await repository.getDevice(deviceId);
    if (!device) return response.status(404).json({ error: "device_not_found" });
    return response.json({ device });
  }));

  app.get("/api/devices/:deviceId/samples", asyncRoute(async (request, response) => {
    const limit = parseLimit(request.query.limit);
    if (limit === null) return response.status(400).json({ error: "invalid_limit" });
    const deviceId = singleParam(request.params.deviceId);
    if (!deviceId) return response.status(400).json({ error: "invalid_device_id" });
    return response.json({
      deviceId,
      samples: await repository.listReadings(deviceId, limit)
    });
  }));

  app.get("/api/alerts", asyncRoute(async (request, response) => {
    const limit = parseLimit(request.query.limit);
    if (limit === null) return response.status(400).json({ error: "invalid_limit" });
    return response.json({ alerts: await repository.listAlerts(limit) });
  }));

  app.use((_request, response) => response.status(404).json({ error: "not_found" }));

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof SyntaxError && "body" in error) {
      response.status(400).json({ error: "invalid_json" });
      return;
    }
    if (error instanceof RepositoryError) {
      console.error("Database request failed:", error.message);
      response.status(503).json({ error: "database_unavailable" });
      return;
    }
    console.error("HTTP request failed:", error);
    response.status(500).json({ error: "internal_server_error" });
  };
  app.use(errorHandler);

  return app;
}

export function attachRealtime(
  io: SocketServer,
  store: DeviceStore,
  mqttService: Pick<{ getConnectionState: () => MqttConnectionState }, "getConnectionState">,
  repository: DataRepository,
  persistence: PersistenceWriter
): void {
  store.on("sensor:update", (event) => io.emit("sensor:update", event.device));
  store.on("device:update", (event) => io.emit("device:update", event.device));
  store.on("device:heartbeat", event => io.emit("device:update", event.device));
  store.on("alert:new", (event) => io.emit("alert:new", event.alert));
  store.on("mqtt:status", (event) => io.emit("mqtt:status", event));
  persistence.on("status", status => io.emit("persistence:status", status));
  io.on("connection", socket => {
    void repository.snapshot().then(snapshot => {
      socket.emit("system:snapshot", {
        ...snapshot,
        mqtt: mqttService.getConnectionState(),
        persistence: persistence.getStatus()
      });
    }).catch(error => {
      console.error("Could not load realtime snapshot:", error);
      socket.emit("system:error", { error: "snapshot_unavailable" });
    });
  });
}

function asyncRoute(handler: (request: Request, response: Response, next: NextFunction) => Promise<unknown>): RequestHandler {
  return (request, response, next) => {
    void handler(request, response, next).catch(next);
  };
}

function parseLimit(value: unknown): number | null {
  if (value === undefined) return 50;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const limit = Number(value);
  return limit >= 1 && limit <= 500 ? limit : null;
}

function singleParam(value: string | string[] | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

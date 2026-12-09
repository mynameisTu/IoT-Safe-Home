import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { EventEmitter } from "node:events";
import { z } from "zod";
import { sensorDataSchema } from "./protocol.js";
import type { DeviceStore } from "./store.js";
import type { Alert, DeviceRecord } from "./store.js";
import type { DataRepository, DeviceEventRecord, PersistedReading } from "./repository.js";

export type PersistenceState = "ready" | "degraded";

const deviceSchema = z.object({
  deviceId: z.string(),
  source: z.enum(["real", "simulated"]),
  connection: z.enum(["online", "offline"]),
  lastSeenAt: z.string(),
  latest: sensorDataSchema.nullable(),
  severity: z.enum(["normal", "warning", "danger"])
});

const alertSchema = z.object({
  id: z.string(),
  deviceId: z.string(),
  type: z.enum(["mq2", "temperature", "humidity", "device"]),
  severity: z.enum(["warning", "danger"]),
  message: z.string(),
  timestamp: z.string(),
  source: z.enum(["real", "simulated"])
});

const operationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), device: deviceSchema }),
  z.object({ kind: z.literal("reading"), device: deviceSchema, reading: z.object({
    data: sensorDataSchema,
    severity: z.enum(["normal", "warning", "danger"]),
    receivedAt: z.string()
  }) }),
  z.object({ kind: z.literal("alert"), device: deviceSchema.optional(), alert: alertSchema }),
  z.object({ kind: z.literal("device-event"), device: deviceSchema, event: z.object({
    id: z.string(),
    deviceId: z.string(),
    connection: z.enum(["online", "offline"]),
    source: z.enum(["real", "simulated"]),
    occurredAt: z.string()
  }) })
]);

const pendingWriteSchema = z.object({
  id: z.string().uuid(),
  operation: operationSchema
});

type PersistedOperation = z.infer<typeof operationSchema>;
interface PendingWrite {
  id: string;
  operation: PersistedOperation;
  attempts: number;
}

export class PersistenceWriter extends EventEmitter {
  private readonly queue: PendingWrite[];
  private running = false;
  private started = false;
  private state: PersistenceState = "ready";
  private readonly outboxPath: string | null;

  constructor(
    private readonly store: DeviceStore,
    private readonly repository: DataRepository,
    outboxPath = ".data/persistence-outbox.jsonl"
  ) {
    super();
    this.outboxPath = repository.mode === "supabase" ? resolve(outboxPath) : null;
    this.queue = this.outboxPath ? this.loadOutbox(this.outboxPath) : [];
  }

  getStatus(): { mode: DataRepository["mode"]; state: PersistenceState; pending: number } {
    return { mode: this.repository.mode, state: this.state, pending: this.queue.length };
  }

  async checkConnection(): Promise<ReturnType<PersistenceWriter["getStatus"]>> {
    try {
      await this.repository.checkConnection();
      if (this.queue.length === 0 && !this.running) this.setState("ready");
    } catch (error) {
      this.setState("degraded");
      console.error("Database health check failed:", error);
    }
    return this.getStatus();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.store.on("device:update", ({ device }: { device: DeviceRecord }) => {
      const event: DeviceEventRecord = {
        id: createHash("sha256")
          .update(`${device.deviceId}|${device.connection}|${device.lastSeenAt}`)
          .digest("hex"),
        deviceId: device.deviceId,
        connection: device.connection,
        source: device.source,
        occurredAt: device.lastSeenAt
      };
      this.enqueue({
        kind: "device-event",
        device,
        event
      });
    });
    this.store.on("device:heartbeat", ({ device }: { device: DeviceRecord }) => {
      this.enqueue({ kind: "device", device });
    });
    this.store.on("sensor:update", ({ device }: { device: DeviceRecord }) => {
      if (!device.latest) return;
      const reading: PersistedReading = {
        data: device.latest,
        severity: device.severity,
        receivedAt: device.lastSeenAt
      };
      this.enqueue({ kind: "reading", device, reading });
    });
    this.store.on("alert:new", ({ alert }: { alert: Alert }) => {
      this.enqueue({
        kind: "alert",
        device: this.store.getDevice(alert.deviceId),
        alert
      });
    });
    void this.processQueue();
  }

  async flush(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.queue.length > 0 || this.running) {
      if (Date.now() >= deadline) {
        throw new Error(`Timed out flushing database writes; ${this.getStatus().pending} pending`);
      }
      await new Promise(resolveWait => setTimeout(resolveWait, 50));
    }
  }

  private enqueue(operation: PersistedOperation): void {
    const pending: PendingWrite = { id: randomUUID(), operation, attempts: 0 };
    try {
      this.appendOutbox(pending);
    } catch (error) {
      this.setState("degraded");
      console.error("Could not durably append database operation to outbox:", error);
    }
    this.queue.push(pending);
    void this.processQueue();
  }

  private async processQueue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const pending = this.queue[0];
        if (!pending) continue;
        try {
          await this.persistOperation(pending.operation);
          this.compactOutbox(this.queue.slice(1));
          this.queue.shift();
          this.setState("ready");
        } catch (error) {
          pending.attempts += 1;
          this.setState("degraded");
          const delayMs = Math.min(30_000, 500 * 2 ** Math.min(pending.attempts - 1, 6));
          console.error(`Database write failed (${pending.operation.kind}); retry ${pending.attempts} in ${delayMs}ms:`, error);
          await new Promise(resolveWait => setTimeout(resolveWait, delayMs));
        }
      }
    } finally {
      this.running = false;
      if (this.queue.length > 0) void this.processQueue();
    }
  }

  private async persistOperation(operation: PersistedOperation): Promise<void> {
    switch (operation.kind) {
      case "device":
        await this.repository.saveDevice(operation.device);
        break;
      case "device-event":
        await this.repository.saveDevice(operation.device);
        await this.repository.saveDeviceEvent(operation.event);
        break;
      case "reading":
        await this.repository.saveDevice(operation.device);
        await this.repository.saveReading(operation.reading);
        break;
      case "alert":
        if (operation.device) await this.repository.saveDevice(operation.device);
        await this.repository.saveAlert(operation.alert);
        break;
    }
  }

  private loadOutbox(path: string): PendingWrite[] {
    if (!existsSync(path)) return [];
    const lines = readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean);
    return lines.map((line, index) => {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid persistence outbox JSON on line ${index + 1}`, { cause: error });
      }
      const parsed = pendingWriteSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`Invalid persistence outbox entry on line ${index + 1}: ${parsed.error.message}`);
      }
      return { ...parsed.data, attempts: 0 };
    });
  }

  private appendOutbox(pending: PendingWrite): void {
    if (!this.outboxPath) return;
    mkdirSync(dirname(this.outboxPath), { recursive: true });
    const descriptor = openSync(this.outboxPath, "a", 0o600);
    try {
      appendFileSync(descriptor, `${JSON.stringify({ id: pending.id, operation: pending.operation })}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  }

  private compactOutbox(pending: PendingWrite[]): void {
    if (!this.outboxPath) return;
    if (pending.length === 0) {
      if (existsSync(this.outboxPath)) unlinkSync(this.outboxPath);
      return;
    }
    const temporaryPath = `${this.outboxPath}.tmp`;
    const serialized = `${pending.map(({ id, operation }) => JSON.stringify({ id, operation })).join("\n")}\n`;
    writeFileSync(temporaryPath, serialized, { mode: 0o600 });
    const descriptor = openSync(temporaryPath, "r");
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporaryPath, this.outboxPath);
  }

  private setState(state: PersistenceState): void {
    if (state === this.state) return;
    this.state = state;
    this.emit("status", this.getStatus());
  }
}

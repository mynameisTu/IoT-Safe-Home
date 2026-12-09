import { z } from "zod";

const isoTimestamp = z.string().datetime({ offset: true });

export const sensorDataSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  timestamp: isoTimestamp,
  source: z.enum(["real", "simulated"]),
  temperatureC: z.number().finite().min(-20).max(100),
  humidityPercent: z.number().finite().min(0).max(100),
  mq2Raw: z.number().int().min(0).max(1023),
  mq2Percent: z.number().finite().min(0).max(100)
}).strict();

export const deviceStatusSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  timestamp: isoTimestamp,
  state: z.enum(["online", "offline"]),
  source: z.enum(["real", "simulated"])
}).strict();

export type SensorData = z.infer<typeof sensorDataSchema>;
export type DeviceStatusMessage = z.infer<typeof deviceStatusSchema>;

export const mqttTopics = {
  sensorData: (deviceId: string) => `iot-safe-home/sensors/${deviceId}/data`,
  deviceStatus: (deviceId: string) => `iot-safe-home/devices/${deviceId}/status`,
  sensorSubscription: "iot-safe-home/sensors/+/data",
  statusSubscription: "iot-safe-home/devices/+/status"
} as const;

export function deviceIdFromTopic(topic: string, kind: "sensors" | "devices"): string | null {
  const suffix = kind === "sensors" ? "data" : "status";
  const match = topic.match(new RegExp(`^iot-safe-home/${kind}/([A-Za-z0-9_-]+)/${suffix}$`));
  return match?.[1] ?? null;
}

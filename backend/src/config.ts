import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const projectEnvPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../.env");
dotenv.config({ path: projectEnvPath });

const optionalUrl = z.preprocess(
  value => value === "" ? undefined : value,
  z.string().url().optional()
);
const optionalSecret = z.preprocess(
  value => value === "" ? undefined : value,
  z.string().min(1).optional()
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  BACKEND_HOST: z.string().default("0.0.0.0"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  MQTT_URL: z.string().url().default("mqtt://localhost:1883"),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  MQTT_PASSWORD_FILE: z.string().min(1).optional(),
  MQTT_CA_FILE: z.string().min(1).optional(),
  DATA_STORE: z.enum(["memory", "supabase"]).default("memory"),
  SUPABASE_URL: optionalUrl,
  SUPABASE_SERVICE_ROLE_KEY: optionalSecret,
  DATABASE_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  PERSISTENCE_OUTBOX_PATH: z.string().min(1).default(".data/persistence-outbox.jsonl"),
  DEVICE_OFFLINE_MS: z.coerce.number().int().min(5000).default(60000),
  MQ2_WARNING_THRESHOLD: z.coerce.number().min(0).max(1023).default(700),
  MQ2_DANGER_THRESHOLD: z.coerce.number().min(0).max(1023).default(850),
  TEMPERATURE_WARNING_C: z.coerce.number().min(-20).max(100).default(40),
  TEMPERATURE_DANGER_C: z.coerce.number().min(-20).max(100).default(45),
  HUMIDITY_WARNING_PERCENT: z.coerce.number().min(0).max(100).default(80),
  HUMIDITY_DANGER_PERCENT: z.coerce.number().min(0).max(100).default(90)
}).superRefine((config, context) => {
  const hasPassword = Boolean(config.MQTT_PASSWORD);
  const hasPasswordFile = Boolean(config.MQTT_PASSWORD_FILE);
  if (hasPassword && hasPasswordFile) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["MQTT_PASSWORD_FILE"], message: "Set MQTT_PASSWORD or MQTT_PASSWORD_FILE, not both" });
  }
  if ((hasPassword || hasPasswordFile) !== Boolean(config.MQTT_USERNAME)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["MQTT_USERNAME"],
      message: "MQTT username and password must be configured together"
    });
  }
  try {
    const brokerUrl = new URL(config.MQTT_URL);
    if (brokerUrl.username || brokerUrl.password) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["MQTT_URL"], message: "Credentials must use MQTT_USERNAME and MQTT_PASSWORD(_FILE)" });
    }
    if (config.NODE_ENV === "production" && brokerUrl.protocol !== "mqtts:") {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["MQTT_URL"], message: "Production MQTT connections must use mqtts://" });
    }
  } catch {
    // URL format is reported by the base schema.
  }
  if (config.NODE_ENV === "production" &&
      (!config.MQTT_USERNAME || (!config.MQTT_PASSWORD && !config.MQTT_PASSWORD_FILE))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["MQTT_USERNAME"], message: "Production MQTT authentication is required" });
  }
  if (config.DATA_STORE === "supabase") {
    if (!config.SUPABASE_URL) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["SUPABASE_URL"], message: "Required when DATA_STORE=supabase" });
    }
    if (!config.SUPABASE_SERVICE_ROLE_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SUPABASE_SERVICE_ROLE_KEY"],
        message: "Required when DATA_STORE=supabase"
      });
    }
  }
  for (const [warning, danger] of [
    ["MQ2_WARNING_THRESHOLD", "MQ2_DANGER_THRESHOLD"],
    ["TEMPERATURE_WARNING_C", "TEMPERATURE_DANGER_C"],
    ["HUMIDITY_WARNING_PERCENT", "HUMIDITY_DANGER_PERCENT"]
  ] as const) {
    if (config[warning] >= config[danger]) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [danger],
        message: `${danger} must be greater than ${warning}`
      });
    }
  }
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}

export function corsOrigins(config: AppConfig): string[] {
  return config.CORS_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean);
}

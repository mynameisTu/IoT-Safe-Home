# IoT Safe Home

A cross-platform, educational IoT system for experimental gas/smoke, temperature, humidity monitoring and local/remote alerts.

> This project is for research and learning only. It is not a replacement for certified fire, smoke, or gas safety equipment.

## Project status

Phases 1–4 are implemented and the G4 schema has been applied and exercised against the configured Supabase project. G5.1 MQTT authentication/ACL/TLS software checks and G5.2 firmware safety logic are implemented and covered by local broker/native tests. Production certificates/network access and physical sensor/electrical validation remain pending; ESP8266 BearSSL uses a synchronous MQTT client with a potentially blocking TLS handshake. The React dashboard shows devices, sensor trends, service health, alerts, and realtime updates; the PWA caches its shell and static assets, never API data. Foreground browser notifications are opt-in. This prototype is not certified safety equipment.

## Planned structure

```text
backend/        Express, MQTT, Socket.IO and Supabase integration
packages/protocol/ Shared runtime schema, TypeScript types and MQTT topics
frontend/       React TypeScript PWA dashboard
simulator/      Protocol-compatible sensor scenario generator
firmware/       ESP8266 PlatformIO/Arduino firmware
database/       PostgreSQL migrations and schema documentation
docs/           Architecture, protocol, wiring and operating guides
infra/mosquitto/ Local Mosquitto broker configuration
```

## Technology

- Firmware: C++, Arduino Framework, PlatformIO, ESP8266
- Backend: Node.js, Express, TypeScript, MQTT.js, Socket.IO
- Database: Supabase/PostgreSQL
- Frontend: React, TypeScript, Vite, PWA
- Infrastructure: Docker Compose, Eclipse Mosquitto

## Required tools

### macOS

- Node.js 20 LTS or newer and npm 10 or newer
- Docker Desktop
- Git
- PlatformIO Core or PlatformIO IDE (only required for firmware stage)

### Windows

- Node.js 20 LTS or newer and npm 10 or newer
- Docker Desktop with WSL2
- Git
- PlatformIO Core or PlatformIO IDE (only required for firmware stage)

Verify local tooling:

```bash
node --version
npm --version
docker --version
```

## Initial setup

1. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

   Windows PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Fill in service credentials only when the corresponding stage is configured.
3. Never place a Supabase service-role key or other secret in frontend code or `VITE_*` variables.

## Development

Provision the backend and simulator accounts first. Use an account named exactly like each device ID for simulator/firmware publishers:

```bash
bash infra/mosquitto/provision-dev-user.sh backend_ingest
bash infra/mosquitto/provision-dev-user.sh safe-home-simulator
docker compose up -d mosquitto
npm install
npm run build
npm run dev
```

In another terminal, start the dashboard:

```bash
npm run dev --workspace=@iot-safe-home/frontend
```

Open `http://127.0.0.1:5173`. Vite proxies `/api` and `/socket.io` to the backend on port 3001. The dashboard uses only backend APIs and contains no Supabase credentials. Browser notifications require an explicit permission grant and are delivered while the dashboard is open.

The API runs at `http://localhost:3001` by default. Available endpoints:

- `GET /api/health` — HTTP and MQTT connection state
- `GET /api/devices` and `GET /api/devices/:deviceId` — device state and latest sample
- `GET /api/devices/:deviceId/samples?limit=100` — recent samples (maximum 500)
- `GET /api/alerts?limit=50` — recent state-transition alerts (maximum 500)

The local broker is bound to loopback, requires authentication, and applies per-device topic ACLs. It uses plaintext only for local development and must not be exposed to a network. See [docs/mqtt-security.md](docs/mqtt-security.md) for user provisioning and the separate TLS-only production Compose configuration. Device command publishing is intentionally not exposed.

For simulator runs against this broker, provide that simulator device's password via `MQTT_USERNAME`, `MQTT_PASSWORD` or `MQTT_PASSWORD_FILE`; credentials are never accepted in the broker URL. For TLS brokers, use `mqtts://` and set `MQTT_CA_FILE` to the trusted CA certificate. Backend production mode rejects plaintext MQTT.

### Containerized local stack

The Compose stack runs Mosquitto, the backend, and the dashboard. It binds the dashboard and API to host loopback only; the broker is also loopback-bound, authenticated, and ACL-restricted. Compose reads the root `.env` for interpolation, but secrets are excluded from Docker build contexts and are passed only to the backend container as local file-backed secrets.

```bash
bash infra/mosquitto/provision-dev-user.sh backend_ingest
bash infra/mosquitto/provision-dev-user.sh safe-home-simulator
docker compose up --build
```

Open `http://127.0.0.1:8080`. The backend defaults to in-memory storage unless `DATA_STORE=supabase` and its server-only Supabase settings are present in `.env`. The backend outbox is held in a named local volume. This is development configuration: MQTT is plaintext (but authenticated) and loopback-only. Do not expose these ports to an untrusted network.

Socket.IO broadcasts `system:snapshot` on connect and the `sensor:update`, `device:update`, `alert:new`, and `mqtt:status` events.

Run backend checks:

```bash
npm run build --workspace=@iot-safe-home/backend
npm test --workspace=@iot-safe-home/backend
```

### Shared MQTT protocol v1

Sensor JSON payload published to `iot-safe-home/sensors/<deviceId>/data`:

```json
{
  "schemaVersion": 1,
  "deviceId": "safe-home-01",
  "timestamp": "2026-12-08T14:56:52.123Z",
  "source": "simulated",
  "temperatureC": 28.4,
  "humidityPercent": 55.2,
  "mq2Raw": 420,
  "mq2Percent": 41.0
}
```

`source` is required and must be either `simulated` or `real`. Timestamps are ISO 8601. The backend validates finite/ranged values, strict field names and that the payload `deviceId` matches its MQTT topic.

Device heartbeat/last-will JSON payload uses `iot-safe-home/devices/<deviceId>/status`:

```json
{
  "schemaVersion": 1,
  "deviceId": "safe-home-01",
  "timestamp": "2026-12-08T14:56:52.123Z",
  "state": "online",
  "source": "simulated"
}
```

The backend also marks a device offline when no valid telemetry arrives before `DEVICE_OFFLINE_MS`. The simulator and firmware must publish this exact versioned contract.

## Database and Supabase (Phase 4)

The backend supports `DATA_STORE=memory` (default, volatile) and `DATA_STORE=supabase` (persistent). The in-memory implementation remains usable without Supabase credentials. API reads use the configured repository; Supabase mode therefore returns persisted device/sample/alert data after a backend restart.

1. Create a Supabase project and open **SQL Editor**.
2. Run `database/migrations/202612080001_initial_schema.sql`. The migration uses `IF NOT EXISTS`, idempotent indexes, and `CREATE OR REPLACE VIEW`; it is designed to be safely re-run. It grants the backend `service_role` only the SELECT/INSERT/UPDATE table operations it uses, read access to the view, and access to the generated reading identity sequence.
3. Configure the project-root `.env` (loaded by the backend only):

   ```dotenv
   DATA_STORE=supabase
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=<server-only-secret-key>
   DATABASE_TIMEOUT_MS=5000
   ```

4. Restart the backend. `GET /api/health` reports `persistence.mode`, `persistence.state`, and pending writes.

**Keep the Supabase secret/service-role key only in the backend environment.** Current `sb_secret_...` keys and legacy service-role keys are accepted by the Supabase client. Never use the key in React, Vite `VITE_*` variables, source control, screenshots, or client-side requests. Row Level Security is enabled for all tables and there are no policies or table grants for `anon`/`authenticated`; server access uses only the service role. Rotate the key immediately if it is exposed.

The schema stores current device state, telemetry (`unique(device_id, recorded_at)`), alerts with deterministic IDs, and online/offline transitions. Duplicate sensor deliveries and alert/event writes are idempotent. Database requests use `DATABASE_TIMEOUT_MS`; failed writes are recorded in a local durable outbox and retried with visible degraded health/logging instead of silently switching backends. In-memory mode is volatile and only bounds its local history. Configure `PERSISTENCE_OUTBOX_PATH` if the default `.data/persistence-outbox.jsonl` path is not suitable; keep this file private and out of version control.

The outbox depends on writable local disk. If appending to it fails, persistence health is marked degraded and the backend logs the failure; a forced process termination before a successful database write can still lose that operation.

Run repository and migration-contract tests along with the full suites:

```bash
npm test
npm run build
npm audit
```

The G4 migration, backend CRUD/deduplication, outbox replay, MQTT simulator ingestion, REST/Socket.IO reads, and persistence after backend restart have been verified against the configured Supabase project. See [docs/database.md](docs/database.md) for schema and persistence details.

## Simulator (macOS)

The simulator publishes Protocol v1 messages using the same shared schema as the backend. Every simulated reading and heartbeat has `source: "simulated"`; it cannot impersonate hardware data.

1. Start Mosquitto and build the workspaces (after provisioning its accounts above):

   ```bash
   docker-compose up -d mosquitto
   npm install
   npm run build
   ```

2. In one terminal, start the backend with `npm run dev`.
3. In another terminal, run one or more simulator examples:

   ```bash
   # Run the normal, alarm, disconnect and reconnect sequence
   npm run dev --workspace=@iot-safe-home/simulator -- --mode scenario --scenario sequence

   # Continuously publish changing simulated readings until Ctrl+C
   npm run dev --workspace=@iot-safe-home/simulator -- --mode continuous --device-id living-room-sim --interval-ms 2000 --temperature 25 --humidity 50 --mq2 400

   # Exercise one scenario at a time
   npm run dev --workspace=@iot-safe-home/simulator -- --scenario mq2-high --device-id mq2-test
   npm run dev --workspace=@iot-safe-home/simulator -- --scenario temperature-high
   npm run dev --workspace=@iot-safe-home/simulator -- --scenario multi-alert
   npm run dev --workspace=@iot-safe-home/simulator -- --scenario disconnect
   npm run dev --workspace=@iot-safe-home/simulator -- --scenario reconnect
   ```

   Continuous mode can also be bounded for testing with `--count 5`. Use `--help` to see CLI options. Supported values for `--mode` are `continuous` and `scenario`; scenario names are `normal`, `mq2-high`, `temperature-high`, `multi-alert`, `disconnect`, `reconnect`, and `sequence`.

The initial alarm scenario values are test inputs, not certified safety thresholds. The simulator sends no real sensor readings or actuator commands. MQTT availability and reconnect behavior are shown in backend health/realtime events.

Run simulator tests with:

```bash
npm test --workspace=@iot-safe-home/simulator
```

## Firmware build (hardware not yet validated)

The PlatformIO target is `nodemcuv2`. Copy `firmware/include/secrets.example.h` to the ignored `firmware/include/secrets.h`, then set local Wi-Fi credentials, a unique MQTT device username/password, and the broker host. Do not commit `secrets.h`. MQTT over TLS requires `MQTT_TLS_ENABLED=1` and a trusted root CA in ignored `firmware/include/broker_ca.h`; never disable verification to work around certificate errors. Build with:

```bash
pio run -d firmware
```

The firmware publishes the shared Protocol v1 JSON with `source: "real"` after NTP time is available. Local threshold alarm outputs continue to operate without Wi-Fi/MQTT; sensor error is indicated locally and does not alter Protocol v1. Pin assignments, MQ-2 analog range, DHT11 wiring, and LED/buzzer driver circuitry must be checked against the exact board and module before powering hardware. See [docs/firmware-hardening.md](docs/firmware-hardening.md) for limitations, TLS, local tests and safety notes. ESP8266 flash does not securely protect compiled device credentials.

For broker-backed end-to-end checks, start Mosquitto with `docker-compose up -d mosquitto`, build with `npm run build`, then run:

```bash
npm run test:integration --workspace=@iot-safe-home/simulator
```

The integration test starts a temporary backend against the local broker and verifies the simulator data through REST and Socket.IO.

## Hardware safety

- ESP8266 GPIO logic is 3.3 V; never apply 5 V directly to a GPIO.
- Confirm the exact NodeMCU V3 A0 input limit and whether it includes a divider.
- Check MQ-2 module AO output voltage; use an appropriately rated divider or level adaptation if required.
- Do not drive buzzer or LED current directly from a GPIO. Use a transistor/MOSFET or suitable driver and current limiting resistor.
- Initial thresholds are experimental, not safety-certified.
- Local buzzer/LED alert logic must remain independent of Wi-Fi, MQTT, backend and Internet availability.

## Repository safety rules

- Keep secrets in environment variables and never commit `.env` files.
- Validate all MQTT and HTTP payload fields.
- Configure MQTT credentials and TLS for non-local deployments.
- Protect device command endpoints and commands in every environment.

# Proposed architecture

## Data flow

```text
ESP8266/firmware or protocol-compatible simulator
  -> MQTT topic iot-safe-home/sensors/<deviceId>/data
  -> Mosquitto broker
  -> Express/TypeScript backend MQTT client
  -> validation, threshold evaluation, status tracking
  -> Supabase/PostgreSQL persistence
  -> Socket.IO realtime events
  -> React PWA dashboard
```

## Reverse control flow

```text
React PWA -> protected backend command API -> MQTT command topic -> ESP8266
```

## Component boundaries

- Firmware owns local sensor reads, debounce, local thresholds and actuator output.
- `packages/protocol` is the canonical versioned MQTT contract shared by backend and simulator; firmware must implement the same contract.
- Simulator publishes data with an explicit `source: simulated` marker.
- Backend validates payloads, deduplicates alerts, tracks offline devices and publishes realtime state.
- The backend can use bounded in-memory storage for local development or the Supabase repository/outbox for durable persistence.
- Offline detection uses device status messages and a backend heartbeat timeout.
- Mosquitto requires authentication, grants each device publish access only to topics named for its username/device ID, and grants the backend read-only ingestion access. Production broker traffic uses TLS with client-side CA and hostname verification.
- Supabase stores devices, sensor samples and alert events.
- The PWA presents clearly separated real and simulated sources and never caches sensor API responses as offline data.
- The ESP8266 keeps threshold alarm outputs local and does not depend on network availability; sensor calibration and electrical safety remain hardware validation tasks.
- Firmware has separate warning, danger and sensor-error local states with hysteresis; Protocol v1 remains unchanged, so sensor errors are local-only.

## Monorepo rationale

A single repository is practical because protocol contracts, simulator, backend, frontend and firmware are evolved together. Docker Compose provides a consistent local broker on macOS and Windows.

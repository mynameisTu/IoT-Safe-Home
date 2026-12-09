# Implementation plan

1. **Complete:** Survey and setup: establish structure, tooling, documentation and environment template.
2. **Complete:** Backend/MQTT: broker connection, validation, status tracking, API and realtime events.
3. **Complete:** Simulator: normal, warning, danger and offline scenarios using the firmware MQTT contract.
4. **Complete:** Database: Supabase schema, RLS/grants, persistence adapter and live migration/integration checks.
5. **Core implemented:** Frontend PWA dashboard, sensor trends, history, install shell, responsive UI and Socket.IO updates.
6. **Partial:** Foreground browser notifications are opt-in; background push delivery is not configured.
7. **Build implemented:** PlatformIO ESP8266 implementation and local independent threshold alarm; hardware behavior remains unverified.
8. **Local deployment implemented:** Docker Compose runs Mosquitto, backend, and frontend with local-only host ports and a persistent backend outbox volume.
9. **G5.1 software implemented:** Authenticated Mosquitto, per-device ACLs, TLS-only production listener template, backend/simulator secret-file support, and real local-broker security/reconnect integration test. Production credentials/certificates and private network reachability remain operator-provisioned.
10. **G5.2 software implemented:** Sensor validation/rail fault detection, local alarm priority and hysteresis, bounded reconnects, and native safety-logic tests; physical behavior remains unverified.
11. **Blocked on hardware/deployment decisions:** Voltage review, wiring validation, calibration, physical end-to-end/TLS handshake testing, production PKI issuance, and a private network route for devices.

## Entry criteria for hardware stage

- A complete, reviewed sensor/actuator wiring diagram is available.
- Exact MQ-2 board AO range and NodeMCU A0 input requirements are verified.
- All loads use external or transistor/MOSFET drivers as appropriate.
- Firmware builds and passes simulated unit tests before physical deployment.

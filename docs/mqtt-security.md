# MQTT security and deployment

## Local development

The default Compose file runs an authenticated Mosquitto listener on host loopback only (`127.0.0.1:1883`). Anonymous clients are disabled. The `backend_ingest` account can only subscribe to sensor/status topics. A device account's username must equal its device ID; the ACL permits it to publish only that device's sensor and status topics, with no subscribe or broker-admin access.

Provision local users interactively; the script prompts without echoing passwords and keeps broker password hashes and per-client plaintext secret files under ignored `.secrets/`:

```bash
bash infra/mosquitto/provision-dev-user.sh backend_ingest
bash infra/mosquitto/provision-dev-user.sh safe-home-simulator
docker compose up --build
```

Create one username per device ID before connecting it. The simulator reads `MQTT_USERNAME`, `MQTT_PASSWORD` or `MQTT_PASSWORD_FILE`, and optionally `MQTT_CA_FILE` from its process environment. For example, after provisioning `safe-home-simulator`, set `MQTT_USERNAME=safe-home-simulator` and `MQTT_PASSWORD_FILE=.secrets/mosquitto/safe-home-simulator-password` in the simulator process environment. Never pass passwords as command-line options. The development listener is plaintext and loopback-bound; it is for local testing only, not for hardware or untrusted networks.

## Production compose configuration

The separate `docker-compose.production.yml` enables only MQTT over TLS (minimum TLS 1.2), requires broker authentication and ACLs, and does not publish an MQTT host port. Required files are supplied from the local filesystem as Compose secrets and are excluded from Git and Docker build contexts:

- `.secrets/mosquitto/passwords` — Mosquitto password hashes
- `.secrets/mosquitto/backend-password` — plaintext backend account password
- `infra/mosquitto/server.crt`, `server.key`, and `root-ca.crt` — broker certificate, private key, and client trust root

The certificate must be valid for the hostname in `MQTT_URL`; the Compose backend currently connects to `mosquitto`, so its certificate needs that DNS name in its SAN. The backend uses Node TLS certificate-chain and hostname validation (`rejectUnauthorized: true`); a supplied CA file is added as a trust root, never as a bypass. Do not copy private keys, CA private keys, password hashes, or device credentials into an image.

Run the production configuration only after provisioning those files:

```bash
docker compose -f docker-compose.production.yml config -q
docker compose -f docker-compose.production.yml up --build
```

The broker has no host port mapping, intentionally preventing accidental public exposure. To connect physical devices, provide a private/VPN network path and DNS name covered by the broker certificate, then review the network binding and firewall separately. Do not publish port 8883 to the public Internet as part of this repository setup. Compose file-backed secrets are mount-based, not an encrypted production secret manager; use the orchestrator's secret manager for production.

## ACL and account lifecycle

`infra/mosquitto/acl` grants the backend read-only wildcard access to ingestion topics. The `%u` ACL patterns bind device publish paths to the authenticated username (which is the device ID). Device accounts cannot subscribe or publish another device's topics. No account receives broker administration permissions. Do not reuse the backend account on an ESP8266.

The password provisioning helper is intended for local development; production account creation and rotation should use an approved secret-management process. Rotating a password requires updating the Mosquitto password file and the matching client secret, then restarting/reloading the broker and reconnecting clients.

## Verification

Run the isolated, real-broker test. It starts Mosquitto in Docker with ephemeral test credentials and a one-day local test CA, verifies anonymous and bad-password denial, topic ACL isolation, trusted/untrusted TLS hostnames, secure backend/simulator ingestion, and backend reconnect after broker restart:

```bash
npm run test:mqtt-security
```

All generated test credentials, certificates, and the temporary broker are removed on exit. This verifies the software and local Docker broker path; it does not validate production PKI issuance, private-network firewall/DNS, or ESP8266 TLS on physical hardware.

# ESP8266 firmware hardening

## Credential and TLS setup

Copy `firmware/include/secrets.example.h` to the ignored `firmware/include/secrets.h`; use a unique MQTT username equal to `DEVICE_ID` and a per-device password. Do not commit the copied file or credentials. The ESP8266 does not provide protected credential storage: Wi-Fi/MQTT credentials compiled into flash may be extracted by an attacker with physical access. Keep the device physically controlled, use a restricted IoT network, issue per-device MQTT credentials, and revoke them on loss. For stronger protection, use hardware with secure boot/encrypted flash or a secure element.

For TLS, set `MQTT_TLS_ENABLED` to `1` in the local `secrets.h` and add the public root CA PEM as `firmware/include/broker_ca.h`:

```cpp
#pragma once
static const char BROKER_ROOT_CA_PEM[] PROGMEM = R"ROOT_CA(-----BEGIN CERTIFICATE-----
...public root CA certificate...
-----END CERTIFICATE-----)ROOT_CA";
```

The CA certificate is a trust anchor, not a private key. BearSSL validates the chain and hostname against `MQTT_HOST`; there is no insecure fallback. TLS requires correct time, obtained from NTP before the firmware attempts the broker handshake. The root certificate and TLS handshake consume scarce ESP8266 RAM. PubSubClient is synchronous; MQTT socket operations use a one-second timeout and retry attempts back off, but ESP8266 BearSSL's TLS handshake timeout is fixed by the framework (approximately 15 seconds in the tested core) and is not configurable through its public API. The firmware samples sensors immediately before network operations, but readings may be delayed during a failed TLS handshake. This is a material limitation: if that interruption is not acceptable, use a platform with an asynchronous TLS/MQTT stack (for example ESP32 with a suitable async TLS client) rather than weakening verification. Firmware compiles the TLS path with `pio run -d firmware -e nodemcuv2-tls`; a successful compile is not proof of a real broker handshake.

## Sensor and alarm behavior

- DHT11 values outside the protocol's physical ranges or non-finite readings are invalid.
- MQ-2 ADC readings persistently at the rails are treated as a sensor error after five samples. This is only an open/short/rail heuristic; it cannot detect every failed or uncalibrated sensor.
- If one sensor fails, the other valid sensor can still trigger warning/danger. Danger takes priority over sensor error; otherwise sensor error takes priority over warning and shows a distinct double-flash/double-chirp. A short MQ-2 rail transient preserves an existing warning/danger state while the fault debounce completes. Both sensors unavailable enter sensor-error state unless danger was already active; that alert remains active until valid readings clear it.
- Warning and danger use clear hysteresis. Danger drives LED and buzzer; warning is LED-only; sensor error is double-flash LED and does not mask valid-channel danger.
- Local sampling and outputs do not depend on Wi-Fi, MQTT, TLS, or the backend. No sensor-error payload field is added because Protocol v1 is strict; sensor errors are local-only until a separately versioned protocol change is designed.

Native logic tests run without Arduino hardware:

```bash
npm run test:firmware-logic
pio run -d firmware
```

The native tests cover DHT validation, MQ-2 rail detection, alarm priority/hysteresis, and reconnect backoff helpers. They do not model sensor electrical behavior or prove GPIO output timing under load.

## Electrical safety and limitations

ESP8266 GPIOs are 3.3 V only. NodeMCU variants differ in their A0 divider/input range; check the exact board revision. MQ-2 heater/module supply may be 5 V and its analog output may exceed the board's A0 rating. Measure the actual board/module and use a correctly rated divider or level adaptation where needed; never connect an unverified AO output directly. Drive buzzer loads through a suitable transistor/MOSFET and current-limiting/protection components, not directly from GPIO.

No voltage or wiring claim is verified without the physical modules and a meter. MQ-2 is a broad-response, calibration-dependent sensor, not an accurate detector for all gases. This prototype is not a certified fire, smoke, or gas alarm.

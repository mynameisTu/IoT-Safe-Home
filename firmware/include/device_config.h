#pragma once

#if __has_include("secrets.h")
#include "secrets.h"
#else
#define WIFI_SSID ""
#define WIFI_PASSWORD ""
#define MQTT_HOST "127.0.0.1"
#define MQTT_PORT 1883
#define MQTT_USERNAME ""
#define MQTT_PASSWORD ""
#ifndef MQTT_TLS_ENABLED
#define MQTT_TLS_ENABLED 0
#endif
#endif

#if __has_include("broker_ca.h")
#include "broker_ca.h"
#define HAS_BROKER_ROOT_CA 1
#endif

#ifndef MQTT_TLS_ENABLED
#define MQTT_TLS_ENABLED 0
#endif

#if MQTT_TLS_ENABLED && !defined(HAS_BROKER_ROOT_CA)
#error "MQTT_TLS_ENABLED requires the broker CA PEM in ignored firmware/include/broker_ca.h"
#endif

#define DEVICE_ID "safe-home-01"

#define DHT_PIN D5
#define MQ2_PIN A0
#define ALARM_LED_PIN D2
#define BUZZER_PIN D6

#define DEVICE_SOURCE "real"
#define TELEMETRY_INTERVAL_MS 2000UL
#define STATUS_INTERVAL_MS 20000UL
#define NETWORK_RETRY_MS 10000UL
#define MQ2_RAIL_ERROR_SAMPLES 5
#define MQ2_HYSTERESIS 25
#define TEMPERATURE_HYSTERESIS_C 2.0
#define HUMIDITY_HYSTERESIS_PERCENT 5.0

#define MQ2_WARNING_THRESHOLD 700
#define MQ2_DANGER_THRESHOLD 850
#define TEMPERATURE_WARNING_C 40.0
#define TEMPERATURE_DANGER_C 45.0
#define HUMIDITY_WARNING_PERCENT 80.0
#define HUMIDITY_DANGER_PERCENT 90.0

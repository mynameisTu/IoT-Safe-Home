#include <Arduino.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <PubSubClient.h>
#include <time.h>
#include <math.h>
#include <ESP8266WiFi.h>
#include "device_config.h"
#if MQTT_TLS_ENABLED
#include <WiFiClientSecureBearSSL.h>
#endif

#include "safety_logic.h"

namespace {

constexpr time_t kMinimumValidEpoch = 1577836800;
constexpr uint32_t kSensorWarmupMs = 2000;

#if MQTT_TLS_ENABLED
BearSSL::WiFiClientSecure networkClient;
BearSSL::X509List brokerTrustAnchor{BROKER_ROOT_CA_PEM};
#else
WiFiClient networkClient;
#endif
PubSubClient mqttClient(networkClient);
DHT dht(DHT_PIN, DHT11);

char sensorTopic[96];
char statusTopic[96];
char clientId[80];
uint32_t lastTelemetryAt = 0;
uint32_t lastStatusAt = 0;
uint32_t lastNetworkAttemptAt = 0;
uint32_t lastMqttAttemptAt = 0;
uint32_t bootedAt = 0;
uint32_t mqttRetryDelayMs = NETWORK_RETRY_MS;
uint32_t wifiRetryDelayMs = NETWORK_RETRY_MS;
uint8_t mq2RailSamples = 0;
AlarmState alarmState = AlarmState::Normal;

bool makeTimestamp(char* output, size_t capacity) {
  const time_t now = time(nullptr);
  if (now < kMinimumValidEpoch) return false;

  struct tm utc;
  if (gmtime_r(&now, &utc) == nullptr) return false;
  const int written = snprintf(
      output,
      capacity,
      "%04d-%02d-%02dT%02d:%02d:%02dZ",
      utc.tm_year + 1900,
      utc.tm_mon + 1,
      utc.tm_mday,
      utc.tm_hour,
      utc.tm_min,
      utc.tm_sec);
  return written > 0 && static_cast<size_t>(written) < capacity;
}

bool makeStatusPayload(const char* state, char* output, size_t capacity) {
  char timestamp[32];
  if (!makeTimestamp(timestamp, sizeof(timestamp))) return false;

  JsonDocument document;
  document["schemaVersion"] = 1;
  document["deviceId"] = DEVICE_ID;
  document["timestamp"] = timestamp;
  document["state"] = state;
  document["source"] = DEVICE_SOURCE;
  return serializeJson(document, output, capacity) > 0;
}

void updateLocalAlarm(
    int mq2Raw,
    float temperatureC,
    float humidityPercent,
    bool dhtValid,
    bool mq2Valid,
    bool sensorError) {
  const AlarmState next = classifyAlarm(
      alarmState,
      dhtValid,
      mq2Valid,
      sensorError,
      mq2Raw,
      temperatureC,
      humidityPercent,
      MQ2_WARNING_THRESHOLD,
      MQ2_DANGER_THRESHOLD,
      TEMPERATURE_WARNING_C,
      TEMPERATURE_DANGER_C,
      HUMIDITY_WARNING_PERCENT,
      HUMIDITY_DANGER_PERCENT,
      MQ2_HYSTERESIS,
      TEMPERATURE_HYSTERESIS_C,
      HUMIDITY_HYSTERESIS_PERCENT);
  if (next != alarmState) {
    alarmState = next;
    switch (alarmState) {
      case AlarmState::Normal: Serial.println(F("Local alarm: normal")); break;
      case AlarmState::Warning: Serial.println(F("Local alarm: warning")); break;
      case AlarmState::Danger: Serial.println(F("Local alarm: danger")); break;
      case AlarmState::SensorError: Serial.println(F("Local alarm: sensor error")); break;
    }
  }
}

void applyLocalAlarmOutputs() {
  if (alarmState == AlarmState::Danger) {
    digitalWrite(ALARM_LED_PIN, HIGH);
    digitalWrite(BUZZER_PIN, HIGH);
  } else if (alarmState == AlarmState::Warning) {
    digitalWrite(ALARM_LED_PIN, HIGH);
    digitalWrite(BUZZER_PIN, LOW);
  } else if (alarmState == AlarmState::SensorError) {
    const uint16_t phase = static_cast<uint16_t>(millis() % 2000UL);
    const bool pulse = isSensorErrorPulse(phase);
    digitalWrite(ALARM_LED_PIN, pulse ? HIGH : LOW);
    digitalWrite(BUZZER_PIN, pulse ? HIGH : LOW);
  } else {
    digitalWrite(ALARM_LED_PIN, LOW);
    digitalWrite(BUZZER_PIN, LOW);
  }
}

void publishStatus() {
  if (!mqttClient.connected()) return;
  char payload[192];
  if (!makeStatusPayload("online", payload, sizeof(payload))) return;
  mqttClient.publish(statusTopic, payload, true);
}

void connectMqtt() {
  if (WiFi.status() != WL_CONNECTED || mqttClient.connected()) return;
  const uint32_t now = millis();
  if (static_cast<uint32_t>(now - lastMqttAttemptAt) < mqttRetryDelayMs) return;
#if MQTT_TLS_ENABLED
  if (time(nullptr) < kMinimumValidEpoch) return;
#endif
  lastMqttAttemptAt = now;

  char willPayload[192];
  if (!makeStatusPayload("offline", willPayload, sizeof(willPayload))) return;

  const bool connected = mqttClient.connect(
      clientId,
      MQTT_USERNAME,
      MQTT_PASSWORD,
      statusTopic,
      1,
      true,
      willPayload);
  if (connected) {
    mqttRetryDelayMs = NETWORK_RETRY_MS;
    publishStatus();
    lastStatusAt = millis();
  } else {
    mqttRetryDelayMs = nextRetryDelay(mqttRetryDelayMs, 60000UL);
  }
}

void publishReading(int mq2Raw, float temperatureC, float humidityPercent) {
  if (!mqttClient.connected()) return;

  char timestamp[32];
  if (!makeTimestamp(timestamp, sizeof(timestamp))) return;

  JsonDocument document;
  document["schemaVersion"] = 1;
  document["deviceId"] = DEVICE_ID;
  document["timestamp"] = timestamp;
  document["source"] = DEVICE_SOURCE;
  document["temperatureC"] = temperatureC;
  document["humidityPercent"] = humidityPercent;
  document["mq2Raw"] = mq2Raw;
  document["mq2Percent"] = (static_cast<float>(mq2Raw) * 100.0F) / 1023.0F;

  char payload[320];
  const size_t length = serializeJson(document, payload, sizeof(payload));
  if (length > 0 && length < sizeof(payload)) {
    mqttClient.publish(sensorTopic, payload, false);
  }
}

void beginNetwork() {
  if (strlen(WIFI_SSID) == 0) return;
  WiFi.mode(WIFI_STA);
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
}

void sampleSensors() {
  const int mq2Raw = analogRead(MQ2_PIN);
  const float temperatureC = dht.readTemperature();
  const float humidityPercent = dht.readHumidity();
  const bool validDht = isfinite(temperatureC) &&
      isfinite(humidityPercent) &&
      isValidDhtReading(temperatureC, humidityPercent);
  mq2RailSamples = updateMq2RailSamples(mq2RailSamples, mq2Raw, MQ2_RAIL_ERROR_SAMPLES);
  const bool mq2Error = !isMq2ReadingValid(mq2RailSamples, MQ2_RAIL_ERROR_SAMPLES);
  const bool validMq2 = mq2Raw > 1 && mq2Raw < 1022 && !mq2Error;
  updateLocalAlarm(mq2Raw, temperatureC, humidityPercent, validDht, validMq2, !validDht || mq2Error);
  applyLocalAlarmOutputs();
  if (validDht && validMq2) publishReading(mq2Raw, temperatureC, humidityPercent);
}

void initializeTopics() {
  snprintf(sensorTopic, sizeof(sensorTopic), "iot-safe-home/sensors/%s/data", DEVICE_ID);
  snprintf(statusTopic, sizeof(statusTopic), "iot-safe-home/devices/%s/status", DEVICE_ID);
  snprintf(clientId, sizeof(clientId), "iot-safe-home-%s", DEVICE_ID);
}

}  // namespace

void setup() {
  pinMode(ALARM_LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(ALARM_LED_PIN, LOW);
  digitalWrite(BUZZER_PIN, LOW);

  Serial.begin(115200);
  dht.begin();
  initializeTopics();
  bootedAt = millis();

  mqttClient.setServer(MQTT_HOST, MQTT_PORT);
  mqttClient.setKeepAlive(30);
  mqttClient.setSocketTimeout(1);
  mqttClient.setBufferSize(512);
#if MQTT_TLS_ENABLED
  networkClient.setTimeout(1000);
  networkClient.setTrustAnchors(&brokerTrustAnchor);
#endif

  beginNetwork();
}

void loop() {
  const uint32_t now = millis();

  if (WiFi.status() == WL_CONNECTED) {
    wifiRetryDelayMs = NETWORK_RETRY_MS;
  } else if (strlen(WIFI_SSID) > 0 &&
      static_cast<uint32_t>(now - lastNetworkAttemptAt) >= wifiRetryDelayMs) {
    lastNetworkAttemptAt = now;
    WiFi.reconnect();
    wifiRetryDelayMs = nextRetryDelay(wifiRetryDelayMs, 60000UL);
  }

  if (static_cast<uint32_t>(now - bootedAt) >= kSensorWarmupMs &&
      static_cast<uint32_t>(now - lastTelemetryAt) >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryAt = now;
    sampleSensors();
  }

  connectMqtt();
  mqttClient.loop();
  applyLocalAlarmOutputs();

  if (mqttClient.connected() &&
      static_cast<uint32_t>(now - lastStatusAt) >= STATUS_INTERVAL_MS) {
    publishStatus();
    lastStatusAt = now;
  }

}

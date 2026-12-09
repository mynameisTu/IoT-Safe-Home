#pragma once

#include <stdint.h>

enum class AlarmState {
  Normal,
  Warning,
  Danger,
  SensorError
};

inline uint32_t nextRetryDelay(uint32_t current, uint32_t maximum) {
  if (current >= maximum / 2U) return maximum;
  return current * 2U;
}

inline AlarmState classifyAlarm(
    AlarmState previous,
    bool dhtValid,
    bool mq2Valid,
    bool sensorError,
    int mq2Raw,
    float temperatureC,
    float humidityPercent,
    int mq2Warning,
    int mq2Danger,
    float temperatureWarning,
    float temperatureDanger,
    float humidityWarning,
    float humidityDanger,
    int mq2Hysteresis,
    float temperatureHysteresis,
    float humidityHysteresis) {
  const bool bothInvalid = !dhtValid && !mq2Valid;
  const bool wasDanger = previous == AlarmState::Danger;
  const bool danger =
      (mq2Valid && mq2Raw >= mq2Danger - (wasDanger ? mq2Hysteresis : 0)) ||
      (dhtValid && temperatureC >= temperatureDanger - (wasDanger ? temperatureHysteresis : 0.0F)) ||
      (dhtValid && humidityPercent >= humidityDanger - (wasDanger ? humidityHysteresis : 0.0F));
  if (danger || (wasDanger && (!dhtValid || !mq2Valid))) return AlarmState::Danger;

  const bool wasAlert = previous == AlarmState::Warning || wasDanger;
  const bool warning =
      (mq2Valid && mq2Raw >= mq2Warning - (wasAlert ? mq2Hysteresis : 0)) ||
      (dhtValid && temperatureC >= temperatureWarning - (wasAlert ? temperatureHysteresis : 0.0F)) ||
      (dhtValid && humidityPercent >= humidityWarning - (wasAlert ? humidityHysteresis : 0.0F));
  if (sensorError || bothInvalid) return AlarmState::SensorError;
  if (warning) return AlarmState::Warning;
  if (!dhtValid || !mq2Valid) {
    if (previous == AlarmState::Danger || previous == AlarmState::Warning) return previous;
  }
  return AlarmState::Normal;
}

inline bool isValidDhtReading(float temperatureC, float humidityPercent) {
  return temperatureC == temperatureC &&
      humidityPercent == humidityPercent &&
      temperatureC >= -20.0F &&
      temperatureC <= 100.0F &&
      humidityPercent >= 0.0F &&
      humidityPercent <= 100.0F;
}

inline uint8_t updateMq2RailSamples(uint8_t previous, int raw, uint8_t errorLimit) {
  if (raw <= 1 || raw >= 1022) return previous < errorLimit ? previous + 1 : errorLimit;
  return 0;
}

inline bool isMq2ReadingValid(uint8_t railSamples, uint8_t errorLimit) {
  return railSamples < errorLimit;
}

inline bool isSensorErrorPulse(uint32_t phaseMs) {
  const uint32_t phase = phaseMs % 2000U;
  return phase < 150U || (phase >= 300U && phase < 450U);
}

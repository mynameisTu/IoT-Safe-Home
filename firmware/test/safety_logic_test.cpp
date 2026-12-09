#include <cassert>
#include <cmath>
#include "../include/safety_logic.h"

int main() {
  const int mqWarning = 700;
  const int mqDanger = 850;
  const float tempWarning = 40.0F;
  const float tempDanger = 45.0F;
  const float humidityWarning = 80.0F;
  const float humidityDanger = 90.0F;

  assert(classifyAlarm(AlarmState::Normal, true, true, false, 400, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Normal);
  assert(classifyAlarm(AlarmState::Normal, true, true, false, 700, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Warning);
  assert(classifyAlarm(AlarmState::Warning, true, true, false, 680, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Warning);
  assert(classifyAlarm(AlarmState::Warning, true, true, false, 674, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Normal);
  assert(classifyAlarm(AlarmState::Normal, true, true, false, 850, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Danger);
  assert(classifyAlarm(AlarmState::Danger, true, true, false, 825, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Danger);
  assert(classifyAlarm(AlarmState::Danger, true, true, false, 824, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Warning);
  assert(classifyAlarm(AlarmState::Danger, true, false, false, 1023, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Danger);
  assert(classifyAlarm(AlarmState::Danger, false, true, true, 400, NAN, NAN,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Danger);
  assert(classifyAlarm(AlarmState::Warning, true, false, false, 1023, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Warning);
  assert(classifyAlarm(AlarmState::Danger, false, false, true, 400, NAN, NAN,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Danger);
  assert(classifyAlarm(AlarmState::Warning, true, false, true, 1023, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::SensorError);
  assert(classifyAlarm(AlarmState::Normal, true, false, false, 1023, 46, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Danger);
  assert(classifyAlarm(AlarmState::Normal, true, false, true, 1023, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::SensorError);
  assert(classifyAlarm(AlarmState::Normal, true, false, false, 1023, 25, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::Normal);
  assert(classifyAlarm(AlarmState::Normal, true, false, true, 400, 41, 50,
      mqWarning, mqDanger, tempWarning, tempDanger, humidityWarning, humidityDanger,
      25, 2, 5) == AlarmState::SensorError);
  assert(isValidDhtReading(25, 50));
  assert(!isValidDhtReading(NAN, 50));
  assert(!isValidDhtReading(25, 101));
  uint8_t railSamples = 0;
  for (int sample = 0; sample < 4; ++sample) {
    railSamples = updateMq2RailSamples(railSamples, 1023, 5);
    assert(isMq2ReadingValid(railSamples, 5));
  }
  railSamples = updateMq2RailSamples(railSamples, 1023, 5);
  assert(!isMq2ReadingValid(railSamples, 5));
  railSamples = updateMq2RailSamples(railSamples, 400, 5);
  assert(isMq2ReadingValid(railSamples, 5));
  assert(nextRetryDelay(1000, 60000) == 2000);
  assert(nextRetryDelay(40000, 60000) == 60000);
  assert(isSensorErrorPulse(0));
  assert(isSensorErrorPulse(350));
  assert(!isSensorErrorPulse(200));
  assert(!isSensorErrorPulse(500));
  return 0;
}

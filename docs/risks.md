# Early technical risks

- **Analog voltage mismatch:** MQ-2 AO output and NodeMCU V3 A0 input ratings may differ. Verify datasheets and the installed board revision; use a correctly sized divider if needed.
- **GPIO loading:** Direct GPIO drive of LEDs/buzzer can exceed current limits. Use current limiting and an appropriate transistor/MOSFET driver.
- **DHT11 reliability:** Timing and sampling constraints can produce invalid reads. Validate ranges and reject stale or malformed readings.
- **MQ-2 warm-up/calibration:** Raw values vary by supply and environment. Initial thresholds are not safety-certified.
- **Offline detection:** MQTT last-will and heartbeat strategy must be combined with backend timeout logic.
- **Alert duplication:** Repeated samples need state transitions and cooldown logic.
- **Secret exposure:** Supabase service-role credentials must remain server-only.
- **MQTT security:** Local unauthenticated broker use is unsuitable for remote or untrusted networks.
- **PWA stale data:** UI must distinguish timestamps and source labels from live realtime state.

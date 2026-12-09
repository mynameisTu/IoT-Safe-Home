# Database schema and persistence behavior

## Tables

- `devices`: latest known source, connection state, severity and last-seen timestamp.
- `sensor_readings`: immutable sensor samples with recorded and received timestamps, source, values and evaluated severity.
- `alerts`: threshold/device alerts, keyed by deterministic event ID.
- `device_events`: online/offline transitions, keyed by a deterministic event ID.
- `device_latest` view: each device plus its newest sample for existing API responses.

All child records reference `devices.device_id`; device deletion is restricted to preserve history. The `device_id, recorded_at` unique constraint makes MQTT redelivery of the same sample idempotent. Stable alert and device-event IDs make repeated writes safe. RLS is enabled without public policies; the migration grants the backend `service_role` only SELECT, INSERT, and UPDATE on the four tables, SELECT on `device_latest`, and access to the sensor identity sequence. The frontend receives no database credentials.

## Repository selection

`DATA_STORE=memory` selects the bounded volatile repository. `DATA_STORE=supabase` selects the Supabase PostgREST adapter. Both implement the same backend data-access interface, so MQTT Protocol v1, Simulator, and REST response shapes stay unchanged. Supabase queries use explicit projections, bounded result sizes, and configured request timeouts.

The persistence writer serializes database operations in arrival order. In Supabase mode, pending operations are written to a permission-restricted local JSONL outbox (`PERSISTENCE_OUTBOX_PATH`) before database attempts; it is replayed after restart. Successful writes are idempotent and then compacted out of the outbox, so a crash between database commit and outbox compaction results in a harmless duplicate attempt rather than a duplicate row. Failed writes are retained, logged, reflected in `/api/health`, and retried with capped exponential backoff. Graceful shutdown drains the queue up to its timeout. Protect the outbox directory as local application data and keep it outside version control.

The outbox depends on writable local disk. If appending to the outbox fails, the backend marks persistence degraded and reports the error; a hard process termination before a successful database write can still lose that operation.

## Migration verification

`database/migrations/202612080001_initial_schema.sql` is designed to be re-runnable in the Supabase SQL Editor. It creates the four tables and latest-reading view, enforces constraints/indexes, enables RLS without public policies, and grants only the operations used by the backend service role. It has been applied to the configured project and verified with read-only catalog checks plus live repository, deduplication, outbox replay, simulator-to-database, REST/Socket.IO, and backend-restart tests. Integration probe rows were removed by exact device IDs after each run.

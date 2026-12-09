-- IoT Safe Home initial schema.
-- Safe to apply repeatedly. Supabase service-role access remains backend-only.

create table if not exists public.devices (
  device_id text primary key
    check (char_length(device_id) between 1 and 64)
    check (device_id ~ '^[A-Za-z0-9_-]+$'),
  source text not null check (source in ('real', 'simulated')),
  connection_state text not null check (connection_state in ('online', 'offline')),
  severity text not null default 'normal' check (severity in ('normal', 'warning', 'danger')),
  last_seen_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.sensor_readings (
  id bigint generated always as identity primary key,
  device_id text not null references public.devices(device_id) on update cascade on delete restrict,
  recorded_at timestamptz not null,
  received_at timestamptz not null default now(),
  source text not null check (source in ('real', 'simulated')),
  temperature_c double precision not null check (temperature_c between -20 and 100),
  humidity_percent double precision not null check (humidity_percent between 0 and 100),
  mq2_raw integer not null check (mq2_raw between 0 and 1023),
  mq2_percent double precision not null check (mq2_percent between 0 and 100),
  severity text not null check (severity in ('normal', 'warning', 'danger')),
  constraint sensor_readings_device_recorded_unique unique (device_id, recorded_at)
);

create table if not exists public.alerts (
  id text primary key,
  device_id text not null references public.devices(device_id) on update cascade on delete restrict,
  alert_type text not null check (alert_type in ('mq2', 'temperature', 'humidity', 'device')),
  severity text not null check (severity in ('warning', 'danger')),
  message text not null check (char_length(message) between 1 and 500),
  occurred_at timestamptz not null,
  source text not null check (source in ('real', 'simulated')),
  created_at timestamptz not null default now()
);

create table if not exists public.device_events (
  id text primary key,
  device_id text not null references public.devices(device_id) on update cascade on delete restrict,
  event_type text not null check (event_type in ('online', 'offline')),
  source text not null check (source in ('real', 'simulated')),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists sensor_readings_device_recorded_idx
  on public.sensor_readings (device_id, recorded_at desc);
create index if not exists sensor_readings_recorded_idx
  on public.sensor_readings (recorded_at desc);
create index if not exists alerts_device_occurred_idx
  on public.alerts (device_id, occurred_at desc);
create index if not exists alerts_occurred_idx
  on public.alerts (occurred_at desc);
create index if not exists device_events_device_occurred_idx
  on public.device_events (device_id, occurred_at desc);

create or replace view public.device_latest with (security_invoker = true) as
select
  d.device_id,
  d.source,
  d.connection_state,
  d.severity,
  d.last_seen_at,
  r.recorded_at,
  r.temperature_c,
  r.humidity_percent,
  r.mq2_raw,
  r.mq2_percent
from public.devices d
left join lateral (
  select recorded_at, temperature_c, humidity_percent, mq2_raw, mq2_percent
  from public.sensor_readings
  where sensor_readings.device_id = d.device_id
  order by recorded_at desc
  limit 1
) r on true;

alter table public.devices enable row level security;
alter table public.sensor_readings enable row level security;
alter table public.alerts enable row level security;
alter table public.device_events enable row level security;

grant select, insert, update on public.devices to service_role;
grant select, insert, update on public.sensor_readings to service_role;
grant select, insert, update on public.alerts to service_role;
grant select, insert, update on public.device_events to service_role;
grant select on public.device_latest to service_role;
grant usage, select on sequence public.sensor_readings_id_seq to service_role;

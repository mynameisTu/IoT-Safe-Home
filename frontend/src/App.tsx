import { useEffect, useMemo, useState } from "react";
import type { Alert, Device, Health, SensorData } from "./types";
import { connectRealtime } from "./realtime";

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json() as Promise<T>;
}

function sortDevices(devices: Device[]): Device[] {
  return [...devices].sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
}

function sortAlerts(alerts: Alert[]): Alert[] {
  return [...alerts].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

function formatTime(value: string | undefined): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return timeFormat.format(new Date(value));
}

function deviceName(id: string): string {
  return id.replaceAll("-", " ");
}

export function App() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [history, setHistory] = useState<SensorData[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [socketState, setSocketState] = useState<"connecting" | "live" | "offline">("connecting");
  const [loadError, setLoadError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(
    "Notification" in window ? Notification.permission : "unsupported"
  );

  const selected = devices.find(device => device.deviceId === selectedId) ?? devices[0];
  const onlineCount = devices.filter(device => device.connection === "online").length;
  const dangerCount = devices.filter(device => device.severity === "danger").length;
  const latestAlert = alerts[0];

  useEffect(() => {
    let active = true;
    const setDevice = (device: Device) => {
      setDevices(current => sortDevices([
        device,
        ...current.filter(item => item.deviceId !== device.deviceId)
      ]));
      setSelectedId(current => current || device.deviceId);
      if (device.latest) {
        setHistory(current => mergeReading(current, device.latest!));
      }
    };
    const socket = connectRealtime({
      onState: setSocketState,
      onSnapshot: snapshot => {
        setDevices(sortDevices(snapshot.devices));
        setAlerts(sortAlerts(snapshot.alerts));
        setSelectedId(current => current || snapshot.devices[0]?.deviceId || "");
      },
      onDevice: setDevice,
      onSensor: setDevice,
      onAlert: alert => {
        setAlerts(current => sortAlerts([alert, ...current.filter(item => item.id !== alert.id)]));
        if (notificationPermission === "granted" && "Notification" in window) {
          new Notification(`IoT Safe Home · ${alert.severity}`, {
            body: `${deviceName(alert.deviceId)}: ${alert.message}`
          });
        }
      },
      onPersistence: status => {
        setHealth(current => current ? { ...current, persistence: status } : current);
      },
      onMqtt: status => {
        setHealth(current => current
          ? { ...current, mqtt: typeof status === "string" ? status : status.state ?? current.mqtt }
          : current);
      }
    });

    const refresh = async () => {
      try {
        const [deviceResult, alertResult, healthResult] = await Promise.all([
          getJson<{ devices: Device[] }>("/api/devices"),
          getJson<{ alerts: Alert[] }>("/api/alerts?limit=100"),
          getJson<Health>("/api/health")
        ]);
        if (!active) return;
        setDevices(sortDevices(deviceResult.devices));
        setAlerts(sortAlerts(alertResult.alerts));
        setHealth(healthResult);
        setLoadError("");
      } catch {
        if (active) setLoadError("Unable to load current backend data. Check that the backend is running.");
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 15_000);

    return () => {
      active = false;
      window.clearInterval(interval);
      socket.disconnect();
    };
  }, [notificationPermission]);

  useEffect(() => {
    if (!selected) {
      setHistory([]);
      return;
    }
    const controller = new AbortController();
    setHistoryError("");
    fetch(`/api/devices/${encodeURIComponent(selected.deviceId)}/samples?limit=48`, {
      signal: controller.signal,
      headers: { accept: "application/json" }
    }).then(async response => {
      if (!response.ok) throw new Error("History request failed");
      return response.json() as Promise<{ samples: SensorData[] }>;
    }).then(result => {
      setHistory([...result.samples].reverse());
    }).catch(() => {
      if (!controller.signal.aborted) setHistoryError("History is currently unavailable.");
    });
    return () => controller.abort();
  }, [selected?.deviceId]);

  const enableNotifications = async () => {
    if (!("Notification" in window)) {
      setNotificationPermission("unsupported");
      return;
    }
    setNotificationPermission(await Notification.requestPermission());
  };

  const clearSelection = (deviceId: string) => {
    setSelectedId(deviceId);
  };

  const totalReadings = useMemo(() => history.length, [history]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="IoT Safe Home dashboard">
          <span className="brand-mark" aria-hidden="true"><HomeIcon /></span>
          <span><strong>safehome</strong><small>HOME MONITORING</small></span>
        </a>
        <div className="topbar-right">
          <span className={`connection-pill ${socketState}`}>
            <span className="pulse-dot" />{socketState === "live" ? "Live updates" : socketState === "offline" ? "Reconnecting" : "Connecting"}
          </span>
          <button className="notification-button" onClick={() => void enableNotifications()} disabled={notificationPermission === "granted" || notificationPermission === "denied" || notificationPermission === "unsupported"}>
            <BellIcon />
            {notificationPermission === "granted" ? "Alerts enabled" : notificationPermission === "denied" ? "Alerts blocked" : "Enable alerts"}
          </button>
        </div>
      </header>

      <section className="page-heading">
        <div>
          <p className="eyebrow">OVERVIEW <span className="eyebrow-line" /></p>
          <h1>Your home, <em>in view.</em></h1>
          <p className="subheading">Live sensor health and environmental activity, all in one place.</p>
        </div>
        <div className="updated-note"><span className="status-led" /> Updating live <span className="separator">·</span> {new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</div>
      </section>

      {loadError && <div className="message-banner" role="status">{loadError}</div>}

      <section className="summary-grid" aria-label="Home summary">
        <SummaryCard icon={<DeviceIcon />} label="Registered devices" value={devices.length} detail="Across your home" accent="mint" />
        <SummaryCard icon={<WifiIcon />} label="Online now" value={onlineCount} detail={devices.length ? `${Math.round((onlineCount / devices.length) * 100)}% of devices connected` : "Waiting for devices"} accent="blue" />
        <SummaryCard icon={<ShieldIcon />} label="Needs attention" value={dangerCount} detail={dangerCount ? "Review device alerts" : "Everything looks calm"} accent={dangerCount ? "amber" : "mint"} />
        <SummaryCard icon={<ActivityIcon />} label="Latest activity" value={latestAlert ? formatTime(latestAlert.timestamp) : "All clear"} detail={latestAlert ? `${latestAlert.severity} · ${deviceName(latestAlert.deviceId)}` : "No alerts recorded"} accent="violet" compact />
      </section>

      <section className="content-grid">
        <div className="panel device-panel">
          <div className="panel-heading">
            <div><p className="eyebrow">YOUR SPACE</p><h2>Devices <span className="count-badge">{devices.length}</span></h2></div>
            <span className="small-note">{onlineCount} online</span>
          </div>
          {devices.length === 0 ? (
            <EmptyState title="No devices yet" detail="Start the backend and simulator, or connect a device to see live readings here." />
          ) : (
            <div className="device-list">
              {devices.map(device => (
                <button className={`device-row ${selected?.deviceId === device.deviceId ? "selected" : ""}`} key={device.deviceId} onClick={() => clearSelection(device.deviceId)}>
                  <span className={`device-avatar ${device.source}`}><DeviceIcon /></span>
                  <span className="device-main">
                    <strong>{deviceName(device.deviceId)}</strong>
                    <span><i className={`mini-dot ${device.connection}`} />{device.connection} <span className="separator">·</span> {device.source}</span>
                  </span>
                  <span className={`severity-chip ${device.severity}`}>{device.severity}</span>
                  <span className="row-chevron" aria-hidden="true">›</span>
                </button>
              ))}
            </div>
          )}
          <div className="panel-footer">
            <span><span className="legend-dot real" /> Hardware</span><span><span className="legend-dot simulated" /> Simulator</span>
            <span className="small-note">Last seen is shown in local time</span>
          </div>
        </div>

        <div className="panel readings-panel">
          <div className="panel-heading">
            <div><p className="eyebrow">ENVIRONMENT</p><h2>{selected ? deviceName(selected.deviceId) : "Sensor readings"}</h2></div>
            {selected && <span className={`source-tag ${selected.source}`}>{selected.source}</span>}
          </div>
          {selected ? (
            <>
              <div className="metric-grid">
                <Metric label="Temperature" value={selected.latest ? numberFormat.format(selected.latest.temperatureC) : "—"} unit="°C" icon={<TemperatureIcon />} tone="orange" />
                <Metric label="Humidity" value={selected.latest ? numberFormat.format(selected.latest.humidityPercent) : "—"} unit="%" icon={<HumidityIcon />} tone="blue" />
                <Metric label="MQ-2 reading" value={selected.latest ? selected.latest.mq2Raw : "—"} unit="raw" icon={<AirIcon />} tone="green" />
              </div>
              <div className="reading-meta">
                <span>Last reading <strong>{formatTime(selected.latest?.timestamp)}</strong></span>
                <span className={`severity-label ${selected.severity}`}><span className="mini-dot" />{selected.severity}</span>
              </div>
              <div className="chart-heading"><div><h3>Recent readings</h3><span>{totalReadings} samples</span></div><span className="small-note">Latest 48 samples</span></div>
              {historyError ? <p className="chart-empty">{historyError}</p> : history.length ? <TrendChart readings={history} /> : <p className="chart-empty">Waiting for sensor readings…</p>}
              <div className="chart-legend"><span><i className="line-key temperature" />Temperature</span><span><i className="line-key humidity" />Humidity</span><span><i className="line-key mq2" />MQ-2 raw</span></div>
            </>
          ) : <EmptyState title="Select a device" detail="Choose a connected sensor to see its current environment." />}
        </div>
      </section>

      <section className="bottom-grid">
        <div className="panel alerts-panel">
          <div className="panel-heading">
            <div><p className="eyebrow">ACTIVITY</p><h2>Recent alerts</h2></div>
            <span className="small-note">{alerts.length} recent</span>
          </div>
          {alerts.length === 0 ? <EmptyState title="Nothing to report" detail="New threshold and device alerts will appear here." /> : (
            <div className="alert-list">
              {alerts.slice(0, 8).map(alert => (
                <article className="alert-row" key={alert.id}>
                  <span className={`alert-icon ${alert.severity}`}><AlertIcon /></span>
                  <div className="alert-copy"><strong>{alert.message}</strong><span>{deviceName(alert.deviceId)} <span className="separator">·</span> {alert.source}</span></div>
                  <time>{formatTime(alert.timestamp)}</time>
                </article>
              ))}
            </div>
          )}
        </div>
        <aside className="panel system-panel">
          <div className="panel-heading"><div><p className="eyebrow">SYSTEM</p><h2>Service health</h2></div></div>
          <HealthRow label="MQTT broker" value={health?.mqtt ?? "checking"} ok={health?.mqtt === "connected"} />
          <HealthRow label="Data store" value={health?.persistence.mode ?? "checking"} ok={health?.persistence.mode === "supabase"} />
          <HealthRow label="Persistence" value={health?.persistence.state ?? "checking"} ok={health?.persistence.state === "ready"} />
          <div className="health-footnote">{health?.persistence.pending ? `${health.persistence.pending} writes waiting to retry` : "Data is saved by the backend service."}</div>
          <p className="safety-note"><ShieldIcon /> Prototype monitoring only. Not a replacement for certified fire, smoke, or gas safety equipment.</p>
        </aside>
      </section>

      <footer className="footer"><span>IoT SAFE HOME <span className="separator">·</span> EXPERIMENTAL MONITORING</span><span>Sensor values are informational and not safety-certified.</span></footer>
    </main>
  );
}

function mergeReading(readings: SensorData[], next: SensorData): SensorData[] {
  return [...readings.filter(item => item.timestamp !== next.timestamp), next]
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .slice(-48);
}

function SummaryCard({ icon, label, value, detail, accent, compact = false }: { icon: React.ReactNode; label: string; value: string | number; detail: string; accent: string; compact?: boolean }) {
  return <article className={`summary-card ${accent}`}><span className="summary-icon">{icon}</span><div className="summary-label">{label}</div><strong className={compact ? "compact-value" : ""}>{value}</strong><span className="summary-detail">{detail}</span></article>;
}

function Metric({ label, value, unit, icon, tone }: { label: string; value: string | number; unit: string; icon: React.ReactNode; tone: string }) {
  return <div className="metric-card"><span className={`metric-icon ${tone}`}>{icon}</span><span className="metric-label">{label}</span><strong>{value}<small>{unit}</small></strong></div>;
}

function HealthRow({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return <div className="health-row"><span><i className={`mini-dot ${ok ? "online" : "offline"}`} />{label}</span><strong className={ok ? "healthy" : "unhealthy"}>{value}</strong></div>;
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="empty-state"><span className="empty-mark"><HomeIcon /></span><strong>{title}</strong><p>{detail}</p></div>;
}

function TrendChart({ readings }: { readings: SensorData[] }) {
  const width = 720;
  const height = 150;
  const points = (values: number[]) => {
    if (values.length < 2) return "";
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    return values.map((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - 12 - ((value - min) / range) * (height - 24);
      return `${x},${y}`;
    }).join(" ");
  };
  return <div className="chart-wrap" role="img" aria-label={`Recent temperature, humidity and MQ-2 readings across ${readings.length} samples`}>
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      <line className="gridline" x1="0" x2={width} y1="35" y2="35" />
      <line className="gridline" x1="0" x2={width} y1="75" y2="75" />
      <line className="gridline" x1="0" x2={width} y1="115" y2="115" />
      <polyline className="chart-line temperature-line" points={points(readings.map(row => row.temperatureC))} />
      <polyline className="chart-line humidity-line" points={points(readings.map(row => row.humidityPercent))} />
      <polyline className="chart-line mq2-line" points={points(readings.map(row => row.mq2Raw))} />
    </svg>
    <div className="chart-times"><span>{formatTime(readings[0]?.timestamp)}</span><span>{formatTime(readings.at(-1)?.timestamp)}</span></div>
  </div>;
}

function HomeIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m3.5 10 8.5-7 8.5 7v10.5h-6v-7h-5v7h-6V10Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="M2 10.5 12 2l10 8.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>; }
function DeviceIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4" stroke="currentColor" strokeWidth="1.7" /><path d="M8 12h.01M12 12h.01M16 12h.01M9 16h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>; }
function WifiIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 9a14 14 0 0 1 18 0M6.5 12.5a9 9 0 0 1 11 0M10 16a3.5 3.5 0 0 1 4 0M12 20h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>; }
function ShieldIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3 20 6v5c0 5-3.4 8.2-8 10-4.6-1.8-8-5-8-10V6l8-3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="m9 12 2 2 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function ActivityIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function BellIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function TemperatureIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 14.8V5a3 3 0 0 0-6 0v9.8a5 5 0 1 0 6 0Z" stroke="currentColor" strokeWidth="1.7" /><path d="M11 12v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>; }
function HumidityIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3S5 11 5 15a7 7 0 0 0 14 0c0-4-7-12-7-12Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="M9 16a3 3 0 0 0 3 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>; }
function AirIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 8h13a3 3 0 1 0-3-3M3 12h17a2 2 0 1 1-2 2M3 16h10a3 3 0 1 1-3 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>; }
function AlertIcon() { return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m12 3 9 17H3l9-17Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="M12 9v5M12 17h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>; }

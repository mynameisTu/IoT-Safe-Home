import type { Alert, Device, Health } from "./types";

interface Snapshot {
  devices: Device[];
  alerts: Alert[];
  mqtt?: string;
  persistence?: Health["persistence"];
}

interface RealtimeHandlers {
  onState: (state: "connecting" | "live" | "offline") => void;
  onSnapshot: (snapshot: Snapshot) => void;
  onDevice: (device: Device) => void;
  onSensor: (device: Device) => void;
  onAlert: (alert: Alert) => void;
  onPersistence: (status: Health["persistence"]) => void;
  onMqtt: (status: string | { state?: string }) => void;
}

export function connectRealtime(handlers: RealtimeHandlers): { disconnect: () => void } {
  let socket: WebSocket | undefined;
  let retryTimer = 0;
  let retryAttempt = 0;
  let disconnected = false;

  const connect = () => {
    if (disconnected) return;
    handlers.onState("connecting");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const connection = new WebSocket(`${protocol}//${window.location.host}/socket.io/?EIO=4&transport=websocket`);
    socket = connection;

    connection.addEventListener("message", event => {
      if (typeof event.data !== "string") return;
      const frame = event.data;
      if (frame.startsWith("0")) {
        connection.send("40");
        return;
      }
      if (frame.startsWith("2")) {
        connection.send(`3${frame.slice(1)}`);
        return;
      }
      if (frame.startsWith("40")) {
        retryAttempt = 0;
        handlers.onState("live");
        return;
      }
      if (!frame.startsWith("42")) return;
      try {
        const [eventName, payload] = JSON.parse(frame.slice(2)) as [string, unknown];
        switch (eventName) {
          case "system:snapshot":
            handlers.onSnapshot(payload as Snapshot);
            break;
          case "device:update":
            handlers.onDevice(payload as Device);
            break;
          case "sensor:update":
            handlers.onSensor(payload as Device);
            break;
          case "alert:new":
            handlers.onAlert(payload as Alert);
            break;
          case "persistence:status":
            handlers.onPersistence(payload as Health["persistence"]);
            break;
          case "mqtt:status":
            handlers.onMqtt(payload as string | { state?: string });
            break;
        }
      } catch {
        handlers.onState("offline");
      }
    });

    connection.addEventListener("close", () => {
      if (socket !== connection || disconnected) return;
      handlers.onState("offline");
      const waitMs = Math.min(30_000, 500 * 2 ** Math.min(retryAttempt, 6));
      retryAttempt += 1;
      retryTimer = window.setTimeout(connect, waitMs);
    });
    connection.addEventListener("error", () => connection.close());
  };

  connect();
  return {
    disconnect: () => {
      disconnected = true;
      window.clearTimeout(retryTimer);
      socket?.close();
    }
  };
}

/** Connects the running world to the agent daemon: triggers go out, finished features come in. */
import type { Trigger } from "../../../agents/queue";
import type { Metrics, SimClient, WorldInfo } from "./protocol";

const DAEMON = "http://localhost:5174";
/** The only page the daemon answers. */
const PAGE = "http://localhost:5173";
/** Ids of the features this browser has reloaded for. */
const APPLIED_KEY = "supereon.appliedFeatures";
/** Waits between attempts to reach a daemon that isn't running. The browser logs each failed one. */
const FIRST_RETRY_MS = 15_000;
const LAST_RETRY_MS = 5 * 60_000;
/** Vite notices changed files up to about a second late, and until then serves the old ones. */
const SETTLE_MS = 2000;

const appliedFeatures = (): string[] => JSON.parse(localStorage.getItem(APPLIED_KEY) ?? "[]");

export function connectDaemon(client: SimClient): void {
  if (location.origin !== PAGE) return;

  let world: WorldInfo | null = null;
  let metrics: Metrics | null = null;
  let connected = false;
  let retry = FIRST_RETRY_MS;
  let reloading = false;
  /** Events the daemon has answered: replaying the past reaches them again. */
  const sent = new Set<string>();

  client.onWorld((next) => {
    world = next;
    sent.clear();
  });
  client.onFrame((frame) => {
    metrics = frame.metrics;
  });
  client.onEvent((event) => {
    const key = `${event.code}@${event.year}`;
    if (event.kind !== "trigger" || !connected || !world || sent.has(key)) return;
    const { preset, seed, level } = world;
    const trigger: Trigger = { event: event.code, metrics, preset: preset.id, seed, level };
    fetch(`${DAEMON}/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(trigger),
    }).then(
      // A refusal (4xx, such as a full queue) is an answer too; only a daemon in trouble is asked again.
      ({ status }) => status < 500 && sent.add(key),
      () => {},
    );
  });

  function connect(): void {
    const source = new EventSource(`${DAEMON}/events`);
    source.onopen = () => {
      connected = true;
      retry = FIRST_RETRY_MS;
    };
    source.onerror = () => {
      connected = false;
      source.close();
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, LAST_RETRY_MS);
    };
    // Also sent for the newest feature on every connection, so one merged while the page was away isn't missed.
    source.addEventListener("reload", ({ data }: MessageEvent<string>) => {
      const { id, title }: { id: string; title: string } = JSON.parse(data);
      if (reloading || appliedFeatures().includes(id)) return;
      reloading = true;
      setTimeout(() => {
        client.prepareReload({ id, title }).then(
          () => {
            localStorage.setItem(APPLIED_KEY, JSON.stringify([...appliedFeatures(), id]));
            location.reload();
          },
          () => {
            // Reported through onError; the page keeps running the old code.
            reloading = false;
          },
        );
      }, SETTLE_MS);
    });
  }
  connect();
}

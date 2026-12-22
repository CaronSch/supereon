/** Connects the running world to the agent daemon: triggers go out, finished features come in. */
import type { Metrics, SimClient, WorldInfo } from "./protocol";

const DAEMON = "http://localhost:5174";
/** Waits between attempts to reach a daemon that isn't running. The browser logs each failed one. */
const FIRST_RETRY_MS = 15_000;
const LAST_RETRY_MS = 5 * 60_000;
/** Vite notices changed files up to about a second late, and until then serves the old ones. */
const SETTLE_MS = 2000;

export function connectDaemon(client: SimClient): void {
  let world: WorldInfo | null = null;
  let metrics: Metrics | null = null;
  let connected = false;
  let retry = FIRST_RETRY_MS;
  /** Events already sent: replaying the past reaches them again. */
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
    sent.add(key);
    const { preset, seed, level } = world;
    fetch(`${DAEMON}/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, metrics, preset: preset.id, seed, level }),
    }).catch(() => {});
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
    source.addEventListener("reload", ({ data }: MessageEvent<string>) => {
      const { id, title }: { id: string; title: string } = JSON.parse(data);
      setTimeout(() => {
        client.prepareReload({ id, title }).then(
          () => location.reload(),
          () => {}, // Reported through onError; the page keeps running the old code.
        );
      }, SETTLE_MS);
    });
  }
  connect();
}

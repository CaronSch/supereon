/**
 * Runs the feature loop: the page sends triggers, an agent builds a feature in a worktree, the gates
 * judge it, and the page is told to reload once it is merged and built.
 *
 * node agents/daemon.ts [--agent omp] [--every 6h] [--port 5174] [--config agents/config.json]
 */
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type Config, type Outcome, developFeature, makeRunDir, pastAutomaticRuns, removeLeftovers } from "./feature.ts";
import { killActive } from "./gates/exec.ts";
import { DAY, type Job, RunQueue, type Trigger, jobId, jobKey, limitReason, parseBacklog, parseInterval, parseTrigger } from "./queue.ts";

const PAGE = "http://localhost:5173";
const MAX_BODY = 256 * 1024;

const root = dirname(import.meta.dirname);
const { values: flags } = parseArgs({
  options: {
    every: { type: "string" },
    port: { type: "string", default: "5174" },
    config: { type: "string", default: join(root, "agents/config.json") },
    agent: { type: "string" },
  },
});
const every = flags.every && parseInterval(flags.every);
const config = JSON.parse(await readFile(flags.config, "utf8")) as Config;
config.agent = flags.agent ?? config.agent;
if (!config.agents[config.agent]) throw new Error(`Unknown agent "${config.agent}": use ${Object.keys(config.agents).join(" or ")}.`);

const pages = new Set<ServerResponse>();
const finished: { id: string; event: string; outcome: Outcome }[] = [];
let phase = "";
/** Sent to every page that connects, which may have missed it while it was away. */
let lastMerged: { id: string; title: string; summary: string } | null = null;
const automaticRuns = await pastAutomaticRuns(root);
let lastRefused: { event: string; at: string; reason: string } | null = null;

function broadcast(event: string, data: { id: string } & Record<string, unknown>): void {
  console.log(event, JSON.stringify(data));
  for (const page of pages) send(page, event, data);
}

function send(page: ServerResponse, event: string, data: object): void {
  page.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const queue = new RunQueue(config.queueLimit, async (job) => {
  const { id } = job;
  const event = jobKey(job);
  broadcast("started", { id, event });
  let outcome: Outcome;
  try {
    const runDir = await makeRunDir(root, id);
    outcome = await developFeature(root, config, job, runDir, (update) => {
      if ("phase" in update) phase = update.phase;
      else broadcast("gate", { id, name: update.gate, ok: update.ok, seconds: update.seconds, attempt: update.attempt });
    });
    await writeFile(join(runDir, "outcome.json"), JSON.stringify(outcome, null, 2));
  } catch (error) {
    outcome = { kind: "failed", reason: (error as Error).message };
  }
  phase = "";
  finished.unshift({ id, event, outcome });
  finished.splice(20);
  if (outcome.kind === "merged") {
    lastMerged = { id, title: outcome.title, summary: outcome.summary };
    broadcast("reload", lastMerged);
  } else broadcast("failed", { id, reason: outcome.reason });
});

function enqueue(trigger: Trigger): { status: number; body: object } {
  const now = new Date();
  const automatic = trigger.event !== "backlog";
  const reason = automatic && limitReason(automaticRuns, config.runsPerDay, now.getTime());
  if (reason) {
    lastRefused = { event: jobKey(trigger), at: now.toISOString(), reason };
    console.log("refused", JSON.stringify(lastRefused));
    return { status: 429, body: { queued: false, reason } };
  }
  const job: Job = { ...trigger, id: jobId(trigger, now) };
  const added = queue.add(job);
  if (added === "duplicate") return { status: 200, body: { queued: false, reason: "This is already waiting or running." } };
  if (added === "full") return { status: 429, body: { queued: false, reason: "The queue is full." } };
  if (automatic) automaticRuns.push(now.getTime());
  broadcast("queued", { id: job.id, event: jobKey(job) });
  return { status: 202, body: { queued: true, id: job.id } };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of request.setEncoding("utf8")) {
    text += chunk;
    if (text.length > MAX_BODY) throw new Error("body too large");
  }
  return JSON.parse(text);
}

const presets = async () =>
  (await readdir(join(root, "presets"))).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5));
const backlog = async () => parseBacklog(await readFile(join(root, "docs/BACKLOG.md"), "utf8"));

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const answer = (status: number, body: object) => {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  };
  const { origin, host } = request.headers;
  // The host check keeps out pages whose own domain name was pointed at this machine.
  if ((origin !== undefined && origin !== PAGE) || !/^(localhost|127\.0\.0\.1):\d+$/.test(host ?? "")) {
    return answer(403, { error: "Only the sandbox page may use this." });
  }
  response.setHeader("Access-Control-Allow-Origin", PAGE);
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

  switch (`${request.method} ${request.url}`) {
    case "OPTIONS /trigger":
    case "OPTIONS /backlog":
      response.writeHead(204).end();
      return;
    case "GET /events":
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      response.flushHeaders();
      if (lastMerged) send(response, "reload", lastMerged);
      pages.add(response);
      response.on("close", () => pages.delete(response));
      return;
    case "GET /status": {
      const show = (job: Job) => ({ id: job.id, event: jobKey(job) });
      return answer(200, {
        running: queue.running && { ...show(queue.running), phase },
        queue: queue.waiting.map(show),
        finished,
        automaticRuns: {
          last24Hours: automaticRuns.filter((time) => time > Date.now() - DAY).length,
          limit: config.runsPerDay,
          lastRefused,
        },
        backlog: await backlog(),
      });
    }
    case "POST /trigger":
    case "POST /backlog": {
      let body: unknown;
      try {
        body = await readJson(request);
      } catch (error) {
        return answer(400, { error: (error as Error).message });
      }
      if (request.url === "/backlog") {
        const { item } = (body ?? {}) as { item?: unknown };
        const items = (await backlog()).map((entry) => entry.item);
        if (typeof item !== "string" || !items.includes(item)) {
          return answer(404, { error: `item must be one of ${items.join(", ")}` });
        }
        body = { ...(body as object), event: "backlog" };
      }
      const trigger = parseTrigger(body, await presets());
      if ("problem" in trigger) return answer(400, { error: trigger.problem });
      if (request.url === "/trigger" && trigger.event === "backlog") return answer(400, { error: "use /backlog" });
      const { status, body: result } = enqueue(trigger);
      return answer(status, result);
    }
    default:
      return answer(404, { error: "not found" });
  }
}

const server = createServer((request, response) => {
  handle(request, response).catch((error: Error) => {
    console.error(error);
    response.writeHead(500).end();
  });
});
server.listen(Number(flags.port), "127.0.0.1", async () => {
  await removeLeftovers(root);
  console.log(`Agent daemon on http://localhost:${flags.port}`);
  if (every) setInterval(() => enqueue({ event: "schedule", preset: "earth", seed: 1, level: 5 }), every);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    killActive();
    process.exit(0);
  });
}

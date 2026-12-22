export interface Trigger {
  /** Event code of the simulation's observer, "backlog" or "schedule". */
  event: string;
  /** Slug in docs/BACKLOG.md when the event is "backlog". */
  item?: string;
  metrics?: unknown;
  preset: string;
  seed: number;
  level: number;
}

export interface Job extends Trigger {
  id: string;
}

export type Added = "queued" | "duplicate" | "full";

/** Runs one job at a time. A trigger that is already waiting or running is not added again. */
export class RunQueue {
  running: Job | null = null;
  readonly waiting: Job[] = [];
  readonly #limit: number;
  readonly #work: (job: Job) => Promise<void>;

  constructor(limit: number, work: (job: Job) => Promise<void>) {
    this.#limit = limit;
    this.#work = work;
  }

  add(job: Job): Added {
    const key = jobKey(job);
    if ([this.running, ...this.waiting].some((other) => other && jobKey(other) === key)) return "duplicate";
    if (this.waiting.length >= this.#limit) return "full";
    this.waiting.push(job);
    // Later, so that the caller can announce the job before it starts.
    queueMicrotask(() => this.#next());
    return "queued";
  }

  #next(): void {
    if (this.running) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.running = job;
    void this.#work(job).finally(() => {
      this.running = null;
      this.#next();
    });
  }
}

export function jobKey(trigger: Trigger): string {
  return trigger.item ? `${trigger.event}:${trigger.item}` : trigger.event;
}

export function jobId(trigger: Trigger, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-");
  return `${stamp}-${slug(trigger.item ?? trigger.event)}`;
}

/** The time in a job id, in milliseconds. */
export function jobTime(id: string): number {
  const [, year, month, day, hour, minute, second] = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-/.exec(id) ?? [];
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

export const DAY = 86_400_000;

/** Why one more automatic run is refused, or null. `runs` are the times of the earlier ones. */
export function limitReason(runs: number[], perDay: number, now: number): string | null {
  const recent = runs.filter((time) => time > now - DAY).sort((a, b) => a - b);
  if (recent.length < perDay) return null;
  const limit = `The limit of ${perDay} automatic runs in 24 hours is reached`;
  if (perDay === 0) return `${limit}.`;
  return `${limit}; the next is possible after ${new Date(recent.at(-perDay)! + DAY).toISOString()}.`;
}

/** "stagnantDiversity" becomes "stagnant-diversity". */
export function slug(text: string): string {
  return text
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
}

/** Checks a request body from the page. The values end up in command lines and file names. */
export function parseTrigger(body: unknown, presets: string[]): Trigger | { problem: string } {
  const { event, item, metrics, preset = "earth", seed = 1, level = 5 } = (body ?? {}) as Record<string, unknown>;
  if (typeof event !== "string" || !/^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(event)) return { problem: "event must be a short code" };
  if (event === "backlog" ? typeof item !== "string" : item !== undefined) return { problem: "item belongs to backlog runs" };
  if (typeof preset !== "string" || !presets.includes(preset)) return { problem: `unknown preset; there are ${presets.join(", ")}` };
  if (!Number.isSafeInteger(seed) || (seed as number) < 0) return { problem: "seed must be a whole number" };
  if (!Number.isSafeInteger(level) || (level as number) < 0) return { problem: "level must be a whole number" };
  return { event, item: item as string | undefined, metrics, preset, seed: seed as number, level: level as number };
}

/** Items of docs/BACKLOG.md: headings of the form "## slug: Title". */
export function parseBacklog(markdown: string): { item: string; title: string }[] {
  return [...markdown.matchAll(/^## ([a-z0-9-]+): (.+)$/gm)].map((match) => ({ item: match[1]!, title: match[2]! }));
}

/** "45m", "6h" or "1d" in milliseconds, at most 24 days. */
export function parseInterval(text: string): number {
  const match = /^(\d+)([mhd])$/.exec(text);
  if (!match || match[1] === "0") throw new Error(`"${text}" is not an interval such as 45m, 6h or 1d`);
  const milliseconds = Number(match[1]) * { m: 60_000, h: 3_600_000, d: DAY }[match[2] as "m" | "h" | "d"];
  // Timers hold 32 bits; a longer one would fire at once, again and again.
  if (milliseconds > 2 ** 31 - 1) throw new Error(`"${text}" is too long; the limit is 24d`);
  return milliseconds;
}

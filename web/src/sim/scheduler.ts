import { YEARS_PER_STEP } from "./protocol";

/** Longest time one batch of steps may keep the worker from handling messages. */
const BUDGET_MS = 16;

/** Decides how many steps to run now, given the requested speed and how long steps take. Times are in ms. */
export class Scheduler {
  private speed = Infinity;
  private owed = 0;
  private last = 0;
  private msPerStep = BUDGET_MS;

  start(now: number): void {
    this.owed = 0;
    this.last = now;
  }

  setSpeed(yearsPerSecond: number, now: number): void {
    this.accrue(now);
    this.speed = yearsPerSecond;
    // Steps owed at an old, unlimited speed must not run at the new one.
    this.owed = Math.min(this.owed, 1);
  }

  /** How many steps fit in one time budget. */
  fit(): number {
    return Math.max(1, Math.floor(BUDGET_MS / this.msPerStep));
  }

  due(now: number): number {
    this.accrue(now);
    return Math.min(Math.floor(this.owed), this.fit());
  }

  /** Reports a finished batch. */
  ran(steps: number, ms: number): void {
    this.owed = Math.max(0, this.owed - steps);
    this.msPerStep += 0.2 * (Math.max(ms / steps, 0.001) - this.msPerStep);
  }

  /** ms until the next step is due. */
  delay(): number {
    return this.owed >= 1 ? 0 : ((1 - this.owed) * YEARS_PER_STEP * 1000) / this.speed;
  }

  private accrue(now: number): void {
    const elapsed = now - this.last;
    this.last = now;
    // A machine that can't keep up runs slower than asked; it must not save up steps for later.
    const most = this.fit() + 1;
    if (this.speed === Infinity) this.owed = most;
    else this.owed = Math.min(this.owed + (elapsed * this.speed) / (YEARS_PER_STEP * 1000), most);
  }
}

/** Steps per second over about the last second. */
export class RateMeter {
  private total = 0;
  private samples: { time: number; total: number }[] = [];

  start(now: number): void {
    this.samples = [{ time: now, total: this.total }];
  }

  add(steps: number, now: number): void {
    this.total += steps;
    this.samples.push({ time: now, total: this.total });
    while (this.samples.length > 2 && this.samples[1].time <= now - 1000) this.samples.shift();
  }

  rate(): number {
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last || last.time === first.time) return 0;
    return ((last.total - first.total) * 1000) / (last.time - first.time);
  }
}

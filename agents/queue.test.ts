import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, type Job, RunQueue, jobId, jobTime, limitReason, parseBacklog, parseInterval, parseTrigger, slug } from "./queue.ts";

const job = (event: string, item?: string): Job => ({ id: `${event}-${item}`, event, item, preset: "earth", seed: 1, level: 5 });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("runs one job at a time and in order", async () => {
  const started: string[] = [];
  const finish: (() => void)[] = [];
  const queue = new RunQueue(5, (current) => {
    started.push(current.event);
    return new Promise<void>((resolve) => finish.push(resolve));
  });
  queue.add(job("a"));
  queue.add(job("b"));
  await settle();
  assert.deepEqual(started, ["a"]);
  finish[0]!();
  await settle();
  assert.deepEqual(started, ["a", "b"]);
  finish[1]!();
  await settle();
  assert.equal(queue.running, null);
});

test("refuses duplicates of waiting and running jobs, and more than the limit", async () => {
  const queue = new RunQueue(2, () => new Promise(() => {}));
  assert.equal(queue.add(job("a")), "queued");
  assert.equal(queue.add(job("a")), "duplicate");
  await settle();
  assert.equal(queue.add(job("a")), "duplicate");
  assert.equal(queue.add(job("backlog", "reefs")), "queued");
  assert.equal(queue.add(job("backlog", "fire")), "queued");
  assert.equal(queue.add(job("backlog", "reefs")), "duplicate");
  assert.equal(queue.add(job("b")), "full");
});

test("rejects trigger values that must not reach a command line or a file name", () => {
  const good = { event: "stagnantDiversity", preset: "earth", seed: 3, level: 5, metrics: { year: 1 } };
  assert.deepEqual(parseTrigger(good, ["earth"]), { ...good, item: undefined });
  for (const bad of [
    null,
    { ...good, event: "../../x" },
    { ...good, event: "--flag" },
    { ...good, preset: "../secrets" },
    { ...good, seed: "1; rm" },
    { ...good, seed: -1 },
    { ...good, item: "reefs" },
    { ...good, level: 2.5 },
  ]) {
    assert.ok("problem" in parseTrigger(bad, ["earth"]), JSON.stringify(bad));
  }
});

test("reads names, backlog headings and intervals", () => {
  assert.equal(slug("stagnantDiversity"), "stagnant-diversity");
  assert.deepEqual(parseBacklog("# Backlog\n\n## reefs: Reefs\ntext\n## Not an item\n"), [{ item: "reefs", title: "Reefs" }]);
  assert.equal(parseInterval("6h"), 21_600_000);
  assert.throws(() => parseInterval("0m"));
  assert.throws(() => parseInterval("6"));
  assert.equal(parseInterval("24d"), 24 * DAY);
  assert.throws(() => parseInterval("25d"));
});

test("limits automatic runs over a rolling day", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const hoursAgo = (hours: number) => now - hours * 3_600_000;
  assert.equal(limitReason([hoursAgo(30), hoursAgo(24), hoursAgo(1)], 2, now), null);
  // The older of the two recent runs is the one that has to pass out of the window.
  assert.match(limitReason([hoursAgo(1), hoursAgo(20), hoursAgo(30)], 2, now)!, /after 2026-12-22T16:00/);
  assert.equal(limitReason([hoursAgo(1), hoursAgo(20)], 2, hoursAgo(20) + DAY), null);
  assert.ok(limitReason([], 0, now));
  assert.equal(jobTime(jobId(job("stagnantDiversity"), new Date(now))), now);
});

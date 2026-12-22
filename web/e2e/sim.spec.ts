import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";

const ROOT = new URL("../..", import.meta.url).pathname;

async function open(page: Page): Promise<boolean> {
  await page.goto("/e2e/sim.html");
  await page.waitForFunction(() => "sim" in window);
  return page.evaluate(() => window.sim.client.resumed());
}

const newWorld = (page: Page, level: number, preset = "earth") =>
  page.evaluate(
    async (options) => {
      const world = await window.sim.client.newWorld({ ...options, seed: 1 });
      return { cellCount: world.cellCount, positions: world.positions.length };
    },
    { preset, level },
  );

const hash = (page: Page) => page.evaluate(() => window.sim.client.stateHash());
const errors = (page: Page) => page.evaluate(() => window.sim.seen.errors);
const status = (page: Page) => page.evaluate(() => window.sim.seen.status!);

/** Plays at full speed until at least `year`, pauses, and returns the year reached. */
async function playPast(page: Page, year: number): Promise<number> {
  await page.evaluate(() => {
    window.sim.client.setSpeed(Infinity);
    window.sim.client.play();
  });
  await page.waitForFunction((year) => window.sim.seen.year >= year, year);
  return page.evaluate(async () => {
    window.sim.client.pause();
    const cell = await window.sim.client.cellDetail(0);
    return cell.year;
  });
}

async function seek(page: Page, year: number): Promise<void> {
  await page.evaluate((year) => window.sim.client.seek(year), year);
  const reached = await page.evaluate(async () => (await window.sim.client.cellDetail(0)).year);
  expect(reached).toBe(year);
}

test("the browser and native builds give the same state for every preset @hash", async ({ page }) => {
  const steps = 1500;
  const level = 3;
  const native = (preset: string) => {
    const args = ["hash", "--preset", preset, "--seed", "1", "--level", String(level), "--steps", String(steps)];
    return execFileSync("cargo", ["run", "--quiet", "--release", "-p", "sim-cli", "--", ...args], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
  };

  expect(await open(page)).toBe(false);
  const presets = await page.evaluate(async () => (await window.sim.client.presets()).map((preset) => preset.id));
  expect(presets).toHaveLength(6);
  for (const preset of presets) {
    expect(await newWorld(page, level, preset)).toEqual({ cellCount: 642, positions: 3 * 642 });
    const wasm = await page.evaluate(async (steps) => {
      for (let i = 0; i < steps; i++) window.sim.client.stepOnce();
      return window.sim.client.stateHash();
    }, steps);
    expect(wasm, preset).toBe(native(preset));
  }
});

test("rewinding and playing on repeats history, until the past is changed", async ({ page }) => {
  await open(page);
  await newWorld(page, 2);
  await playPast(page, 2_000_000);
  await page.evaluate(() => window.sim.client.triggerAsteroid(40, 60));
  const middle = await playPast(page, 5_000_000);
  const middleHash = await hash(page);
  const end = await playPast(page, 21_000_000);
  const endHash = await hash(page);
  await expect.poll(async () => (await status(page)).snapshotYears).toEqual([0, 10_000_000, 20_000_000]);

  await seek(page, middle);
  expect(await hash(page)).toBe(middleHash);
  expect(await status(page)).toMatchObject({ playing: false, seeking: null, presentYear: end });
  await seek(page, end);
  expect(await hash(page)).toBe(endHash);

  // Stopping a rewind, also while its snapshot loads, leaves the world paused at the year it got to.
  const stopped = await page.evaluate(async (end) => {
    const { client } = window.sim;
    const years = [];
    for (const wait of [0, 300]) {
      const seeking = client.seek(9_000_000);
      await new Promise((resolve) => setTimeout(resolve, wait));
      client.stopSeek();
      await seeking;
      years.push((await client.cellDetail(0)).year);
      await client.seek(end);
    }
    return years;
  }, end);
  expect(stopped[0]).toBeLessThan(9_000_000);
  expect(stopped[1]).toBeLessThan(9_000_000);
  expect(stopped[1]).toBeGreaterThan(0);

  await seek(page, 1_000_000);
  await page.evaluate(() => window.sim.client.triggerAsteroid(100, 60));
  await expect.poll(async () => (await status(page)).snapshotYears).toEqual([0]);
  expect((await status(page)).presentYear).toBe(1_000_000);
  // Reaching the old middle on the new timeline: the first asteroid no longer falls.
  await playPast(page, middle);
  await seek(page, middle);
  const changed = await hash(page);
  expect(changed).not.toBe(middleHash);
  await seek(page, 500_000);
  await seek(page, middle);
  expect(await hash(page)).toBe(changed);
  expect(await errors(page)).toEqual([]);
});

test("the world survives a reload with a new feature", async ({ page }) => {
  await open(page);
  await newWorld(page, 2);
  await playPast(page, 1_000_000);
  await page.evaluate(() => {
    window.sim.client.setSpeed(20_000);
    window.sim.client.play();
  });
  const saved = await page.evaluate(async () => {
    const { client } = window.sim;
    await client.prepareReload({ id: "volcanoes", title: "Volcanoes" });
    return { year: (await client.cellDetail(0)).year, hash: await client.stateHash() };
  });

  await page.reload();
  await page.waitForFunction(() => "sim" in window);
  expect(await page.evaluate(() => window.sim.client.resumed())).toBe(true);
  await expect.poll(async () => (await status(page)).playing).toBe(true);
  expect(await status(page)).toMatchObject({ targetSpeed: 20_000, snapshotYears: [saved.year] });
  const feature = await page.evaluate(async () => (await window.sim.client.events()).at(-1));
  expect(feature).toMatchObject({ kind: "feature", year: saved.year });
  await page.waitForFunction((year) => window.sim.seen.year > year, saved.year);
  await seek(page, saved.year);
  expect(await hash(page)).toBe(saved.hash);
  expect(await errors(page)).toEqual([]);

  // A plain reload carries on too, paused, even when the note for a feature reload is damaged.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle("snapshots");
    const file = await (await directory.getFileHandle("reload.json", { create: true })).createWritable();
    await file.write('{"feature":');
    await file.close();
  });
  await page.reload();
  await page.waitForFunction(() => "sim" in window);
  expect(await page.evaluate(() => window.sim.client.resumed())).toBe(true);
  expect(await status(page)).toMatchObject({ playing: false, presentYear: saved.year });
  expect(await errors(page)).toEqual([expect.stringContaining("damaged")]);
});

test("the clock keeps the requested speed", async ({ page }) => {
  await open(page);
  await newWorld(page, 2);
  await page.evaluate(() => {
    window.sim.client.setSpeed(100_000);
    window.sim.client.play();
  });
  await page.waitForTimeout(2500);
  const { achievedSpeed } = await status(page);
  expect(achievedSpeed).toBeGreaterThan(95_000);
  expect(achievedSpeed).toBeLessThan(105_000);
});

// E2E_THREADS=4,8,12 compares thread counts; by default the client picks.
for (const threadCount of process.env.E2E_THREADS?.split(",").map(Number) ?? [null]) {
  test(`full speed on the full grid, ${threadCount ?? "default"} threads @speed`, async ({ page }) => {
    if (threadCount !== null) {
      await page.addInitScript((cores) => {
        Object.defineProperty(navigator, "hardwareConcurrency", { value: cores });
      }, threadCount + 2);
    }
    await open(page);
    expect(await newWorld(page, 5)).toMatchObject({ cellCount: 10_242 });
    await page.evaluate(() => {
      window.sim.client.setSpeed(Infinity);
      window.sim.client.play();
    });
    await page.waitForTimeout(6000);
    const { stepsPerSecond, threads } = await status(page);
    const { frames, year } = await page.evaluate(() => window.sim.seen);
    console.log(`level 5: ${stepsPerSecond.toFixed(0)} steps/s with ${threads} threads; year ${year}, ${frames} frames in 6 s`);
    expect(stepsPerSecond).toBeGreaterThan(0);
    expect(await errors(page)).toEqual([]);
  });
}

import { expect, type Page, test, type TestInfo } from "@playwright/test";

/** Collects what must not happen while a test runs. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const { url } = message.location();
    // The agent daemon may be off, and Vite's client complains that its socket is.
    if (url.startsWith("http://localhost:5174/") || url.includes("/@vite/client")) return;
    errors.push(`${message.text()} (${url})`);
  });
  return errors;
}

/** Keeps a full screenshot in test-results and checks that the middle of the page, free of panels, shows something. */
async function expectPicture(page: Page, info: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: info.outputPath(`${name}.png`) });

  const { width, height } = page.viewportSize()!;
  const middle = await page.screenshot({ clip: { x: 290, y: 90, width: width - 290 - 350, height: height - 90 - 190 } });
  const deviation = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < data.length; i += 4) {
      const light = (data[i] + data[i + 1] + data[i + 2]) / 3;
      sum += light;
      squares += light * light;
    }
    const pixels = data.length / 4;
    return Math.sqrt(squares / pixels - (sum / pixels) ** 2);
  }, middle.toString("base64"));
  expect(deviation, `${name} is almost one flat colour`).toBeGreaterThan(4);
}

const year = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const stop = window.__supereon.client.onFrame((frame) => {
          resolve(frame.metrics.year);
          queueMicrotask(() => stop());
        });
      }),
  );

test("every zoom level draws a living world", async ({ page }, info) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await page.waitForFunction(() => window.__supereon?.planet);
  const play = page.getByRole("button", { name: "Pause", exact: true });
  await expect(play).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Earth-like" })).toBeVisible();

  await page.getByRole("slider", { name: "Speed" }).fill("61");
  await expect.poll(() => year(page), { timeout: 60_000 }).toBeGreaterThan(2_000_000);
  await expectPicture(page, info, "planet");

  // Region: fly to the cell with the most populations and pick it.
  await page.evaluate(() => {
    const { client, planet } = window.__supereon;
    const stop = client.onFrame(({ richness }) => {
      planet!.flyTo(richness.indexOf(Math.max(...richness)), "region");
      queueMicrotask(() => stop());
    });
  });
  await expect(page.getByText("Limited in the region view")).toBeVisible();
  await page.waitForTimeout(2500);
  await page.getByLabel("The planet").click();
  const cell = page.getByRole("region", { name: "Selected cell" });
  await expect(cell.getByRole("heading").first()).toBeVisible();
  await cell.getByTitle("Show where this species lives").first().click();
  await expect(page.getByRole("region", { name: "Watched species" })).toBeVisible();
  await page.waitForTimeout(1500);
  await expectPicture(page, info, "region");

  // Ecosystem: the clock stops, and runs again afterwards.
  await cell.getByRole("button", { name: "Look closer" }).click();
  await page.waitForFunction(() => window.__supereon.ecosystem);
  await expect(page.getByText("Clock stopped")).toBeVisible();
  await page.waitForTimeout(2500);
  await expectPicture(page, info, "ecosystem");
  const before = await year(page);
  await page.waitForTimeout(500);
  expect(await year(page)).toBe(before);
  await page.getByRole("button", { name: "Back to the globe" }).click();
  await expect.poll(() => year(page)).toBeGreaterThan(before);

  await page.getByRole("button", { name: "Tree of life" }).click();
  await expect(page.getByRole("heading", { name: "Tree of life" })).toBeVisible();
  await page.waitForTimeout(2500);
  await expectPicture(page, info, "tree-of-life");
  await page.keyboard.press("Escape");

  // Why species died out: the world's totals, then the colours of the tree.
  await expect(page.getByRole("heading", { name: "Why species died out" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Tree of life" }).click();
  await page.getByRole("button", { name: "Cause of extinction" }).click();
  await expect(page.getByRole("region", { name: "Tree of life" }).getByText("Alive", { exact: true })).toBeVisible();
  await expectPicture(page, info, "tree-by-cause");
  await page.keyboard.press("Escape");

  // Going back in time.
  const timeline = page.getByRole("slider", { name: "Timeline" });
  const box = (await timeline.boundingBox())!;
  const present = await year(page);
  await timeline.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(page.getByText("Paused")).toBeVisible({ timeout: 60_000 });
  expect(await year(page)).toBeLessThan(present);

  expect(errors).toEqual([]);
  await expect(page.getByRole("alert")).toBeEmpty();
});

test("a new world replaces the old one", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: 60_000 });
  // A cell of the big grid that does not exist on the small one.
  await page.evaluate(() => window.__supereon.planet!.flyTo(9000, "planet"));
  await page.waitForTimeout(1500);
  await page.getByLabel("The planet").click();
  const cell = page.getByRole("region", { name: "Selected cell" });
  await expect(cell).toBeVisible();
  await page.getByRole("button", { name: "New world" }).click();
  const dialog = page.getByRole("dialog", { name: "New world" });
  const card = dialog.getByRole("radiogroup", { name: "Kind of world" }).locator("label").nth(1);
  const name = await card.locator("strong").innerText();
  await card.click();
  await dialog.getByRole("spinbutton", { name: "Seed" }).fill("7");
  await dialog.getByRole("radio", { name: "Fast" }).check();
  await dialog.getByRole("button", { name: "Create world" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("Seed 7, 642 cells")).toBeVisible();
  await expect(cell).toBeHidden();

  // Two asteroids in ever earlier pasts: each one replaces the history after it, notices included.
  await page.getByRole("slider", { name: "Speed" }).fill("61");
  await expect.poll(() => year(page), { timeout: 60_000 }).toBeGreaterThan(3_000_000);
  await page.getByLabel("The planet").click();
  await cell.getByTitle("Show where this species lives").first().click();
  const timeline = page.getByRole("slider", { name: "Timeline" });
  const impact = page.getByRole("status").getByText("An asteroid 10 km across hit the planet.");
  let before = Infinity;
  for (const share of [0.5, 0.3]) {
    const box = (await timeline.boundingBox())!;
    await timeline.click({ position: { x: box.width * share, y: box.height / 2 } });
    await expect(page.getByText("Paused")).toBeVisible({ timeout: 60_000 });
    await cell.getByRole("button", { name: "Asteroid" }).click();
    await cell.getByRole("button", { name: "Drop it here" }).click();
    await page.keyboard.press("Space");
    await expect(impact).toBeVisible();
    await expect(impact).toHaveCount(1);
    const now = await year(page);
    expect(now).toBeLessThan(before);
    before = now;
  }
  await expect(page.getByRole("alert")).toBeEmpty();
  expect(errors).toEqual([]);
});

import { expect, type Page, test } from "@playwright/test";
import { parseTrigger } from "../../agents/queue";
import type { Metrics, SimClient, SimEvent, WorldInfo } from "../src/sim/protocol";

const PAGE = "http://localhost:5173";
const FEATURE = { id: "20260101-volcanoes", title: "Volcanoes" };

/** Opens a page that looks like the real one to `reload.ts`, with a client that only takes notes. */
async function open(page: Page, baseURL: string, origin: string): Promise<void> {
  await page.route(`${PAGE}/**`, async (route) => {
    const url = route.request().url().replace(PAGE, baseURL);
    await route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.route(`${origin}/blank.html`, (route) => route.fulfill({ contentType: "text/html", body: "" }));
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", async () => {
      const { connectDaemon } = await import("/src/sim/reload.ts" as string);
      const client: Partial<SimClient> = {
        onWorld: (callback) => {
          callback({ preset: { id: "earth" }, seed: 1, level: 5 } as WorldInfo);
          return () => {};
        },
        onFrame: (callback) => {
          callback({ metrics: { year: 5000 } as Metrics } as Parameters<typeof callback>[0]);
          return () => {};
        },
        onEvent: (callback) => {
          const event: SimEvent = { seq: 1, year: 5000, kind: "trigger", code: "stagnantDiversity", text: "Stuck." };
          Object.assign(window, { trigger: () => callback(event) });
          return () => {};
        },
        prepareReload: async ({ id }) => {
          sessionStorage.setItem("prepared", `${sessionStorage.getItem("prepared") ?? ""}${id};`);
        },
      };
      connectDaemon(client);
      Object.assign(window, { ready: true });
    });
  });
  await page.goto(`${origin}/blank.html`);
  await page.waitForFunction(() => "ready" in window);
}

test("the page talks to the daemon only from its own address", async ({ page, baseURL }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await open(page, baseURL!, baseURL!);
  await page.waitForTimeout(300);
  expect(requests.filter((url) => url.includes(":5174"))).toEqual([]);
});

test("a feature is loaded once and a trigger is sent until it is answered", async ({ page, baseURL }) => {
  // A daemon that reports its newest feature on every connection.
  await page.addInitScript((feature) => {
    window.EventSource = class extends EventTarget {
      onopen = () => {};
      constructor() {
        super();
        setTimeout(() => {
          this.onopen();
          this.dispatchEvent(new MessageEvent("reload", { data: JSON.stringify(feature) }));
          Object.assign(window, { connected: true });
        });
      }
    } as unknown as typeof EventSource;
  }, FEATURE);
  const headers = { "Access-Control-Allow-Origin": PAGE, "Access-Control-Allow-Headers": "Content-Type" };
  const bodies: unknown[] = [];
  await page.route("http://localhost:5174/trigger", (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    bodies.push(route.request().postDataJSON());
    return bodies.length === 1 ? route.abort() : route.fulfill({ status: 429, headers, json: { queued: false } });
  });

  await open(page, baseURL!, PAGE);
  await page.waitForFunction(() => "connected" in window);
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => (window as unknown as { trigger(): void }).trigger());
    await page.waitForTimeout(150);
  }
  expect(bodies).toHaveLength(2);
  expect(parseTrigger(bodies[1], ["earth"])).toEqual({
    event: "stagnantDiversity",
    metrics: { year: 5000 },
    preset: "earth",
    seed: 1,
    level: 5,
  });

  await page.waitForEvent("load");
  // Longer than the page waits before it reloads.
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => sessionStorage.getItem("prepared"))).toBe(`${FEATURE.id};`);
});

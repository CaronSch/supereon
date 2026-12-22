import { defineConfig } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 5183);

export default defineConfig({
  testDir: "e2e",
  // Every spec wants all cores for its own simulation.
  workers: 1,
  timeout: 120_000,
  use: {
    baseURL: `http://localhost:${port}`,
    // The full browser in headless mode; the default headless shell has no WebGPU.
    channel: "chromium",
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    // The development server may be running from this checkout too.
    command: `bunx vite --port ${port} --bypass-lock`,
    port,
    // A server that already runs may belong to another checkout.
    reuseExistingServer: false,
  },
});

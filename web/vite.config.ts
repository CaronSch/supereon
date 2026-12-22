import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

// Threaded wasm needs SharedArrayBuffer, which needs a cross-origin isolated page.
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [svelte()],
  worker: { format: "es" },
  build: { target: "esnext" },
  // The page reloads itself after saving the world (see src/sim/reload.ts); Vite must not do it first.
  server: { port: 5173, strictPort: true, headers, hmr: false, ws: false },
  preview: { port: 5173, strictPort: true, headers },
});

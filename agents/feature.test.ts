import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeBlockers, toolEnv } from "./feature.ts";

test("agents do not run inside the terminal's own claude session", () => {
  const env = toolEnv({
    PATH: "/Users/x/.cmuxterm/cmux-cli-shims/1:/Applications/cmux.app/Contents/Resources/bin:/usr/bin",
    CMUX_SURFACE_ID: "1",
    CLAUDECODE: "1",
    ANTHROPIC_API_KEY: "kept",
  });
  assert.ok(!/cmux/.test(env.PATH!));
  assert.ok(env.PATH!.split(":").some((path) => path.endsWith("/.local/bin")));
  assert.deepEqual([env.CMUX_SURFACE_ID, env.CLAUDECODE, env.ANTHROPIC_API_KEY], [undefined, undefined, "kept"]);
});

test("uncommitted build inputs and files of the merge block it, other files do not", () => {
  const uncommitted = ["docs/ARCHITECTURE.md", "docs/BACKLOG.md", "web/src/App.svelte", "Cargo.lock"];
  assert.deepEqual(mergeBlockers(uncommitted, ["docs/BACKLOG.md", "crates/sim-core/src/world.rs"]), [
    "docs/BACKLOG.md",
    "web/src/App.svelte",
    "Cargo.lock",
  ]);
});

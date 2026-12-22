import assert from "node:assert/strict";
import { test } from "node:test";
import { checkHistory, finalMetrics, lifeProblem, oldCodeProblem, parseChanges, speedProblem } from "./decide.ts";

const change = (status: string, path: string, mode = "100644") => ({ status, path, mode });
const check = change("A", "agents/acceptance/reefs.sh");
const spec = change("A", "web/e2e/reefs.spec.ts");
const code = change("M", "crates/sim-core/src/world.rs");
const history = (...commits: ReturnType<typeof change>[][]) =>
  checkHistory(commits, ["agents/", "clippy.toml"], ["web/e2e/"]);

test("accepts a check, with or without its specs, and then the feature", () => {
  assert.deepEqual(history([check], [code]), { check: check.path, files: [check.path] });
  assert.deepEqual(history([change("A", check.path, "100755"), spec], [code]), {
    check: check.path,
    files: [check.path, spec.path],
  });
  // A spec that came with the feature is the agent's own to correct.
  assert.ok("check" in history([check], [code, spec], [change("M", spec.path)]));
});

test("rejects a branch without a proper first commit", () => {
  for (const commits of [
    [],
    [[code], [check]],
    [[check, code]],
    [[spec], [check]],
    [[check, change("A", "agents/acceptance/other.sh")]],
    [[check, change("M", "web/e2e/ui.spec.ts")]],
    [[change("M", check.path)], [code]],
    [[change("A", check.path, "120000")], [code]],
    [[check, change("A", spec.path, "120000")], [code]],
    [[change("A", "agents/acceptance/../gates/x.sh")]],
  ]) {
    assert.ok("problem" in history(...commits), JSON.stringify(commits));
  }
});

test("rejects changes to the check, the gates and existing specs, even when undone later", () => {
  for (const bad of [
    change("M", check.path),
    change("M", spec.path),
    change("D", "agents/gates/config.json"),
    change("A", "agents/gates/extra.ts"),
    change("M", "clippy.toml"),
    change("M", "web/e2e/ui.spec.ts"),
  ]) {
    const verdict = history([check, spec], [code, bad], [code]);
    assert.ok("problem" in verdict && verdict.problem.includes(bad.path), bad.path);
  }
});

test("reads git's list of changes, whatever is in a path", () => {
  const raw = ':000000 120000 00 11 A\0a "b"\tc.txt\0:100644 000000 11 00 D\0d\0';
  assert.deepEqual(parseChanges(raw), [change("A", 'a "b"\tc.txt', "120000"), change("D", "d", "000000")]);
});

test("only exit code 1 counts as a missing feature", () => {
  assert.equal(oldCodeProblem({ code: 1, timedOut: false, output: "1 failed" }), null);
  assert.ok(oldCodeProblem({ code: 1, timedOut: false, output: "Error: No tests found.\n" }));
  // Passing, a jq error, a build failure in cargo, an unknown command, a signal and a timeout.
  for (const code of [0, 2, 101, 127, null]) assert.ok(oldCodeProblem({ code, timedOut: false, output: "" }), String(code));
  assert.ok(oldCodeProblem({ code: 1, timedOut: true, output: "" }));
});

test("speed must hold against the base and the absolute floor", () => {
  const floor = { minShareOfBase: 0.8, minStepsPerSecond: 100 };
  assert.equal(speedProblem(200, 160, floor), null);
  assert.match(speedProblem(200, 159, floor)!, /80%/);
  assert.match(speedProblem(90, 95, floor)!, /floor/);
  assert.ok(speedProblem(200, NaN, floor));
});

test("life must survive within bounds", () => {
  const bounds = { minLivingSpecies: 3, maxLivingSpecies: 100, minOccupied: 0.1 };
  const good = { year: 5e7, livingSpecies: 40, occupied: 0.9, biomass: 12 };
  assert.equal(lifeProblem(good, bounds), null);
  assert.ok(lifeProblem({ ...good, livingSpecies: 0, biomass: 0 }, bounds));
  assert.ok(lifeProblem({ ...good, livingSpecies: 101 }, bounds));
  assert.ok(lifeProblem({ ...good, occupied: 0.05 }, bounds));
  // What a NaN looks like after serde_json.
  assert.ok(lifeProblem(finalMetrics('{"biomass":1}\n{"biomass":null,"livingSpecies":9,"occupied":1}\n'), bounds));
});

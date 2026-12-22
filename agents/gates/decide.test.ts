import assert from "node:assert/strict";
import { test } from "node:test";
import { checkHistory, finalMetrics, lifeProblem, parseChanges, speedProblem } from "./decide.ts";

const check = { status: "A", path: "agents/acceptance/reefs.sh" };
const code = { status: "M", path: "crates/sim-core/src/world.rs" };
const history = (...commits: { status: string; path: string }[][]) =>
  checkHistory(commits, ["agents/", "clippy.toml"], ["web/e2e/"]);

test("accepts a check committed alone and then the feature", () => {
  const spec = { status: "A", path: "web/e2e/reefs.spec.ts" };
  assert.deepEqual(history([check], [code, spec]), { check: check.path });
});

test("rejects a branch without a proper first commit", () => {
  for (const commits of [
    [],
    [[code], [check]],
    [[check, code]],
    [[{ ...check, status: "M" }], [code]],
    [[{ status: "A", path: "agents/acceptance/../gates/x.sh" }]],
  ]) {
    assert.ok("problem" in history(...commits), JSON.stringify(commits));
  }
});

test("rejects changes to the check, the gates and existing specs, even when undone later", () => {
  for (const change of [
    { status: "M", path: check.path },
    { status: "D", path: "agents/gates/config.json" },
    { status: "A", path: "agents/gates/extra.ts" },
    { status: "M", path: "clippy.toml" },
    { status: "M", path: "web/e2e/ui.spec.ts" },
  ]) {
    const verdict = history([check], [code, change], [code]);
    assert.ok("problem" in verdict && verdict.problem.includes(change.path), change.path);
  }
});

test("reads git's list of changes", () => {
  assert.deepEqual(parseChanges("A\ta b.txt\nM\tc\n"), [
    { status: "A", path: "a b.txt" },
    { status: "M", path: "c" },
  ]);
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

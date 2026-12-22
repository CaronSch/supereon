/**
 * Runs the gates on a branch: `node agents/gates/run.ts --base <ref> [--repo <path>] [--only a,b]`.
 * One line per gate, then a JSON summary as the last line. The daemon runs this file from the main
 * checkout with --repo pointing at the agent's worktree, so an agent cannot weaken its own gates.
 */
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkHistory, finalMetrics, lifeProblem, oldCodeProblem, parseChanges, speedProblem } from "./decide.ts";
import { exec, git, killActive, lines, must, tail } from "./exec.ts";

interface Gate {
  name: string;
  /** The gates after this one mean nothing when it fails. */
  stop?: boolean;
  /** Resolves to a short remark, throws on failure. */
  run: () => Promise<string>;
}

export interface GateResult {
  name: string;
  ok: boolean;
  seconds: number;
  detail: string;
  /** The commits themselves are wrong, so adding another commit cannot fix it. */
  badHistory: boolean;
}

export interface Summary {
  ok: boolean;
  /** The commit that was tested. */
  commit: string;
  gates: GateResult[];
}

class HistoryError extends Error {}

const { values: flags } = parseArgs({
  options: {
    base: { type: "string" },
    repo: { type: "string", default: process.cwd() },
    only: { type: "string" },
  },
});
if (!flags.base) {
  console.error("usage: node agents/gates/run.ts --base <ref> [--repo <path>] [--only name,name]");
  process.exit(2);
}

const config = JSON.parse(await readFile(join(import.meta.dirname, "config.json"), "utf8"));
const repo = await git(flags.repo, "rev-parse", "--show-toplevel");
const commit = await git(repo, "rev-parse", "HEAD");
const base = await git(repo, "merge-base", flags.base, commit);
const uncommitted = await git(repo, "status", "--porcelain");
const shared = join(dirname(await git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")), ".worktrees");
const baseRepo = join(shared, "gate-base");
const scratch = await mkdtemp(join(tmpdir(), "supereon-gates-"));
const timeoutMs = config.gateTimeoutMinutes * 60_000;

// Old and new binaries must not overwrite each other; both caches live on between runs.
const newEnv = { ...process.env, CARGO_TARGET_DIR: join(shared, "target") };
const baseEnv = { ...process.env, CARGO_TARGET_DIR: join(shared, "target-base") };
const here = { cwd: repo, env: newEnv, timeoutMs };
const there = { cwd: baseRepo, env: baseEnv, timeoutMs };

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | undefined;
  return () => (value ??= make());
}

async function installWeb(options: typeof here): Promise<void> {
  await must("bun", ["install", "--frozen-lockfile"], { ...options, cwd: join(options.cwd, "web") });
}

async function buildWeb(options: typeof here): Promise<void> {
  await installWeb(options);
  // Git ignores the package, so nobody would notice if it had been changed by hand.
  await rm(join(options.cwd, "web/src/sim/pkg"), { recursive: true, force: true });
  await must("just", ["wasm"], options);
}

const baseCheckout = once(async () => {
  await git(repo, "worktree", "prune");
  if (existsSync(baseRepo)) {
    await git(baseRepo, "checkout", "--quiet", "--force", "--detach", base);
    await git(baseRepo, "clean", "-fdq");
  } else {
    await git(repo, "worktree", "add", "--quiet", "--detach", baseRepo, base);
  }
  await installWeb(there);
});

// Copies, because the acceptance check and other checkouts rebuild into the same target directories.
const newCli = once(() => buildCli(here, "sim-cli-new"));
const baseCli = once(async () => {
  await baseCheckout();
  return buildCli(there, "sim-cli-base");
});

async function buildCli(options: typeof here, name: string): Promise<string> {
  await must("cargo", ["build", "--release", "--quiet", "-p", "sim-cli"], options);
  const copy = join(scratch, name);
  await copyFile(join(options.env.CARGO_TARGET_DIR, "release/sim-cli"), copy);
  return copy;
}

const prepareWeb = once(() => buildWeb(here));

/** Also gives the files of the acceptance check to the gate that runs it. */
const history = once(async () => {
  const commits = lines(await git(repo, "rev-list", "--reverse", "--first-parent", `${base}..${commit}`));
  const changes = await Promise.all(
    commits.map(async (id) =>
      parseChanges(await git(repo, "diff", "--raw", "-z", "--no-renames", "--no-abbrev", `${id}^`, id)),
    ),
  );
  const verdict = checkHistory(changes, config.protected, config.addOnly);
  if ("problem" in verdict) throw new HistoryError(verdict.problem);
  return verdict;
});

async function runCheck(check: string, options: typeof here) {
  const env = { ...options.env, E2E_PORT: String(await freePort()) };
  return exec("bash", [check], { ...options, env, timeoutMs: config.acceptanceTimeoutSeconds * 1000 });
}

async function playwright(...args: string[]): Promise<string> {
  await prepareWeb();
  const env = { ...newEnv, E2E_PORT: String(await freePort()) };
  const output = await must("bunx", ["playwright", "test", "--forbid-only", ...args], { ...here, cwd: join(repo, "web"), env });
  return lines(output).at(-1)?.trim() ?? "";
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const gates: Gate[] = [
  {
    name: "history",
    stop: true,
    run: async () => {
      if (uncommitted) throw new Error(`Everything must be committed. Left over:\n${uncommitted}`);
      return (await history()).check;
    },
  },
  {
    name: "check",
    stop: true,
    run: async () => {
      await must("cargo", ["fmt", "--all", "--check"], here);
      const lints = ["-D", "warnings", "-D", "clippy::disallowed_methods"];
      await must("cargo", ["clippy", "--workspace", "--all-targets", "--quiet", "--", ...lints], here);
      await must("cargo", ["test", "--workspace", "--quiet"], here);
      await prepareWeb();
      await must("bun", ["run", "check"], { ...here, cwd: join(repo, "web") });
      return "";
    },
  },
  {
    name: "replay",
    run: () => playwright("e2e/sim.spec.ts", "--grep", "@hash"),
  },
  {
    name: "speed",
    run: async () => {
      const [before, after] = [await baseCli(), await newCli()];
      const bench = async (cli: string) => {
        const json = await must(cli, ["bench", "--preset", "earth", "--level", "5", "--json"], here);
        return (JSON.parse(json) as { stepsPerSecond: number }).stepsPerSecond;
      };
      let [old, now] = [0, 0];
      let problem: string | null = null;
      // Best of up to three alternating rounds: other work on the machine only ever slows a run down.
      for (let round = 0; round < 3; round++) {
        old = Math.max(old, await bench(before));
        now = Math.max(now, await bench(after));
        problem = speedProblem(old, now, config.speed);
        if (!problem) return `${now.toFixed(0)} steps/s, was ${old.toFixed(0)}`;
      }
      throw new Error(problem!);
    },
  },
  {
    name: "presets",
    run: async () => {
      const cli = await newCli();
      const old = lines(await git(repo, "ls-tree", "--name-only", base, "presets/")).map((path) => path.slice("presets/".length));
      const files = new Set([...old, ...(await readdir(join(repo, "presets")))]);
      const names = [...files].filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length));
      const results = await Promise.all(
        names.map(async (preset) => {
          const args = ["run", "--preset", preset, "--seed", "1", "--myr", "50", "--level", "3", "--every", "10", "--json"];
          const result = await exec(cli, args, { ...here, env: { ...newEnv, RAYON_NUM_THREADS: "2" } });
          if (result.code !== 0) return { problem: `${preset}: sim-cli ${result.timedOut ? "timed out" : `exited with ${result.code}`}\n${tail(result.output, 5)}` };
          const metrics = finalMetrics(result.stdout);
          const problem = lifeProblem(metrics, config.life);
          return { problem: problem && `${preset}: ${problem}`, text: `${preset} ${metrics.livingSpecies}` };
        }),
      );
      const problems = results.flatMap((result) => result.problem ?? []);
      if (problems.length > 0) throw new Error(problems.join("\n"));
      return `living species: ${results.map((result) => result.text).join(", ")}`;
    },
  },
  {
    name: "snapshot",
    run: async () => {
      const file = join(scratch, "base.snapshot");
      const args = ["run", "--preset", "earth", "--seed", "1", "--level", "3", "--myr", "5", "--json", "--save", file];
      const before = finalMetrics(await must(await baseCli(), args, there));
      const after = finalMetrics(await must(await newCli(), ["run", "--load", file, "--myr", "5", "--json"], here));
      if (!(after.year > before.year)) throw new Error(`The loaded world went from year ${before.year} to ${after.year}.`);
      const problem = lifeProblem(after, config.life);
      if (problem) throw new Error(`After loading: ${problem}`);
      return `year ${before.year} carried on to ${after.year}`;
    },
  },
  {
    name: "screens",
    run: () => playwright("--grep-invert", "@hash"),
  },
  {
    // Last, because the agent's script could change ignored build output that the other gates use.
    name: "acceptance",
    run: async () => {
      const { check, files } = await history();
      await Promise.all([newCli(), baseCli()]);
      if (files.length > 1) {
        await prepareWeb();
        await buildWeb(there);
      }
      for (const file of files) {
        await mkdir(join(baseRepo, dirname(file)), { recursive: true });
        await copyFile(join(repo, file), join(baseRepo, file));
      }
      const before = await runCheck(check, there);
      await git(baseRepo, "clean", "-fdq");
      const problem = oldCodeProblem(before);
      if (problem) throw new HistoryError(`${check} ${problem}.\n${tail(before.output)}`);
      const after = await runCheck(check, here);
      if (after.timedOut) throw new Error(`${check} takes over ${config.acceptanceTimeoutSeconds} s.\n${tail(after.output)}`);
      if (after.code !== 0) throw new Error(`${check} fails with the feature in place.\n${tail(after.output)}`);
      return `${check} fails before, passes after`;
    },
  },
];

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    killActive();
    process.exit(1);
  });
}

const only = flags.only?.split(",");
const unknown = only?.filter((name) => !gates.some((gate) => gate.name === name)) ?? [];
if (unknown.length > 0) {
  console.error(`unknown gate: ${unknown.join(", ")}; there are ${gates.map((gate) => gate.name).join(", ")}`);
  process.exit(2);
}

const summary: Summary = { ok: true, commit, gates: [] };
function report(result: GateResult): void {
  const { name, ok, seconds, detail } = result;
  summary.gates.push(result);
  if (!ok) summary.ok = false;
  console.log(`${ok ? "pass" : "FAIL"} ${name} ${seconds}s${detail && `: ${detail}`}`);
}

for (const gate of gates) {
  if (only && !only.includes(gate.name)) continue;
  const start = performance.now();
  let ok = true;
  let detail: string;
  let badHistory = false;
  try {
    detail = await gate.run();
  } catch (error) {
    ok = false;
    detail = (error as Error).message;
    badHistory = error instanceof HistoryError;
  }
  const seconds = Number(((performance.now() - start) / 1000).toFixed(1));
  report({ name: gate.name, ok, seconds, detail, badHistory });
  if (!ok && gate.stop) break;
}
// The results only hold for the commit if nothing moved underneath the gates.
if ((await git(repo, "rev-parse", "HEAD")) !== commit || (await git(repo, "status", "--porcelain")) !== uncommitted) {
  const detail = `The branch or its files changed while the gates ran:\n${await git(repo, "status", "--short", "--branch")}`;
  report({ name: "unchanged", ok: false, seconds: 0, detail, badHistory: false });
}
await rm(scratch, { recursive: true });
console.log(JSON.stringify(summary));
process.exitCode = summary.ok ? 0 : 1;

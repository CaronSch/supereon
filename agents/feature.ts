import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { exec, git, lines, must, tail } from "./gates/exec.ts";
import type { Summary } from "./gates/run.ts";
import { type Job, jobTime } from "./queue.ts";

/** A coding agent that runs without anyone watching. */
export interface Agent {
  command: string;
  /** `{root}`, `{runDir}` and `{sessionId}` are filled in. The prompt goes to standard input. */
  args: string[];
  /** Added on the first attempt. */
  start: string[];
  /** Added on retries. */
  resume: string[];
}

export interface Config {
  /** Which of the agents to use. */
  agent: string;
  agents: Record<string, Agent>;
  timeoutMinutes: number;
  attempts: number;
  queueLimit: number;
  /** Runs that nobody asked for (observers, schedule) in any 24 hours. Backlog runs are free of it. */
  runsPerDay: number;
}

export interface Feature {
  title: string;
  summary: string;
}

export type Outcome =
  | ({ kind: "merged" } & Feature)
  /** The gates passed, but the main checkout could not take the merge. The branch is kept. */
  | ({ kind: "blocked"; reason: string } & Feature)
  | { kind: "failed"; reason: string };

export type Progress = (
  update: { phase: string } | { gate: string; ok: boolean; seconds: number; attempt: number },
) => void;

class Failed extends Error {}
class Blocked extends Error {}

const GATE_LINE = /^(pass|FAIL) (\S+) ([\d.]+)s/;

/**
 * The environment for agents and gates. The daemon may have been started from a plain shell without
 * the tool directories, or from a terminal that puts its own `claude` wrapper first in the PATH and
 * marks everything inside it as part of an existing session.
 */
export function toolEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.startsWith("CMUX_") && name !== "CLAUDECODE" && name !== "CLAUDE_CODE_ENTRYPOINT"),
  );
  const own = (env.PATH ?? "").split(delimiter).filter((path) => path && !/cmux-cli-shims|cmux\.app/.test(path));
  const usual = [".local/bin", ".cargo/bin", ".bun/bin"].map((path) => join(homedir(), path));
  const path = [...own, ...usual, dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  result.PATH = [...new Set(path)].join(delimiter);
  return result;
}

/** Paths in `git status --porcelain -z --no-renames`: two status letters and a space before each. */
export function statusPaths(status: string): string[] {
  return status
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(3));
}

/**
 * Uncommitted files in the main checkout that stand in the way of a merge: those the merge touches,
 * and everything the build reads, because the page would get a build that no gate has seen.
 */
export function mergeBlockers(uncommitted: string[], merged: string[]): string[] {
  const inputs = /^(crates\/|presets\/|web\/|Cargo\.|rust-toolchain\.toml$|justfile$)/;
  return uncommitted.filter((path) => merged.includes(path) || inputs.test(path));
}

/** One pass of the feature loop: worktree, agent, gates, merge, build. Never throws. */
export async function developFeature(root: string, config: Config, job: Job, runDir: string, progress: Progress): Promise<Outcome> {
  const branch = `agent/${job.id}`;
  const worktree = join(root, ".worktrees", job.id);
  // Agents and gates share one build cache; the main checkout keeps its own.
  const env = { ...toolEnv(process.env), CARGO_TARGET_DIR: join(root, ".worktrees/target"), GIT_EDITOR: "true" };
  const log = (name: string) => join(runDir, `${name}.log`);
  let base = await git(root, "rev-parse", "HEAD");
  let attempt = 0;
  let feature: Feature | null = null;

  async function prepare(): Promise<string> {
    progress({ phase: "preparing" });
    await writeFile(join(runDir, "trigger.json"), JSON.stringify(job, null, 2));
    await git(root, "worktree", "add", "--quiet", "-b", branch, worktree, base);
    const here = { cwd: worktree, env, log: log("prepare") };
    await must("cargo", ["build", "--release", "--quiet", "-p", "sim-cli"], here);
    // The small grid is quickest on one thread.
    const report = await must(join(env.CARGO_TARGET_DIR, "release/sim-cli"), ["--threads", "1", ...reportArgs(job)], here);
    await writeFile(join(runDir, "report.ndjson"), report);
    // `just check` type-checks the page against the wasm package.
    await must("bun", ["install", "--frozen-lockfile"], { ...here, cwd: join(worktree, "web") });
    await must("just", ["wasm"], here);
    const template = await readFile(join(root, "agents/prompts/feature.md"), "utf8");
    const task = job.item
      ? `Build the backlog item "${job.item}" from docs/BACKLOG.md.`
      : job.event === "schedule"
        ? "This is a scheduled run. Pick the backlog item, or an idea of your own, that the report calls for most."
        : `An observer in the simulation raised "${job.event}". Pick one feature that answers it.`;
    return template.replaceAll("{task}", task).replaceAll("{runDir}", runDir);
  }

  const sessionId = randomUUID();
  async function runAgent(prompt: string): Promise<void> {
    if (attempt === config.attempts) throw new Failed(`No success after ${attempt} attempts. ${prompt}`);
    attempt++;
    progress({ phase: `agent, attempt ${attempt}` });
    const { command, args, start, resume } = config.agents[config.agent]!;
    const { timeoutMinutes } = config;
    const filled = [...args, ...(attempt === 1 ? start : resume)].map((arg) =>
      arg.replaceAll("{root}", root).replaceAll("{runDir}", runDir).replaceAll("{sessionId}", sessionId),
    );
    await writeFile(join(runDir, `prompt-${attempt}.md`), prompt);
    const result = await exec(command, filled, {
      cwd: worktree,
      env,
      input: prompt,
      timeoutMs: timeoutMinutes * 60_000,
      log: log(`agent-${attempt}`),
    });
    if (result.timedOut) throw new Failed(`The agent was stopped after ${timeoutMinutes} minutes.`);
    if (result.code !== 0) throw new Failed(`The agent exited with ${result.code}.\n${tail(result.output, 5)}`);
  }

  /** Runs the gates on the worktree. Resolves to the commit that passed, or to what the agent should fix. */
  async function runGates(): Promise<{ commit: string } | { problem: string }> {
    progress({ phase: `gates, attempt ${attempt}` });
    const args = [join(root, "agents/gates/run.ts"), "--base", base, "--repo", worktree];
    const result = await exec(process.execPath, args, {
      cwd: worktree,
      env,
      log: log(`gates-${attempt}`),
      onLine: (line) => {
        const match = GATE_LINE.exec(line);
        if (match) progress({ gate: match[2]!, ok: match[1] === "pass", seconds: Number(match[3]), attempt });
      },
    });
    const last = lines(result.stdout).at(-1);
    if (!last?.startsWith("{")) throw new Failed(`The gates did not finish.\n${tail(result.output)}`);
    const { ok, commit, gates } = JSON.parse(last) as Summary;
    if (ok) return { commit };
    const failures = gates.filter((gate) => !gate.ok);
    const report = failures.map((gate) => `Gate "${gate.name}" failed:\n${gate.detail}`).join("\n\n");
    if (!failures.some((gate) => gate.badHistory)) {
      return { problem: `${report}\n\nFix this with further commits. Do not change your acceptance check.` };
    }
    // Without another attempt nobody would commit the work again.
    if (attempt === config.attempts) return { problem: report };
    await git(worktree, "reset", "--quiet", "--mixed", base);
    return {
      problem: `${report}\n\nYour commits have been undone; your changes are still in the files. Fix the problem (\`git restore <path>\` brings back a file you should not have changed), then commit again: first the acceptance check with the specs it runs, then the rest.`,
    };
  }

  async function readFeature(): Promise<Feature | null> {
    const text = await readFile(join(runDir, "feature.json"), "utf8").catch(() => "null");
    try {
      const { title, summary } = JSON.parse(text) as Partial<Feature>;
      if (typeof title === "string" && title && typeof summary === "string" && summary) return { title, summary };
    } catch {
      // Not JSON, or null: the agent is told below.
    }
    return null;
  }

  /** Gates and retries until the branch is good. */
  async function untilGood(): Promise<{ commit: string; feature: Feature }> {
    for (;;) {
      const result = await runGates();
      feature = await readFeature();
      if ("commit" in result && feature) return { commit: result.commit, feature };
      const problem = "problem" in result && result.problem;
      const missing = feature ? null : `${join(runDir, "feature.json")} must hold {"title": "...", "summary": "..."}.`;
      await runAgent([problem, missing].filter(Boolean).join("\n\n"));
    }
  }

  /** Moves the branch onto the main checkout's newest commit. False when it was there already. */
  async function rebase(target: string): Promise<boolean> {
    const head = await git(root, "rev-parse", "HEAD");
    if ((await git(root, "rev-parse", "--abbrev-ref", "HEAD")) !== target) {
      throw new Blocked(`The main checkout is no longer on ${target}.`);
    }
    if (head === base) return false;
    progress({ phase: "rebasing" });
    for (;;) {
      const result = await exec("git", ["rebase", head], { cwd: worktree, env, log: log("rebase") });
      if (result.code === 0) break;
      await exec("git", ["rebase", "--abort"], { cwd: worktree, env });
      await runAgent(
        `${target} has moved on and your branch conflicts with it. Run \`git rebase ${head}\`, resolve the conflicts, \`git add\` the files and run \`git rebase --continue\`.\n\n${tail(result.output)}`,
      );
    }
    base = head;
    return true;
  }

  async function merge(target: string): Promise<Feature> {
    let good = await untilGood();
    while (await rebase(target)) good = await untilGood();
    progress({ phase: "merging" });
    const changed = lines(await git(worktree, "diff", "--name-only", "--no-renames", base, good.commit));
    const blockers = mergeBlockers(statusPaths(await git(root, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all")), changed);
    if (blockers.length > 0) {
      throw new Blocked(`The main checkout has uncommitted changes to ${blockers.join(", ")}.`);
    }
    // The commit sits on top of the target, so what gets merged is exactly what the gates saw.
    const result = await exec("git", ["merge", "--ff-only", good.commit], { cwd: root, log: log("merge") });
    if (result.code !== 0) throw new Blocked(tail(result.output, 10));

    progress({ phase: "building" });
    // The main checkout builds in its own target directory.
    const main = { cwd: root, env: toolEnv(process.env), log: log("build") };
    try {
      await must("just", ["wasm"], main);
    } catch (error) {
      throw new Failed(`Merged, but the build in the main checkout failed: ${(error as Error).message}`);
    }
    return good.feature;
  }

  let outcome: Outcome;
  try {
    const target = await git(root, "symbolic-ref", "--short", "HEAD");
    const prompt = await prepare();
    await runAgent(prompt);
    outcome = { kind: "merged", ...(await merge(target)) };
  } catch (error) {
    const reason = (error as Error).message;
    outcome =
      error instanceof Blocked && feature
        ? { kind: "blocked", ...(feature as Feature), reason: `${reason} Merge ${branch} by hand.` }
        : { kind: "failed", reason };
  }
  const kept = await cleanUp(root, worktree, branch);
  if (kept && outcome.kind === "failed") outcome.reason += `\n\nThe work is on branch ${branch}.`;
  return outcome;
}

function reportArgs(job: Job): string[] {
  const year = (job.metrics as { year?: unknown } | undefined)?.year;
  // Go as far as the player got, but not further than a minute or two of work.
  const myr = Math.min(100, Math.max(50, typeof year === "number" ? Math.ceil(year / 1e6) : 0));
  return ["run", "--preset", job.preset, "--seed", String(job.seed), "--level", "3", "--myr", String(myr), "--every", String(myr / 10), "--json"];
}

/**
 * Removes the worktree, and the branch unless it holds commits that are not merged. Uncommitted work
 * is committed first. Resolves to whether something was kept.
 */
async function cleanUp(root: string, worktree: string, branch: string): Promise<boolean> {
  if (existsSync(worktree)) {
    try {
      if (await git(worktree, "status", "--porcelain")) {
        await git(worktree, "add", "--all");
        await git(worktree, "commit", "--quiet", "--no-verify", "-m", "Unfinished work");
      }
      // In the middle of a rebase the worktree is not on its branch.
      if ((await git(worktree, "rev-parse", "--abbrev-ref", "HEAD")) === "HEAD") {
        await git(worktree, "branch", "--force", `${branch}-rebase`);
      }
    } catch (error) {
      console.error(`${worktree} stays, because its work could not be saved: ${(error as Error).message}`);
      return true;
    }
    await exec("git", ["worktree", "remove", "--force", worktree], { cwd: root });
  }
  const merged = await exec("git", ["merge-base", "--is-ancestor", branch, "HEAD"], { cwd: root });
  if (merged.code === 0) await exec("git", ["branch", "--quiet", "-D", branch], { cwd: root });
  return lines(await git(root, "branch", "--list", `${branch}*`)).length > 0;
}

/** Worktrees of a daemon that was killed in the middle of a run. */
export async function removeLeftovers(root: string): Promise<void> {
  for (const line of lines(await git(root, "worktree", "list", "--porcelain"))) {
    const path = line.startsWith("worktree ") ? line.slice("worktree ".length) : "";
    const id = basename(path);
    if (dirname(path) === join(root, ".worktrees") && !Number.isNaN(jobTime(id))) await cleanUp(root, path, `agent/${id}`);
  }
}

/** When the automatic runs that left a run directory were asked for, in milliseconds. */
export async function pastAutomaticRuns(root: string): Promise<number[]> {
  const runs = join(root, ".agent-runs");
  const times: number[] = [];
  for (const id of await readdir(runs).catch(() => [])) {
    const trigger = await readFile(join(runs, id, "trigger.json"), "utf8").catch(() => null);
    if (trigger && (JSON.parse(trigger) as Job).event !== "backlog") times.push(jobTime(id));
  }
  return times;
}

export async function makeRunDir(root: string, id: string): Promise<string> {
  const path = join(root, ".agent-runs", id);
  await mkdir(path, { recursive: true });
  return path;
}

/** The pass or fail decisions of the gates, free of processes and files so they can be tested. */

export interface Change {
  /** Git status letter: A, M, D, T. */
  status: string;
  /** File mode after the change, e.g. "100644". */
  mode: string;
  path: string;
}

export interface Bounds {
  minLivingSpecies: number;
  maxLivingSpecies: number;
  minOccupied: number;
}

export interface SpeedFloor {
  minShareOfBase: number;
  minStepsPerSecond: number;
}

export interface FinalMetrics {
  year: number;
  livingSpecies: number;
  occupied: number;
  biomass: number;
}

const ACCEPTANCE = /^agents\/acceptance\/[a-z0-9-]+\.sh$/;
/** Not symbolic links or submodules, which could point anywhere. */
const REGULAR = new Set(["100644", "100755"]);

/** Parses `git diff --raw -z --no-renames`: ":oldmode newmode oldid newid status", then the path. */
export function parseChanges(raw: string): Change[] {
  const fields = raw.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, , , status] = fields[i]!.split(" ");
    changes.push({ status: status!, mode: mode!, path: fields[i + 1]! });
  }
  return changes;
}

/**
 * The first commit holds the acceptance check, with new files under `addOnly` if it needs them, and
 * all of it must stay as it was. Everything else under a protected path is off limits, and files
 * under `addOnly` that were there before the branch must not change. `files` includes the check.
 */
export function checkHistory(
  commits: Change[][],
  protectedPaths: string[],
  addOnly: string[],
): { check: string; files: string[] } | { problem: string } {
  const [first, ...rest] = commits;
  if (!first) return { problem: "There are no commits on this branch." };
  const under = (path: string, roots: string[]) =>
    roots.some((root) => (root.endsWith("/") ? path.startsWith(root) : path === root));
  const checks = first.filter((change) => ACCEPTANCE.test(change.path));
  const others = first.filter((change) => !ACCEPTANCE.test(change.path));
  if (
    checks.length !== 1 ||
    !others.every((change) => under(change.path, addOnly)) ||
    !first.every((change) => change.status === "A" && REGULAR.has(change.mode))
  ) {
    return {
      problem: `The first commit must add agents/acceptance/<slug>.sh and nothing else but new files under ${addOnly.join(", ")}. All of them must be regular files.`,
    };
  }
  const files = first.map((change) => change.path);
  // Commit by commit, so that a change that is later undone still counts.
  const later = rest.flat();
  const changed = later.find((change) => files.includes(change.path));
  if (changed) return { problem: `${changed.path} was changed after its first commit.` };
  const added = new Set<string>();
  const forbidden = new Set<string>();
  for (const { status, path } of later) {
    if (status === "A") added.add(path);
    if (under(path, protectedPaths) || (under(path, addOnly) && !added.has(path))) forbidden.add(path);
  }
  if (forbidden.size > 0) {
    return { problem: `These protected files were changed: ${[...forbidden].join(", ")}` };
  }
  return { check: checks[0]!.path, files };
}

/** On the old code a check must say "the feature is missing", which is exit code 1 and no other. */
export function oldCodeProblem(result: { code: number | null; timedOut: boolean; output: string }): string | null {
  if (result.timedOut) return "takes too long on the old code";
  if (result.code === 0) return "already passes on the old code, so it does not show the feature";
  if (result.code !== 1) {
    return `could not judge the old code: it ended with ${result.code ?? "a signal"}, but a missing feature must give exit code 1`;
  }
  // Playwright ends with 1 for this too.
  if (result.output.includes("No tests found")) {
    return "could not judge the old code: the spec it runs must be in the first commit";
  }
  return null;
}

export function speedProblem(base: number, candidate: number, floor: SpeedFloor): string | null {
  if (!(candidate >= floor.minStepsPerSecond)) {
    return `${candidate.toFixed(0)} steps/s is below the floor of ${floor.minStepsPerSecond}.`;
  }
  if (!(candidate >= base * floor.minShareOfBase)) {
    const share = ((candidate / base) * 100).toFixed(0);
    return `${candidate.toFixed(0)} steps/s is ${share}% of the ${base.toFixed(0)} before the change; at least ${floor.minShareOfBase * 100}% is required.`;
  }
  return null;
}

export function lifeProblem(metrics: FinalMetrics, bounds: Bounds): string | null {
  // serde writes NaN as null.
  if (!Number.isFinite(metrics.biomass)) return "biomass is not a number";
  if (metrics.biomass <= 0 || metrics.livingSpecies === 0) return "life died out";
  if (metrics.livingSpecies < bounds.minLivingSpecies || metrics.livingSpecies > bounds.maxLivingSpecies) {
    return `${metrics.livingSpecies} living species is outside ${bounds.minLivingSpecies} to ${bounds.maxLivingSpecies}`;
  }
  if (metrics.occupied < bounds.minOccupied) {
    return `life holds only ${(metrics.occupied * 100).toFixed(1)}% of the cells`;
  }
  return null;
}

/** The final metrics of a `sim-cli run --json`: its last line. */
export function finalMetrics(ndjson: string): FinalMetrics {
  const last = ndjson.trimEnd().split("\n").at(-1);
  if (!last) throw new Error("sim-cli printed no metrics");
  return JSON.parse(last) as FinalMetrics;
}

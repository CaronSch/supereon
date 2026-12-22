/** The pass or fail decisions of the gates, free of processes and files so they can be tested. */

export interface Change {
  /** Git status letter: A, M, D, T. */
  status: string;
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

/** Parses `git diff --name-status --no-renames`. */
export function parseChanges(text: string): Change[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [status, path] = line.split("\t");
      return { status: status!, path: path! };
    });
}

/**
 * The acceptance check must be the only file of the first commit and stay as it was. Everything
 * else under a protected path is off limits, except that new files may be added to `addOnly`.
 */
export function checkHistory(
  commits: Change[][],
  protectedPaths: string[],
  addOnly: string[],
): { check: string } | { problem: string } {
  const first = commits[0];
  if (!first) return { problem: "There are no commits on this branch." };
  const check = first[0]?.path ?? "";
  if (first.length !== 1 || first[0]!.status !== "A" || !ACCEPTANCE.test(check)) {
    return { problem: "The first commit must add exactly one file, agents/acceptance/<slug>.sh." };
  }
  // Commit by commit, so that a change that is later undone still counts.
  const later = commits.slice(1).flat();
  if (later.some((change) => change.path === check)) {
    return { problem: `${check} was changed after its first commit.` };
  }
  const under = (path: string, roots: string[]) =>
    roots.some((root) => (root.endsWith("/") ? path.startsWith(root) : path === root));
  const forbidden = later.filter(
    (change) =>
      under(change.path, protectedPaths) || (change.status !== "A" && under(change.path, addOnly)),
  );
  if (forbidden.length > 0) {
    const paths = [...new Set(forbidden.map((change) => change.path))];
    return { problem: `These protected files were changed: ${paths.join(", ")}` };
  }
  return { check };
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

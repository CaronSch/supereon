import type { SpeciesRecord } from "../sim/protocol";

export interface TreeLayout {
  /** Species in lane order: `lanes[i]` is drawn in lane i. */
  lanes: SpeciesRecord[];
  laneOf: Map<number, number>;
}

/**
 * One lane per species, every clade in neighbouring lanes. Children sit on both sides of their
 * parent, later ones closer, so a branch only passes lanes whose species did not exist yet and no
 * two lines cross.
 */
export function layoutTree(species: ReadonlyMap<number, SpeciesRecord>): TreeLayout {
  const children = new Map<number, SpeciesRecord[]>();
  const roots: SpeciesRecord[] = [];
  const byBirth = [...species.values()].sort((a, b) => a.bornYear - b.bornYear || a.id - b.id);
  for (const record of byBirth) {
    if (!species.has(record.parent)) {
      roots.push(record);
      continue;
    }
    const siblings = children.get(record.parent);
    if (siblings) siblings.push(record);
    else children.set(record.parent, [record]);
  }

  // Ids grow with time, so walking from the newest id visits children before their parents.
  const size = new Map<number, number>();
  for (const record of [...species.values()].sort((a, b) => b.id - a.id)) {
    const own = (size.get(record.id) ?? 0) + 1;
    size.set(record.id, own);
    size.set(record.parent, (size.get(record.parent) ?? 0) + own);
  }

  const lanes: SpeciesRecord[] = [];
  const laneOf = new Map<number, number>();
  // Explicit stack: a lineage can be thousands of species deep.
  const stack: { record: SpeciesRecord; placed: boolean }[] = roots.reverse().map((record) => ({ record, placed: false }));
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const { record, placed } = entry;
    if (placed) {
      laneOf.set(record.id, lanes.length);
      lanes.push(record);
      continue;
    }
    const above: SpeciesRecord[] = [];
    const below: SpeciesRecord[] = [];
    let aboveSize = 0;
    let belowSize = 0;
    for (const child of children.get(record.id) ?? []) {
      if (aboveSize < belowSize) {
        above.push(child);
        aboveSize += size.get(child.id)!;
      } else {
        below.push(child);
        belowSize += size.get(child.id)!;
      }
    }
    // Popped in reverse: above (oldest first), the species itself, below (youngest first).
    for (const child of below) stack.push({ record: child, placed: false });
    stack.push({ record, placed: true });
    for (let i = above.length - 1; i >= 0; i--) stack.push({ record: above[i], placed: false });
  }
  return { lanes, laneOf };
}

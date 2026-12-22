import type { SpeciesRecord } from "../sim/protocol";

const ONSETS = ["", "b", "br", "c", "ch", "cr", "d", "dr", "f", "fl", "g", "gl", "h", "l", "m", "n", "p", "ph", "pl", "r", "s", "st", "t", "th", "tr", "v", "x"];
const VOWELS = ["a", "e", "i", "o", "u", "ae", "y"];
const MIDDLES = ["b", "c", "d", "g", "l", "ll", "lt", "m", "mb", "n", "nd", "nt", "p", "r", "rc", "rn", "s", "st", "t", "th", "v", "x", "z"];
/** Genus endings with their grammatical gender, which the second word has to match. */
const GENUS_ENDINGS: [ending: string, gender: 0 | 1 | 2][] = [
  ["us", 0], ["a", 1], ["ium", 2], ["ella", 1], ["odon", 0], ["ina", 1], ["ops", 0], ["ites", 0], ["aria", 1], ["oma", 2], ["ornis", 1],
];
const EPITHET_ENDINGS = [
  ["us", "a", "um"], ["ensis", "ensis", "ense"], ["icus", "ica", "icum"], ["osus", "osa", "osum"], ["inus", "ina", "inum"],
  ["ilis", "ilis", "ile"], ["atus", "ata", "atum"], ["idus", "ida", "idum"], ["alis", "alis", "ale"], ["ivus", "iva", "ivum"], ["ifer", "ifera", "iferum"],
] as const;

const STEMS = ONSETS.length * VOWELS.length * MIDDLES.length;
const WORDS = STEMS * GENUS_ENDINGS.length;
/** Prime, so multiplying by it visits every word once: ids less than WORDS apart never share one. */
const STRIDE_GENUS = 29_501;
const STRIDE_EPITHET = 18_379;

function stem(n: number): string {
  const onset = ONSETS[n % ONSETS.length];
  const vowel = VOWELS[Math.floor(n / ONSETS.length) % VOWELS.length];
  return onset + vowel + MIDDLES[Math.floor(n / (ONSETS.length * VOWELS.length))];
}

function genus(id: number): { word: string; gender: 0 | 1 | 2 } {
  const n = (id * STRIDE_GENUS) % WORDS;
  const [ending, gender] = GENUS_ENDINGS[Math.floor(n / STEMS)];
  const word = stem(n % STEMS) + ending;
  return { word: word[0].toUpperCase() + word.slice(1), gender };
}

function epithet(id: number, gender: 0 | 1 | 2): string {
  const n = (id * STRIDE_EPITHET) % WORDS;
  return stem(n % STEMS) + EPITHET_ENDINGS[Math.floor(n / STEMS)][gender];
}

/**
 * Latin-like names. A species keeps its parent's genus unless it changed how it feeds or where it
 * lives; one in eight other species also starts a genus, so that large clades split up.
 */
export class NameBook {
  /** Species id to the id of the species that founded its genus. Kept when the simulation forgets old species. */
  #founder = new Map<number, number>();

  /** Drops every species with a higher id; the simulation hands those ids out again. */
  forgetAfter(id: number): void {
    for (const known of this.#founder.keys()) if (known > id) this.#founder.delete(known);
  }

  #founderOf(id: number, species: ReadonlyMap<number, SpeciesRecord>): number | undefined {
    const path: number[] = [];
    let at = id;
    let founder = this.#founder.get(at);
    while (founder === undefined) {
      const record = species.get(at);
      if (!record) {
        // An unknown species has no name yet; a forgotten ancestor stands in for its genus.
        if (path.length === 0) return undefined;
        founder = at;
        break;
      }
      path.push(at);
      const parent = species.get(record.parent);
      if (record.parent === 0 || at % 8 === 0 || (parent && (parent.energy !== record.energy || parent.medium !== record.medium))) {
        founder = at;
        break;
      }
      at = record.parent;
      founder = this.#founder.get(at);
    }
    for (const visited of path) this.#founder.set(visited, founder);
    return founder;
  }

  name(id: number, species: ReadonlyMap<number, SpeciesRecord>): string {
    const founder = this.#founderOf(id, species);
    if (founder === undefined) return `Species ${id}`;
    const { word, gender } = genus(founder);
    return `${word} ${epithet(id, gender)}`;
  }
}

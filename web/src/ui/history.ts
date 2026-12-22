import type { Metrics } from "../sim/protocol";

export interface Sample {
  year: number;
  species: number;
  oxidant: number;
  temperature: number;
  biomass: number;
}

const MAX_SAMPLES = 2000;

/** Past metrics for the sparklines, ascending by year, thinned out as the world gets older. */
export class History {
  samples: Sample[] = [];
  #spacing = 1000;

  add(metrics: Metrics): void {
    const { year } = metrics;
    const samples = this.samples;
    let at = samples.length;
    while (at > 0 && samples[at - 1].year > year) at--;
    if (at > 0 && year - samples[at - 1].year < this.#spacing) return;
    if (at < samples.length && samples[at].year - year < this.#spacing) return;
    samples.splice(at, 0, {
      year,
      species: metrics.livingSpecies,
      oxidant: metrics.gases[0].bar,
      temperature: metrics.meanTemperature,
      biomass: metrics.biomass,
    });
    if (samples.length > MAX_SAMPLES) {
      this.samples = samples.filter((_, i) => i % 2 === 0);
      this.#spacing = (2 * (samples[samples.length - 1].year - samples[0].year)) / MAX_SAMPLES;
    }
  }

  /** Forgets everything after a year: the past was changed there. */
  truncate(year: number): void {
    const keep = this.samples.findIndex((sample) => sample.year > year);
    if (keep >= 0) this.samples.length = keep;
  }

  restore(samples: Sample[]): void {
    this.samples = samples;
    this.#spacing = samples.length > 1 ? Math.max(1000, (samples[samples.length - 1].year - samples[0].year) / MAX_SAMPLES) : 1000;
  }
}

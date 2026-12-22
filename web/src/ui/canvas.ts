/** Sizes the backing store for the screen and returns a cleared context in CSS pixels. */
export function prepare(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
  const ratio = devicePixelRatio;
  const w = Math.round(width * ratio);
  const h = Math.round(height * ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const context = canvas.getContext("2d")!;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return context;
}

/** The timeline and the tree of life share these margins, so that the same year sits at the same x. */
export const TRACK_LEFT = 104;
export const TRACK_RIGHT = 92;

export interface YearRange {
  from: number;
  to: number;
}

/** Round years for an axis, about `target` of them. */
export function axisYears({ from, to }: YearRange, target: number): number[] {
  const rough = (to - from) / target;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1000, power * ([1, 2, 5].find((m) => m * power >= rough) ?? 10));
  const ticks: number[] = [];
  for (let year = Math.ceil(from / step) * step; year <= to; year += step) ticks.push(year);
  return ticks;
}

export function axisLabel(year: number, range: YearRange): string {
  const span = range.to - range.from;
  if (span < 1e6) return `${(year / 1e6).toFixed(2)} Myr`;
  if (span < 1e7) return `${(year / 1e6).toFixed(1)} Myr`;
  return `${Math.round(year / 1e6).toLocaleString("en-GB")} Myr`;
}

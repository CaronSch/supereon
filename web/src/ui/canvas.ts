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

/** Round years for an axis, about `target` of them, labelled finely enough to tell neighbours apart. */
export function axisTicks({ from, to }: YearRange, target: number): { year: number; label: string }[] {
  const rough = (to - from) / target;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1000, power * ([1, 2, 5].find((m) => m * power >= rough) ?? 10));
  const ticks: { year: number; label: string }[] = [];
  for (let year = Math.ceil(from / step) * step; year <= to; year += step) ticks.push({ year, label: tickLabel(year, step) });
  return ticks;
}

function tickLabel(year: number, step: number): string {
  if (step < 1e5) return `${Math.round(year / 1e3).toLocaleString("en-GB")} kyr`;
  const decimals = step < 1e6 ? 1 : 0;
  return `${(year / 1e6).toLocaleString("en-GB", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} Myr`;
}

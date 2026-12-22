const MINUS = "\u2212";
const NBSP = "\u00a0";

/** Three significant digits. */
export function digits(value: number): string {
  const size = Math.abs(value);
  if (size > 0 && size < 0.005) return (value < 0 ? MINUS : "") + powerOfTen(size);
  const text = size >= 1000 ? Math.round(size).toLocaleString("en-GB") : size.toFixed(size >= 100 ? 0 : size >= 10 ? 1 : 2);
  return value < 0 && Number(text) !== 0 ? MINUS + text : text;
}

export function count(value: number): string {
  return Math.round(value).toLocaleString("en-GB");
}

function powerOfTen(value: number): string {
  let exponent = Math.floor(Math.log10(value));
  let mantissa = (value / 10 ** exponent).toFixed(1);
  if (mantissa === "10.0") {
    mantissa = "1.0";
    exponent += 1;
  }
  const raised = [...String(exponent)].map((c) => (c === "-" ? "⁻" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(c)])).join("");
  return mantissa === "1.0" ? `10${raised}` : `${mantissa} × 10${raised}`;
}

/** A year or a time span. */
export function years(value: number): string {
  if (value < 1e6) return `${Math.round(value / 1e3)}${NBSP}kyr`;
  if (value < 1e9) return `${(value / 1e6).toFixed(1)}${NBSP}Myr`;
  return `${(value / 1e9).toFixed(3)}${NBSP}Gyr`;
}

export function speed(yearsPerSecond: number): string {
  if (yearsPerSecond === Infinity) return "Maximum";
  if (yearsPerSecond >= 1e6) return `${(yearsPerSecond / 1e6).toFixed(2)}${NBSP}Myr/s`;
  return `${(yearsPerSecond / 1e3).toFixed(yearsPerSecond >= 1e4 ? 0 : 1)}${NBSP}kyr/s`;
}

export function celsius(kelvin: number): string {
  const value = Math.round(kelvin - 273.15);
  return `${value < 0 ? MINUS : ""}${Math.abs(value)}${NBSP}°C`;
}

const MASS_UNITS: [log10kg: number, unit: string][] = [[3, "t"], [0, "kg"], [-3, "g"], [-6, "mg"], [-9, "µg"], [-12, "ng"], [-15, "pg"], [-18, "fg"]];

export function mass(log10kg: number): string {
  const [base, unit] = MASS_UNITS.find(([from]) => log10kg >= from) ?? MASS_UNITS[MASS_UNITS.length - 1];
  return `${digits(10 ** (log10kg - base))}${NBSP}${unit}`;
}

export function pressure(bar: number): string {
  if (bar < 1e-9) return "none";
  if (bar >= 0.1) return `${digits(bar)}${NBSP}bar`;
  if (bar >= 1e-4) return `${digits(bar * 1e3)}${NBSP}mbar`;
  if (bar >= 1e-6) return `${digits(bar * 1e6)}${NBSP}µbar`;
  return `under 1${NBSP}µbar`;
}

export function carbon(gigatonnes: number): string {
  if (gigatonnes === 0) return "none";
  if (gigatonnes >= 0.01) return `${digits(gigatonnes)}${NBSP}Gt${NBSP}C`;
  if (gigatonnes >= 1e-5) return `${digits(gigatonnes * 1e3)}${NBSP}Mt${NBSP}C`;
  return `${powerOfTen(gigatonnes * 1e9)}${NBSP}t${NBSP}C`;
}

export function density(perKm2: number): string {
  if (perKm2 >= 1e6) return `${powerOfTen(perKm2)}/km²`;
  if (perKm2 >= 0.1) return `${digits(perKm2)}/km²`;
  if (perKm2 > 1e-8) return `1 per ${digits(1 / perKm2)}${NBSP}km²`;
  return "almost none";
}

export function percent(fraction: number): string {
  const value = fraction * 100;
  return value > 0 && value < 0.1 ? "under 0.1%" : `${value.toFixed(value < 10 ? 1 : 0)}%`;
}

export function place(latitude: number, longitude: number): string {
  return `${Math.abs(latitude).toFixed(1)}° ${latitude < 0 ? "S" : "N"}, ${Math.abs(longitude).toFixed(1)}° ${longitude < 0 ? "W" : "E"}`;
}

/** "oxygenicPhotosynthesis" to "Oxygenic photosynthesis". */
export function sentence(code: string): string {
  const words = code.replace(/([A-Z])/g, " $1").toLowerCase().trim();
  return words[0].toUpperCase() + words.slice(1);
}

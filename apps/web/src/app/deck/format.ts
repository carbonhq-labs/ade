/// Money for slides: $840k, $2.37M, $43.5M. Negatives take a real minus sign.
export function money(n: number) {
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  if (a < 500) return "$0";
  if (a < 1e6) return `${sign}$${Math.round(a / 1e3)}k`;
  if (a < 1e7) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  return `${sign}$${(a / 1e6).toFixed(1)}M`;
}

/// Whole numbers with thousands separators.
export function count(n: number) {
  return Math.round(n).toLocaleString("en-US");
}

export function pct(n: number, digits = 0) {
  return `${(n * 100).toFixed(digits)}%`;
}

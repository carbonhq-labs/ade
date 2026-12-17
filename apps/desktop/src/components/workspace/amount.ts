const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function amount(usd: number) {
  return usd > 0 && usd < 0.01 ? "<$0.01" : money.format(usd);
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function tokens(n: number) {
  return compact.format(n);
}

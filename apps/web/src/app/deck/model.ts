/// The deck's financial model. Revenue inputs are the year-end figures of the
/// December 2026 ADE market research (reports/ADE market research TAM SAM SOM.md,
/// "SOM in revenue"); every cost, the cap table and the deal are proposals made
/// for the deck and are marked as such on the slides. Change a number here and
/// every slide that reads it follows.

export const YEARS = [2027, 2028, 2029] as const;
export type ScenarioId = "low" | "mid" | "high" | "goal";

type YearInput = {
  /// Year-end self-serve subscribers and their ARR.
  subs: number;
  ssArr: number;
  /// Year-end enterprise accounts and their ARR. Enterprise starts mid 2027.
  accts: number;
  entArr: number;
  /// Blended gross margin with subscribers using 75% and 85% of their machine
  /// minutes; the plan sits at the middle of that range.
  gm75: number;
  gm85: number;
  /// Average monthly self-serve price paid, from the plan mix.
  arpu: number;
};

export type Scenario = {
  id: ScenarioId;
  name: string;
  entPrice: number;
  entMinutes: number;
  entShare: readonly [number, number, number];
  years: readonly [YearInput, YearInput, YearInput];
};

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "low", name: "Low", entPrice: 500, entMinutes: 650_000, entShare: [0.03, 0.08, 0.15],
    years: [
      { subs: 2_515, ssArr: 875_256, accts: 5, entArr: 27_070, gm75: 0.731, gm85: 0.701, arpu: 29 },
      { subs: 5_852, ssArr: 2_036_381, accts: 30, entArr: 177_077, gm75: 0.725, gm85: 0.694, arpu: 29 },
      { subs: 12_763, ssArr: 4_441_590, accts: 131, entArr: 783_810, gm75: 0.716, gm85: 0.685, arpu: 29 },
    ],
  },
  {
    id: "mid", name: "Medium", entPrice: 800, entMinutes: 1_000_000, entShare: [0.05, 0.12, 0.2],
    years: [
      { subs: 5_869, ssArr: 2_200_716, accts: 12, entArr: 115_827, gm75: 0.724, gm85: 0.693, arpu: 31.25 },
      { subs: 15_674, ssArr: 6_395_038, accts: 91, entArr: 872_051, gm75: 0.708, gm85: 0.676, arpu: 34 },
      { subs: 44_671, ssArr: 19_968_012, accts: 520, entArr: 4_992_003, gm75: 0.692, gm85: 0.658, arpu: 37.25 },
    ],
  },
  {
    id: "high", name: "High", entPrice: 1_500, entMinutes: 2_500_000, entShare: [0.08, 0.2, 0.35],
    years: [
      { subs: 12_576, ssArr: 6_111_703, accts: 30, entArr: 531_452, gm75: 0.688, gm85: 0.652, arpu: 40.5 },
      { subs: 37_618, ssArr: 19_975_088, accts: 277, entArr: 4_993_772, gm75: 0.659, gm85: 0.62, arpu: 44.25 },
      { subs: 163_369, ssArr: 94_100_455, accts: 2_815, entArr: 50_669_476, gm75: 0.628, gm85: 0.587, arpu: 48 },
    ],
  },
  {
    id: "goal", name: "Goal", entPrice: 1_000, entMinutes: 1_500_000, entShare: [0.05, 0.15, 0.25],
    years: [
      { subs: 6_752, ssArr: 2_755_000, accts: 12, entArr: 145_000, gm75: 0.713, gm85: 0.68, arpu: 34 },
      { subs: 16_544, ssArr: 7_395_000, accts: 109, entArr: 1_305_000, gm75: 0.688, gm85: 0.653, arpu: 37.25 },
      { subs: 67_130, ssArr: 32_625_000, accts: 906, entArr: 10_875_000, gm75: 0.667, gm85: 0.63, arpu: 40.5 },
    ],
  },
];

/// Cost and funding assumptions: proposals, not commitments.
export const ASSUMPTIONS = {
  openingCash: 20_000,
  safe: { amount: 2_000_000, postMoneyCap: 12_000_000, closes: "Q1 2027" },
  /// Card and tax-handling fees on every dollar billed.
  paymentFees: 0.03,
  /// Fully loaded yearly cost per person, a team based in Europe.
  costPerHead: 110_000,
  /// The team grows with ARR at this revenue per person, never below the floor.
  arrPerHead: 300_000,
  headcountFloor: [5, 8, 10] as const,
  startHeadcount: 1,
  payrollSplit: { rnd: 0.6, sm: 0.25, ga: 0.15 },
  marketingShare: 0.2,
  marketingFixed: 120_000,
  toolsPerHead: 9_000,
  gaFixed: 40_000,
  gaPerHead: 4_000,
  taxRate: 0.25,
  /// Monthly plans are paid upfront; enterprise pays yearly upfront.
  /// Each is unearned for half its billing period on average.
  deferredSelfServe: 1 / 24,
  deferredEnterprise: 0.5,
  receivableMonths: 1,
  payableMonths: 1,
  /// Cash the model keeps at every year-end; a shortfall is the next round.
  minCash: 1_000_000,
  /// Monthly churn, for lifetime value only.
  churn: { selfServe: 0.04, enterprise: 0.015 },
} as const;

export type YearResult = {
  year: number;
  arr: number;
  revenue: number;
  ssRevenue: number;
  entRevenue: number;
  cogs: number;
  fees: number;
  grossProfit: number;
  grossMargin: number;
  headcount: number;
  avgHeadcount: number;
  rnd: number;
  sm: number;
  ga: number;
  opex: number;
  ebitda: number;
  tax: number;
  netIncome: number;
  // Balance sheet, year-end.
  cash: number;
  receivables: number;
  totalAssets: number;
  payables: number;
  deferred: number;
  totalLiabilities: number;
  paidIn: number;
  retained: number;
  totalEquity: number;
  // Cash flow.
  cfo: number;
  dWorkingCapital: number;
  cff: number;
  nextRound: number;
  netCash: number;
};

const A = ASSUMPTIONS;

/// Runs one scenario's three years. Revenue is the mean of opening and closing
/// ARR (linear growth), except enterprise in 2027, which opens mid-year.
export function run(s: Scenario): YearResult[] {
  type Carry = Record<"ssArr" | "entArr" | "headcount" | "cash" | "receivables" | "payables" | "deferred" | "paidIn" | "retained" | "lossCarry", number>;
  let prev: Carry = { ssArr: 0, entArr: 0, headcount: A.startHeadcount, cash: A.openingCash, receivables: 0,
    payables: 0, deferred: 0, paidIn: A.openingCash, retained: 0, lossCarry: 0 };
  return s.years.map((y, i) => {
    const ssRevenue = (prev.ssArr + y.ssArr) / 2;
    const entRevenue = i === 0 ? y.entArr / 4 : (prev.entArr + y.entArr) / 2;
    const revenue = ssRevenue + entRevenue;
    const gm = (y.gm75 + y.gm85) / 2;
    const cogs = revenue * (1 - gm);
    const fees = revenue * A.paymentFees;
    const grossProfit = revenue - cogs - fees;

    const arr = y.ssArr + y.entArr;
    const headcount = Math.max(A.headcountFloor[i], Math.ceil(arr / A.arrPerHead));
    const avgHeadcount = (prev.headcount + headcount) / 2;
    const payroll = avgHeadcount * A.costPerHead;
    const rnd = payroll * A.payrollSplit.rnd + avgHeadcount * A.toolsPerHead;
    const sm = payroll * A.payrollSplit.sm + revenue * A.marketingShare + A.marketingFixed;
    const ga = payroll * A.payrollSplit.ga + A.gaFixed + avgHeadcount * A.gaPerHead;
    const opex = rnd + sm + ga;
    const ebitda = grossProfit - opex;

    const taxable = Math.max(0, ebitda - prev.lossCarry);
    const lossCarry = Math.max(0, prev.lossCarry - Math.max(0, ebitda)) + Math.max(0, -ebitda);
    const tax = taxable * A.taxRate;
    const netIncome = ebitda - tax;

    const receivables = (y.entArr / 12) * A.receivableMonths;
    const payables = ((cogs + fees + opex - payroll) / 12) * A.payableMonths;
    const deferred = y.ssArr * A.deferredSelfServe + y.entArr * A.deferredEnterprise;
    const dWorkingCapital = (deferred - prev.deferred) + (payables - prev.payables) - (receivables - prev.receivables);
    const cfo = netIncome + dWorkingCapital;

    const safe = i === 0 ? A.safe.amount : 0;
    const before = prev.cash + cfo + safe;
    const nextRound = before < A.minCash ? Math.ceil((A.minCash - before) / 500_000) * 500_000 : 0;
    const cff = safe + nextRound;
    const cash = prev.cash + cfo + cff;

    const paidIn = prev.paidIn + cff;
    const retained = prev.retained + netIncome;
    const totalAssets = cash + receivables;
    const totalLiabilities = payables + deferred;

    prev = { ssArr: y.ssArr, entArr: y.entArr, headcount, cash, receivables, payables, deferred, paidIn, retained, lossCarry };
    return {
      year: YEARS[i], arr, revenue, ssRevenue, entRevenue, cogs, fees, grossProfit, grossMargin: grossProfit / revenue,
      headcount, avgHeadcount, rnd, sm, ga, opex, ebitda, tax, netIncome,
      cash, receivables, totalAssets, payables, deferred, totalLiabilities, paidIn, retained,
      totalEquity: paidIn + retained, cfo, dWorkingCapital, cff, nextRound, netCash: cfo + cff,
    };
  });
}

export const RESULTS = Object.fromEntries(SCENARIOS.map((s) => [s.id, run(s)])) as Record<ScenarioId, YearResult[]>;

/// Months the SAFE alone lasts at the 2027 floor team with no revenue at all.
export function runwayWithoutRevenue(): number {
  let cash = A.openingCash + A.safe.amount;
  let heads: number = A.startHeadcount;
  for (let month = 1; month <= 60; month++) {
    const year = Math.min(2, Math.floor((month - 1) / 12));
    const target = A.headcountFloor[year];
    heads = Math.min(target, heads + target / 12);
    const spend = (heads * (A.costPerHead + A.toolsPerHead + A.gaPerHead) + A.marketingFixed + A.gaFixed) / 12;
    cash -= spend;
    if (cash < 0) return month - 1;
  }
  return 60;
}

/// Lifetime gross profit of one account: price × margin ÷ monthly churn.
export function lifetimeValue(price: number, margin: number, churn: number) {
  return (price * margin) / churn;
}

/// Ownership after the SAFE converts. Post-money SAFE: the investor's share is
/// amount ÷ cap of the post-money capitalization, pool included.
export const CAP_TABLE = (() => {
  const founder = 9_000_000;
  const pool = 1_000_000;
  const pre = founder + pool;
  const safeShare = A.safe.amount / A.safe.postMoneyCap;
  const safeShares = Math.round((pre * safeShare) / (1 - safeShare));
  const post = pre + safeShares;
  return {
    rows: [
      { holder: "Matthieu Duchatellier, founder", pre: founder, post: founder },
      { holder: "Option pool, future team", pre: pool, post: pool },
      { holder: "SAFE investors", pre: 0, post: safeShares },
    ],
    pre,
    post,
  };
})();

/// Carbon's cloud plans. Margins are with AI credits fully used at a tenth of
/// face value and 75% / 85% of machine minutes used (the report's planning range).
export const PLANS = [
  { name: "Plus", price: 15, minutes: 10_000, credits: 5, margin: [0.82, 0.8], hours: 167 },
  { name: "Pro", price: 50, minutes: 50_000, credits: 20, margin: [0.74, 0.7], hours: 833 },
  { name: "Max", price: 100, minutes: 150_000, credits: 50, margin: [0.61, 0.57], hours: 2_500 },
] as const;

/// The goal's average enterprise account, and its margin over the same range.
export const ENTERPRISE = { price: 1_000, minutes: 1_500_000, credits: 1_000, margin: [0.56, 0.52] } as const;

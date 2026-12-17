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
  /// Yearly growth of tools and infrastructure (AI plans, Workspace, other
  /// software, Ramp, Neon, Cloudflare) after their 2027 figure.
  toolsGrowth: number;
  /// Marketing spend as a share of revenue, on top of the fixed base.
  marketingShare: number;
  /// Most R&D and marketing may grow in a year after 2027; past it, fewer
  /// engineers are hired.
  spendCap: number;
  /// A year-end team set by hand, which no rule scales back; marketing alone
  /// gives way to keep the year profitable.
  team?: readonly [number, number, number];
  years: readonly [YearInput, YearInput, YearInput];
};

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "low", marketingShare: 0.1, spendCap: Infinity, toolsGrowth: 3, name: "Low", entPrice: 500, entMinutes: 650_000, entShare: [0.03, 0.08, 0.15],
    years: [
      { subs: 2_515, ssArr: 875_256, accts: 5, entArr: 27_070, gm75: 0.731, gm85: 0.701, arpu: 29 },
      { subs: 5_852, ssArr: 2_036_381, accts: 30, entArr: 177_077, gm75: 0.725, gm85: 0.694, arpu: 29 },
      { subs: 12_763, ssArr: 4_441_590, accts: 131, entArr: 783_810, gm75: 0.716, gm85: 0.685, arpu: 29 },
    ],
  },
  {
    id: "mid", team: [10, 38, 90], marketingShare: 0.2, spendCap: 2, toolsGrowth: 2, name: "Medium", entPrice: 800, entMinutes: 1_000_000, entShare: [0.05, 0.12, 0.2],
    years: [
      { subs: 5_869, ssArr: 2_200_716, accts: 12, entArr: 115_827, gm75: 0.724, gm85: 0.693, arpu: 31.25 },
      { subs: 15_674, ssArr: 6_395_038, accts: 91, entArr: 872_051, gm75: 0.708, gm85: 0.676, arpu: 34 },
      { subs: 44_671, ssArr: 19_968_012, accts: 520, entArr: 4_992_003, gm75: 0.692, gm85: 0.658, arpu: 37.25 },
    ],
  },
  {
    id: "high", team: [10, 50, 120], marketingShare: 0.2, spendCap: 2, toolsGrowth: 2, name: "High", entPrice: 1_500, entMinutes: 2_500_000, entShare: [0.08, 0.2, 0.35],
    years: [
      { subs: 12_576, ssArr: 6_111_703, accts: 30, entArr: 531_452, gm75: 0.688, gm85: 0.652, arpu: 40.5 },
      { subs: 37_618, ssArr: 19_975_088, accts: 277, entArr: 4_993_772, gm75: 0.659, gm85: 0.62, arpu: 44.25 },
      { subs: 163_369, ssArr: 94_100_455, accts: 2_815, entArr: 50_669_476, gm75: 0.628, gm85: 0.587, arpu: 48 },
    ],
  },
  {
    id: "goal", team: [10, 25, 60], marketingShare: 0.2, spendCap: 2, toolsGrowth: 2, name: "Goal", entPrice: 1_000, entMinutes: 1_500_000, entShare: [0.05, 0.15, 0.25],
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
  /// Fully loaded yearly cost per person, a team based in France: gross salary
  /// plus employer charges.
  costPerHead: 110_000,
  /// The team grows with ARR at this revenue per person, never below the floor,
  /// and never faster than 2x in 2028 and 3x in 2029, so hiring lags revenue.
  arrPerHead: 300_000,
  headcountFloor: [5, 8, 10] as const,
  headcountGrowth: [Infinity, 2, 3] as const,
  startHeadcount: 1,
  /// How the non-engineers' payroll splits between sales and marketing and G&A.
  nonEngineerSplit: { sm: 0.625, ga: 0.375 },
  marketingFixed: 120_000,
  /// Share of the team that are software engineers, before any R&D cap.
  engineerShare: 0.6,
  /// Monthly AI plans per person: Claude, Codex and Gemini at $200 each for an
  /// engineer; Claude and Codex at $100 each for everyone else.
  aiPlans: { engineer: 600, other: 200 },
  /// Google Workspace, per user a month, for everyone.
  workspacePerUser: 20,
  /// GitHub, Linear, Figma and the like, per person a year.
  otherSoftwarePerHead: 1_560,
  /// Ramp Plus, per user a month; Ramp's platform fee is unpublished.
  rampPerUser: 15,
  /// AI credits cost a tenth of face value. Face value is 33–50% of a self-serve
  /// plan's price (4.2% blended at the goal's mix) and all of enterprise's.
  creditCost: { selfServe: 0.042, enterprise: 0.1 },
  /// Neon Postgres and Cloudflare: a yearly base (always-on primary, Workers Paid,
  /// zones, R2) plus a monthly cost per user. An enterprise account counts as 20.
  neon: { fixed: 4_000, perUser: 0.25 },
  cloudflare: { fixed: 1_200, perUser: 0.1 },
  enterpriseSeats: 20,
  gaFixed: 40_000,
  gaPerHead: 4_000,
  /// A Delaware parent sells; a French subsidiary employs the whole team and bills
  /// the parent its costs plus a markup.
  tax: {
    eurUsd: 1.15,
    /// Employer charges on a French executive's gross salary.
    employerCharges: 0.42,
    /// JEI exempts employer health, pension and family charges on R&D staff:
    /// ~25% of gross at these salaries, capped at 5 PASS (€240,300 in 2026) a year.
    jeiRate: 0.25,
    jeiCapEur: 240_300,
    /// CIR: 30% of R&D staff cost plus a flat 40% of it for running costs,
    /// refunded the year after, as a small company's is.
    cirRate: 0.3,
    cirOverhead: 0.4,
    /// The subsidiary's markup on its costs, taxed in France at 25%.
    markup: 0.08,
    franceRate: 0.25,
    /// US federal 21%; past losses offset at most 80% of a year's income.
    federalRate: 0.21,
    nolLimit: 0.8,
    /// What the parent pays for research done in France is foreign research,
    /// amortized over 15 years from mid-year: year one deducts 1/30.
    foreignResearchYears: 15,
    /// State tax on the US share of income, apportioned by sales.
    usRevenueShare: 0.45,
    stateRate: 0.05,
    /// Delaware franchise tax, assumed-par-value method: ~$400 per $1M of assets.
    delawarePerMillion: 400,
    delawareMin: 400,
    delawareMax: 200_000,
    /// VAT and sales tax are added on top of the price and passed on, so they move
    /// cash, not profit. On self-serve: Europe is 30% of revenue, half of its
    /// buyers are consumers paying ~21% VAT (3.2%), and consumers in half the rest
    /// of the world pay ~10% (0.6%). On everything: the US is 45% of revenue, 40%
    /// of it in states taxing SaaS at ~6.5% (1.2%). Remitted quarterly.
    vatSelfServe: 0.038,
    salesTaxAll: 0.012,
  },
  /// Monthly plans are paid upfront; enterprise pays yearly upfront.
  /// Each is unearned for half its billing period on average.
  deferredSelfServe: 1 / 24,
  deferredEnterprise: 0.5,
  receivableMonths: 1,
  payableMonths: 1,
  /// Net margin every year must reach; hiring and marketing give way to keep it.
  minNetMargin: 0.02,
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
  /// Boat machines, AI credits, Neon and Cloudflare together.
  cogs: number;
  boat: number;
  credits: number;
  neon: number;
  cloudflare: number;
  fees: number;
  grossProfit: number;
  grossMargin: number;
  headcount: number;
  avgHeadcount: number;
  /// Salaries plus employer charges, after JEI relief.
  payroll: number;
  salaries: number;
  employerCharges: number;
  jei: number;
  /// Research tax credit earned this year, netted off R&D.
  cir: number;
  workspace: number;
  delaware: number;
  frenchTax: number;
  federalTax: number;
  stateTax: number;
  vatCollected: number;
  aiPlans: number;
  otherSoftware: number;
  ramp: number;
  marketing: number;
  office: number;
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
  cirDue: number;
  totalAssets: number;
  payables: number;
  deferred: number;
  vatOwed: number;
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

/// Yearly AI plans for an average person, engineers and everyone else blended.
function aiPlanPerHead() {
  return 12 * (A.engineerShare * A.aiPlans.engineer + (1 - A.engineerShare) * A.aiPlans.other);
}

/// Monthly Neon and Cloudflare cost of one user, past the fixed base.
export const INFRA_PER_USER = A.neon.perUser + A.cloudflare.perUser;

/// Runs one scenario's three years. Revenue is the mean of opening and closing
/// ARR (linear growth), except enterprise in 2027, which opens mid-year.
export function run(s: Scenario): YearResult[] {
  type Carry = Record<"ssArr" | "entArr" | "subs" | "headcount" | "cash" | "receivables" | "cirDue" | "payables" | "deferred" | "vatOwed" | "paidIn" | "retained" | "nol" | "totalAssets" | "rndCost" | "marketing", number>;
  let prev: Carry = { ssArr: 0, entArr: 0, subs: 0, headcount: A.startHeadcount, cash: A.openingCash, receivables: 0, cirDue: 0,
    payables: 0, deferred: 0, vatOwed: 0, paidIn: A.openingCash, retained: 0, nol: 0, totalAssets: A.openingCash, rndCost: 0, marketing: 0 };
  const foreignResearch: number[] = [];
  let prevTools = { aiPlans: 0, workspace: 0, otherSoftware: 0, ramp: 0, neon: 0, cloudflare: 0 };
  return s.years.map((y, i) => {
    const ssRevenue = (prev.ssArr + y.ssArr) / 2;
    const entRevenue = i === 0 ? y.entArr / 4 : (prev.entArr + y.entArr) / 2;
    const revenue = ssRevenue + entRevenue;
    const gm = (y.gm75 + y.gm85) / 2;
    const machinesAndCredits = revenue * (1 - gm);
    const credits = ssRevenue * A.creditCost.selfServe + entRevenue * A.creditCost.enterprise;
    const boat = machinesAndCredits - credits;
    // Users ramp like revenue: linear through the year, enterprise from mid 2027.
    const userMonths = 12 * ((prev.subs + y.subs) / 2 + (i === 0 ? y.accts / 4 : (y.accts + s.years[i - 1].accts) / 2) * A.enterpriseSeats);
    const neon = i === 0 ? A.neon.fixed + userMonths * A.neon.perUser : prevTools.neon * s.toolsGrowth;
    const cloudflare = i === 0 ? A.cloudflare.fixed + userMonths * A.cloudflare.perUser : prevTools.cloudflare * s.toolsGrowth;
    const cogs = machinesAndCredits + neon + cloudflare;
    const fees = revenue * A.paymentFees;
    const grossProfit = revenue - cogs - fees;

    const year = (mkt: number, hire: number) => {
      const arr = y.ssArr + y.entArr;
      const byArr = Math.min(Math.ceil(arr / A.arrPerHead), prev.headcount * A.headcountGrowth[i]);
      // Hiring and marketing scale back, never firing anyone, until the year is profitable.
      const fullTeam = s.team ? s.team[i] : Math.max(A.headcountFloor[i], byArr);
      const plannedHeadcount = prev.headcount + hire * Math.max(0, fullTeam - prev.headcount);
      const plannedAvg = (prev.headcount + plannedHeadcount) / 2;

      // Tools are sized by the team in 2027, then grow at the scenario's fixed rate.
      const grow = (first: number, key: keyof typeof prevTools) => (i === 0 ? first : prevTools[key] * s.toolsGrowth);
      const aiPlans = grow(plannedAvg * aiPlanPerHead(), "aiPlans");
      const workspace = grow(plannedAvg * A.workspacePerUser * 12, "workspace");
      const otherSoftware = grow(plannedAvg * A.otherSoftwarePerHead, "otherSoftware");
      const ramp = grow(plannedAvg * A.rampPerUser * 12, "ramp");
      const tools = { aiPlans, workspace, otherSoftware, ramp, neon, cloudflare };

      // R&D past the cap comes out of engineering hires.
      const others = plannedAvg * (1 - A.engineerShare);
      let engineers = plannedAvg * A.engineerShare;
      const rndCap = i === 0 || s.team ? Infinity : prev.rndCost * s.spendCap;
      if (engineers * A.costPerHead + aiPlans + otherSoftware > rndCap) {
        engineers = Math.max(0, (rndCap - aiPlans - otherSoftware) / A.costPerHead);
      }
      const rndCost = engineers * A.costPerHead + aiPlans + otherSoftware;
      const avgHeadcount = engineers + others;
      const headcount = Math.floor(plannedHeadcount - 2 * (plannedAvg - avgHeadcount) + 1e-9);

      const T = A.tax;
      const salaries = (avgHeadcount * A.costPerHead) / (1 + T.employerCharges);
      const employerCharges = salaries * T.employerCharges;
      const rndSalaries = (engineers * A.costPerHead) / (1 + T.employerCharges);
      const jei = Math.min(rndSalaries * T.jeiRate, T.jeiCapEur * T.eurUsd);
      const payroll = salaries + employerCharges - jei;
      const cir = T.cirRate * (1 + T.cirOverhead) * (rndSalaries * (1 + T.employerCharges) - jei);
      const marketingPlan = revenue * s.marketingShare + A.marketingFixed;
      const marketing = mkt * (i === 0 || s.spendCap === Infinity
        ? marketingPlan : Math.min(marketingPlan, Math.max(prev.marketing, A.marketingFixed) * s.spendCap));
      const office = A.gaFixed + avgHeadcount * A.gaPerHead;
      // Franchise tax is assessed on the assets of the year before.
      const delaware = Math.min(T.delawareMax, Math.max(T.delawareMin, (prev.totalAssets / 1e6) * T.delawarePerMillion));
      const othersPayroll = others * A.costPerHead;
      const rndGross = rndCost - jei;
      const rnd = rndGross - cir;
      const sm = othersPayroll * A.nonEngineerSplit.sm + marketing;
      const ga = othersPayroll * A.nonEngineerSplit.ga + office + ramp + workspace + delaware;
      const opex = rnd + sm + ga;
      const ebitda = grossProfit - opex;

      // The subsidiary bills its costs plus the markup; only the markup is French profit.
      const subCosts = payroll + aiPlans + workspace + otherSoftware + ramp + office;
      const frenchTax = subCosts * T.markup * T.franceRate;
      const fee = subCosts * (1 + T.markup);
      const researchShare = rndGross / subCosts;
      const research = [...foreignResearch, fee * researchShare];
      const amortization = research.reduce(
        (sum, amount, v) => sum + amount / (v === i ? 2 * T.foreignResearchYears : T.foreignResearchYears), 0);
      const usIncome = revenue - cogs - fees - marketing - delaware - fee * (1 - researchShare) - amortization;
      const nolUsed = Math.min(prev.nol, T.nolLimit * Math.max(0, usIncome));
      const usBase = Math.max(0, usIncome) - nolUsed;
      const stateTax = usBase * T.usRevenueShare * T.stateRate;
      const federalTax = (usBase - stateTax) * T.federalRate;
      const nol = prev.nol - nolUsed + Math.max(0, -usIncome);
      const tax = frenchTax + federalTax + stateTax;
      const netIncome = ebitda - tax;

      const vatCollected = ssRevenue * T.vatSelfServe + revenue * T.salesTaxAll;
      const vatOwed = (y.ssArr * T.vatSelfServe + arr * T.salesTaxAll) / 4;
      const cirDue = cir;
      const receivables = (y.entArr / 12) * A.receivableMonths;
      const payables = ((cogs + fees + opex + cir - payroll) / 12) * A.payableMonths;
      const deferred = y.ssArr * A.deferredSelfServe + y.entArr * A.deferredEnterprise;
      const dWorkingCapital = (deferred - prev.deferred) + (payables - prev.payables) + (vatOwed - prev.vatOwed)
        - (receivables - prev.receivables) - (cirDue - prev.cirDue);
      const cfo = netIncome + dWorkingCapital;

      const safe = i === 0 ? A.safe.amount : 0;
      const before = prev.cash + cfo + safe;
      const nextRound = before < A.minCash ? Math.ceil((A.minCash - before) / 500_000) * 500_000 : 0;
      const cff = safe + nextRound;
      const cash = prev.cash + cfo + cff;

      const paidIn = prev.paidIn + cff;
      const retained = prev.retained + netIncome;
      const totalAssets = cash + receivables + cirDue;
      const totalLiabilities = payables + deferred + vatOwed;

      const carry: Carry = { ssArr: y.ssArr, entArr: y.entArr, subs: y.subs, headcount, cash, receivables, cirDue, payables, deferred, vatOwed,
        paidIn, retained, nol, totalAssets, rndCost, marketing };
      const result: YearResult = {
        year: YEARS[i], arr, revenue, ssRevenue, entRevenue, cogs, boat, credits, neon, cloudflare, fees,
        grossProfit, grossMargin: grossProfit / revenue, headcount, avgHeadcount,
        payroll, salaries, employerCharges, jei, cir, workspace, delaware, frenchTax, federalTax, stateTax, vatCollected,
        aiPlans, otherSoftware, ramp, marketing, office, rnd, sm, ga, opex, ebitda, tax, netIncome,
        cash, receivables, cirDue, totalAssets, payables, deferred, vatOwed, totalLiabilities, paidIn, retained,
        totalEquity: paidIn + retained, cfo, dWorkingCapital, cff, nextRound, netCash: cfo + cff,
      };
      return { result, carry, tools, research };
    };
    const ok = (mkt: number, hire: number) => {
      const r = year(mkt, hire).result;
      return r.netIncome >= A.minNetMargin * r.revenue;
    };
    // The largest share of the plan that stays profitable: marketing gives way first, then hiring.
    const solve = (test: (f: number) => boolean) => {
      let lo = 0, hi = 1;
      for (let n = 0; n < 40; n++) { const mid = (lo + hi) / 2; if (test(mid)) lo = mid; else hi = mid; }
      return lo;
    };
    let mkt = 1, hire = 1;
    if (!ok(1, 1)) {
      mkt = solve((f) => ok(f, 1));
      if (!ok(mkt, 1) && !s.team) { mkt = 0; hire = solve((f) => ok(0, f)); }
    }
    const chosen = year(mkt, hire);
    prev = chosen.carry;
    prevTools = chosen.tools;
    foreignResearch.splice(0, foreignResearch.length, ...chosen.research);
    return chosen.result;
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
    const perHead = A.costPerHead + aiPlanPerHead() + A.otherSoftwarePerHead + A.gaPerHead + (A.rampPerUser + A.workspacePerUser) * 12;
    const spend = (heads * perHead + A.marketingFixed + A.gaFixed + A.neon.fixed + A.cloudflare.fixed) / 12;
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

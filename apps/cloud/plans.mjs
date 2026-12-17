export const now = () => Math.floor(Date.now() / 1000);

export const plans = [
  { id: "plus", name: "Carbon Plus", dollars: 15, minutes: 10_000, concurrentSandboxes: 10, startsPerMinute: 3, savedSnapshots: 3 },
  { id: "pro", name: "Carbon Pro", dollars: 50, minutes: 50_000, concurrentSandboxes: 50, startsPerMinute: 8, savedSnapshots: 10 },
  { id: "max", name: "Carbon Max", dollars: 100, minutes: 150_000, concurrentSandboxes: 150, startsPerMinute: 15, savedSnapshots: 25 },
];

export const sizes = [
  { id: "small", cpu: 1, ram: 4, weight: 1, plan: "plus" },
  { id: "default", cpu: 2, ram: 8, weight: 2, plan: "plus" },
  { id: "large", cpu: 4, ram: 16, weight: 4, plan: "plus" },
  { id: "xlarge", cpu: 8, ram: 32, weight: 12, plan: "pro" },
  { id: "xxlarge", cpu: 16, ram: 64, weight: 24, plan: "max", available: false },
];

export class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireThat(condition, message, status = 400) {
  if (!condition) throw new Refusal(status, message);
}

export function field(value, name, limit = 80) {
  requireThat(typeof value === "string" && value.trim() && value.length <= limit && !value.includes("\0"), `Check ${name}.`);
  return value.trim();
}

export function canRun(plan, size) {
  return plans.findIndex(p => p.id === plan) >= plans.findIndex(p => p.id === size.plan) && size.available !== false;
}

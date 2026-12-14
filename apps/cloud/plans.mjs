export const plans = [
  { id: "plus", name: "Carbon Plus", dollars: 20, minutes: 30_000 },
  { id: "pro", name: "Carbon Pro", dollars: 100, minutes: 150_000 },
  { id: "max", name: "Carbon Max", dollars: 200, minutes: 300_000 },
];

export const sizes = [
  { id: "small", cpu: 2, ram: 4, weight: 1 },
  { id: "default", cpu: 4, ram: 8, weight: 2 },
  { id: "large", cpu: 8, ram: 16, weight: 4 },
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

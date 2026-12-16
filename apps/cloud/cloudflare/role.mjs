import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { RoleProcess, unavailable } from "./container.mjs";
import { planAlert } from "./planAlert.mjs";

export class BoatPlanAlert extends WorkerEntrypoint {
  fetch(request) {
    return planAlert(request, this.env).catch(unavailable);
  }
}

export class RoleContainer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.process = new RoleProcess(ctx.container, env, ctx.storage.kv);
  }

  async fetch(request) {
    return this.process.fetch(request).catch(unavailable);
  }

  async maintain() {
    return !!await this.process.ready();
  }
}

const singleton = env => env.SLOT.jurisdiction("eu").getByName("primary");

export class PrivateRole extends WorkerEntrypoint {
  async fetch(request) {
    try { return await singleton(this.env).fetch(request, { redirect: "manual" }); }
    catch { return unavailable(); }
  }
}

export default {
  fetch: unavailable,
  async scheduled(_event, env) {
    if (!["boat-worker", "boat-billing"].includes(env.ROLE)) return;
    if (!await singleton(env).maintain() && env.ROLE_ENV) throw new Error("Hosted role unavailable.");
  },
};

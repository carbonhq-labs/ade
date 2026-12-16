import { createHmac, randomUUID } from "node:crypto";
import { field, now, Refusal, requireThat } from "./plans.mjs";
import { secret } from "./store.mjs";

export const onboardingSchema = `
  CREATE TABLE IF NOT EXISTS split_onboarding_codes(
    recipient TEXT NOT NULL, digest TEXT UNIQUE, expires INTEGER NOT NULL
  );`;

export const setupTicketSchema = `CREATE TABLE IF NOT EXISTS split_setup_tickets(
  digest TEXT PRIMARY KEY, workspace TEXT NOT NULL, member TEXT NOT NULL,
  session TEXT NOT NULL REFERENCES session ON DELETE CASCADE, expires INTEGER NOT NULL, used BOOLEAN NOT NULL DEFAULT FALSE,
  FOREIGN KEY(workspace,member) REFERENCES members(workspace,"user") ON DELETE CASCADE
);`;

const lifetime = 600;
const cooldown = 60;
const invalid = "Invalid or expired verification code.";
const allowed = { start: ["email"], finish: ["email", "code", "name", "password"], workspace: ["name"] };

function address(value) {
  const email = field(value, "email", 254).toLowerCase();
  requireThat(/^(?:[a-z0-9_+'-]+\.)*[a-z0-9_+'-]*[a-z0-9_+-]@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(email),
    "Check email.");
  return email;
}

export function invitedPair(value) {
  const pair = value?.split(",").map(address).sort();
  requireThat(pair?.length === 2 && pair[0] !== pair[1], "Invite two distinct staging addresses.", 503);
  return pair;
}

export function betaInvites({ profile, delivery, signInEmails, betaMode, betaEmails }) {
  if (betaMode === undefined && betaEmails === undefined) return;
  requireThat(profile === "boat" && delivery === true && !signInEmails &&
    ["login", "billing", "full"].includes(betaMode) && typeof betaEmails === "string",
    "Check the hosted beta settings.", 503);
  const emails = betaEmails.split(",").map(value => address(value.trim()));
  requireThat(new Set(emails).size === emails.length && emails.every(email => {
    const [local, domain] = email.split("@");
    return local.length <= 64 && domain.split(".").every(label => label.length <= 63 && !label.endsWith("-"));
  }), "Use distinct beta addresses.", 503);
  return emails;
}

export function onboarding(store, { mail, identitySecret, signInEmails }, auth, invites = signInEmails) {
  const digest = (...parts) => createHmac("sha256", identitySecret)
    .update(JSON.stringify(["split-onboarding", ...parts])).digest("hex");

  function serialized(key, action) {
    return store.atomic(async () => {
      if (store.postgres) await store.one("SELECT pg_advisory_xact_lock(hashtext('split_onboarding'),hashtext(?))", key);
      return action();
    });
  }

  async function start(email) {
    const code = secret();
    const recipient = digest(email);
    const token = digest(email, code);
    const pending = `pending:${token}`;
    const expires = await serialized("issuance", async () => {
      const at = now();
      await store.run("DELETE FROM split_onboarding_codes WHERE expires<=?", at);
      const { count } = await store.one("SELECT COUNT(*) AS count FROM split_onboarding_codes");
      if (Number(count) >= 100 || await store.one("SELECT 1 FROM split_onboarding_codes WHERE recipient=? AND expires>?",
        recipient, at + lifetime - cooldown)) return;
      if (await store.one(`SELECT 1 FROM "user" WHERE lower(email)=?`, email)) return;
      await store.run("UPDATE split_onboarding_codes SET digest=NULL WHERE recipient=?", recipient);
      await store.run("INSERT INTO split_onboarding_codes VALUES(?,?,?)", recipient, pending, at + lifetime);
      return at + lifetime;
    });
    if (expires) {
      try { await mail({ email, code, expires }); }
      catch {
        await store.run("UPDATE split_onboarding_codes SET digest=NULL WHERE digest=?", pending);
        throw new Refusal(503, "Cannot send verification email.");
      }
      await store.run("UPDATE split_onboarding_codes SET digest=? WHERE digest=? AND expires>?", token, pending, now());
    }
    return {};
  }

  async function finish(email, data) {
    const name = field(data.name, "name");
    const { code, password } = data;
    const { password: policy } = await auth.$context;
    requireThat(typeof password === "string" && password.trim() && password.length >= policy.config.minPasswordLength &&
      password.length <= policy.config.maxPasswordLength, "Check password.");
    requireThat(typeof code === "string" && /^[a-zA-Z0-9_-]{43}$/.test(code), invalid);
    const claim = await store.run("UPDATE split_onboarding_codes SET digest=NULL WHERE digest=? AND expires>?",
      digest(email, code), now());
    requireThat(claim.changes === 1, invalid);
    const hash = await policy.hash(password);
    const id = randomUUID();
    const time = new Date().toISOString();
    await store.atomic(async () => {
      const user = await store.run(`INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt")
        SELECT ?,?,?,TRUE,?,? WHERE NOT EXISTS (SELECT 1 FROM "user" WHERE lower(email)=?)
        ON CONFLICT(email) DO NOTHING`, id, name, email, time, time, email);
      requireThat(user.changes === 1, invalid);
      await store.run(`INSERT INTO account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
        VALUES(?,?,'credential',?,?,?,?)`, randomUUID(), id, id, hash, time, time);
    });
    return {};
  }

  async function workspace(name, member) {
    requireThat(member, "Sign in again.", 401);
    return serialized("workspace:" + member, async () => {
      const user = await store.one(`SELECT "emailVerified" AS verified FROM "user" WHERE id=?`, member);
      requireThat(user?.verified === true || user?.verified === 1, "Verify your email first.", 403);
      const existing = await store.one("SELECT id,name FROM workspaces WHERE owner=? ORDER BY rowid LIMIT 1", member);
      if (!existing) return store.create(name, member);
      requireThat(existing.name === name, "You already own a workspace.", 409);
      await store.access(existing.id, member, true);
      return { id: existing.id };
    });
  }

  return async (action, data, member) => {
    requireThat(typeof mail === "function" && Object.hasOwn(allowed, action), "Unknown route.", 404);
    requireThat(data && typeof data === "object" && !Array.isArray(data) &&
      Object.keys(data).every(key => allowed[action].includes(key)), "Check onboarding fields.");
    if (action === "workspace") return workspace(field(data.name, "workspace name"), member);
    const email = address(data.email);
    if (invites && !invites.includes(email)) {
      if (action === "start") return {};
      throw new Refusal(400, invalid);
    }
    return action === "start" ? start(email) : finish(email, data);
  };
}

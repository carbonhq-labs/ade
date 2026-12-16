# Carbon Cloud on Cloudflare

This is the hosted v7 service, not the `carbon-cloud-test` Worker. Build it without an account or deployment. It needs Workers Paid and Containers for a live run. The public API, billing and compute each stay closed until separately approved.

## What runs where

The edge Worker accepts only the configured HTTPS API origin and single-label preview hosts on a separate site. It checks routes, request limits, native origins and the beta IP list. It has **no** database, billing, mail or Boat credentials. The only exception to the IP list is an exact `POST /polar` with signature headers. Billing verifies the original bytes, freshness and replay protection before reading Polar state. A redirect never grants access.

Four independent Workers expose a named `PrivateRole` entrypoint through service bindings. Their default HTTP entrypoint returns 503. Each has a single EU Durable Object controlling a private Linux container on port 8080. The container runs the same Node 24 role as `split.mjs`. No public port, SSH server or VM for the control plane is needed.

| Binding | Role | What it owns |
| --- | --- | --- |
| `API` | `boat-api` | Verified email, native sessions, workspace and task API, queue admission |
| `SETUP` | `boat-setup` | Repository checks and private credential provisioning |
| `BILLING` | `boat-billing` | `/handoff/<ticket>`, `/polar`, subscription refresh and proof signing |
| `PREVIEW` | `boat-worker` | Queue consumption, private Boat CLI and tunnels, HTTP preview relay |

Postgres remains authoritative. Only Boat runs user projects. The service image has no Boat CLI. The worker logs in with a dedicated credential over stdin, in a temporary home that is discarded on replacement. Do not mount a developer home or snapshot a running container.

The invite-only generator removes Cron Triggers. Check the deployed schedules too: a previously installed trigger can outlive a local configuration change. Containers have a three-minute inactivity timeout. A one-minute trigger keeps a background role running even without customers, and polling Postgres prevents it from sleeping. One named object and `max_instances: 1` limit controller concurrency; the database lease still controls which worker can act. Only readiness probes retry, never customer writes. If the running instance has different settings, it receives SIGTERM and the request fails closed. Reconcile ambiguous writes by request ID.

Drain background roles before rollouts. Cloudflare can activate the Worker before its image. The build context and both Dockerfiles determine a fingerprint checked before role startup and again at readiness. An unready process gets 90 seconds of startup grace, then SIGTERM. If it remains stuck for another 30 seconds the next probe destroys it. Replacement after forced shutdown waits at least 30 seconds.

The instance ID uses sorted setting keys. Drain once before switching from an older controller; its ID can differ even for the same settings. During a supervised check, filter private controller warnings for `Stopping hosted role:`. The reason distinguishes a changed build, changed settings, invalid bindings and a readiness timeout. Never capture raw request headers or bodies. A 503 alone does not prove a stop. Compare container activity by application and placement against Durable Object invocations for the same UTC interval; the instance list can report an inactive slot during a live request.

## Build without deployment

Use Node 24.22+, pnpm, Docker BuildKit for Linux amd64 and the repo's Wrangler 4.170.0 in `apps/web`. Run `pnpm install --frozen-lockfile` at the repository root if dependencies are missing. Work from `apps/cloud` below.

1. Prepare a private file outside the checkout with exactly the ten **public** settings in [hosted.env.example](../ops/hosted.env.example). No credentials, approval flags or role settings. Use `https://cloud.carbonhq.sh` for `CARBON_SPLIT_URL` and a different site's DNS suffix for `CARBON_BOAT_PREVIEW_DOMAIN`. Supply the three distinct monthly product IDs, Polar organization and base64 DER SPKI Ed25519 public key. Never migrate with example values.
2. Generate a fresh configuration and source snapshot on every build. Wrangler can stream the Dockerfile on stdin, so the generator copies only explicitly allowed source files into the build context. Do not deploy a stale `.wrangler/hosted` directory or reuse one across machines.

```sh
set -e
node cloudflare/configure.mjs /absolute/private/path/hosted.env
node --test cloudflare*.test.mjs hostedOps.test.mjs
for role in boat-api boat-setup boat-billing boat-worker edge; do
  ../web/node_modules/.bin/wrangler deploy --dry-run --no-autoconfig \
    --config ".wrangler/hosted/$role.json"
done
```

This builds five Workers and two image variants. For a bundle check without Docker, add `--containers-rollout=none` to the **dry run**. For the network-isolated, four-role Postgres test see [image instructions](image/README.md). No production secrets are needed. Generated configurations have no routes, `workers.dev`, previews, logs or activation values. Never run an unqualified deploy from `apps/cloud`.

### Rehearse the compiled edge

Build `carbon-serve` with `pnpm run build:serve`. Use a disposable local PostgreSQL cluster and clean environment with no real credentials. After generating the configs above with **fixture** pins, run:

```sh
../web/node_modules/.bin/wrangler deploy --dry-run --no-autoconfig \
  --config .wrangler/hosted/edge.json --outdir .wrangler/hosted/bundle
CARBON_TEST_PG_SOCKET=/absolute/path/to/test-socket \
  CARBON_TEST_BETA_EDGE="$PWD/.wrangler/hosted/bundle/edge.js" \
  node --test betaJourney.test.mjs boatWindow.test.mjs
```

Require zero skips. This uses the built Worker with loopback role servers, a fresh v7 database, a local Git checkout and a fixture agent. It checks verified enrollment, stage restrictions, one-use checkout, duplicate payment and task delivery, worker restart, preview revocation and cancellation. No real mail, subscriptions, model calls, Boat machines or repository writes are involved. It does not test Cloudflare scheduling or provider billing.

## Prepare a separate deployment

**Not part of the build.** Require approval before provisioning, migrating, uploading, changing DNS or enabling each live integration. Follow [hosted readiness](../HOSTED-READINESS.md) and the [v7 runbook](../SPLIT-RUNBOOK.md#hosted-task-delivery). Use new databases, identities, keys and accounts. Never promote staging, preview or demo data.

- Use a fresh Neon Postgres database. Give each role its own direct `postgresql://…/database?sslmode=verify-full` connection. No pooler or additional query options. Role names follow the runbook, with hyphens in the deployment name replaced by underscores. Keep owner, monitoring, maintenance, backup and restore credentials outside Cloudflare runtime services.
- Preflight all nine roles offline with approvals absent. Supply the usual loopback ports 4719/4720/4721/4722 for API/billing/setup/worker. For API preflight use an absolute sendmail path; preflight does not call it. The container uses HTTPS delivery instead. Compare v7 digests, verify grants with `boat-check` after approved migration, test restore, and keep the independent monitor outside this failure domain.
- Deploy the four private configs before the edge. Keep the deployment name stable. Use clean operator environments and a protected secret store. Never put secrets in Wrangler JSON, command arguments, build context, logs or the shared settings file. For each Worker use only that Worker's config with Wrangler's `secret put` on stdin. Updating a secret can roll a service; drain first.

The generator sets `INVITE_ONLY: true` on all five Workers. Keep it in every rollout. On each private Worker, set the **separate** `DATABASE_TARGET` secret to the same direct primary hostname and database, `hostname/database` without scheme, credentials, port or query. Check it against the selected primary in Neon, not the URL supplied by that role. A preflight digest alone does not check the database target or login.

Each private Worker takes a `ROLE_ENV` secret containing a JSON object of **strings**. Every object includes `CARBON_SPLIT_DATABASE_URL`. Add only the settings below. The controller supplies the shared variables and role port; do not repeat them. A missing `ROLE_ENV` cannot start a container.

| Role | Additional keys inside `ROLE_ENV` | Separate Worker secret |
| --- | --- | --- |
| `boat-api` | `CARBON_IDENTITY_SECRET`, `CARBON_DISPATCH_SECRET` | `MAIL_TOKEN` for Resend (sending only, verified sender `verify@carbonhq.sh`), `BETA_EMAILS`, `BETA_MODE` |
| `boat-setup` | `CARBON_ENCRYPTION_SECRET` | None |
| `boat-billing` | `CARBON_BOAT_POLAR_TOKEN`, `CARBON_BOAT_POLAR_WEBHOOK`, `CARBON_BOAT_PROOF_PRIVATE_KEY` | None |
| `boat-worker` | `CARBON_DISPATCH_SECRET`, `CARBON_WORKER_SECRET`, `CARBON_ENCRYPTION_SECRET` | `BOAT_CREDENTIAL` restricted to this organization and `BOAT_WINDOW` |

For approved activation only, add `CARBON_BOAT_HOSTED_APPROVE` equal to the deployment name inside the API, setup and billing objects. The worker instead requires `CARBON_BOAT_APPROVE` equal to the deployment name. A scheduled worker can start even if the edge is closed. Leave all GitHub App and publishing settings absent. A catalog-management token is not a runtime billing token.

## Supervised Boat check

Use a dedicated organization, not a personal wallet. In [Boat's extra-start settings](https://docs.boat.dev/limits), `off` only disables invoicing. Require `fail`, an empty wallet, no packs and auto top-up off. Changing these settings affects the whole organization and needs its owner's approval. Keep the operator and runtime credentials separate. Never use the operator's home in the container.

Prepare a private JSON file with exactly `deployment`, `teamId` (the intended Boat organization ID), `start` and `end` (absolute Unix seconds, at most one hour apart). Validate the same file during the approved window using the owner's CLI login. Run from `apps/cloud` without runtime credentials:

```sh
env -i HOME="$HOME" PATH="$PATH" CARBON_SPLIT_NAME="$deployment" \
  node ops/check-boat-window.mjs < "$private_window"
```

This only reads billing and unfiltered inventory. The operator must check auto top-up for every session; the runtime key cannot read that setting. A pass is not permission to spend. Before any live work, independently verify the provider's hard limits, cost ceiling, cleanup access and monitoring. Use the exact file as the worker-only `BOAT_WINDOW` secret. Keep the worker's key valid through cleanup. Never enable checkout to test compute or use test payments as entitlements.

Only after approval, add `"triggers": {"crons":["* * * * *"]}` to the private worker config for the session. Neither task submission nor `/health` starts the worker. Verify a fresh lease and only `small` available before admission. Remove the trigger before the end of the window and verify the deployed schedule is empty. Keep billing refresh disabled until separately approved.

Only one `small` machine can run at a time. The worker checks inventory and included time before start, resume and extension. Its reservation cannot exceed the operator cutoff. A restart does not reset that cutoff. These checks are not a monetary guarantee: provider conditions can change, the CLI's relative TTL is not an immediate stop, and model and infrastructure costs are separate.

Close admission and drain **before** expiry. The process shuts down at the cutoff and rejects new spending, but cleanup can fail and a stopped disk remains. Reconcile every running and stopped provider ID against the signed allocation label and database. If the window has closed or a check fails, use the independent operator login for reconciliation. Never extend the window or delete by label to make the check pass. Verify the lease is released, schedules are absent and inventory is empty.

### Boat start-limit email

Deploy the API before the worker. Set `BOAT_ALERT_EMAIL` to one operator address as an **API Worker secret only**. The API's sending-only Resend key must cover `alerts@carbonhq.sh`. The worker's `PLAN_ALERT` binding targets only the API's `BoatPlanAlert` entrypoint. On every supervised container start, Cloudflare intercepts `http://boat-alert.invalid/limit` privately. Do not add a public route. The compute container never receives mail credentials or the operator address.

When the pinned organization's minute, hour or day window is full with extra starts blocked, worker startup, create and resume checks request an upgrade reminder. A failed start gets one more limits read, never another start. Resend deduplicates across restarts by deployment and UTC day. Delivery is best effort, never authorizes compute and never changes a subscription. This does not watch other clients, the read-only operator preflight or an idle fleet. Test with `node --test cloudflarePlanAlert.test.mjs` before rollout; confirm receipt on the first genuine limit event without exhausting the plan to test it.

## Invite-only stages

Keep `BETA_EMAILS` on the API only: a comma-separated list of distinct email addresses, not domains or patterns. Do not copy staging settings or credentials. Set `BETA_MODE` separately on the edge and API. Requests to the API fail closed on a stage mismatch. A change to the API secrets replaces the process; verify readiness after the old instance drains.

| Mode | Admitted traffic |
| --- | --- |
| `login` | Native signup and verification, sign-in, sign-out, free workspace creation, owner overview and a limited catalog. Leave all three other services without role secrets. |
| `billing` | Same plus signed Polar webhook delivery. Does not allow checkout or redirects. Requires separately approved billing service and refresh. |
| `full` | Full private route set. Still requires the IP and account lists. Requires separate approval for purchases, compute and downstream access. |

Keep the edge closed during transitions unless the billing receiver must stay active. After billing starts, roll back to `billing` rather than `login` to preserve cancellation delivery. An exact, freshly signed retry of a committed webhook receives 204 without reapplying it. A changed body, stale signature or failed verification does not qualify. Stage changes do not stop cron, revoke already issued grants or cancel paid subscriptions.

### Removing an invite

Removing an address blocks new API use but does not delete old credentials. In the sign-in phase, close ingress, drain every role, disable cron and monitoring, fence database clients and verify the backup. Remove the address from the API secret. Stay closed if no invitees remain.

If signup never finished, there is no user ID to revoke. Keep that address off the list for at least ten minutes after draining, so any pending code expires before a new invitation.

1. In the clean offline `migrate` environment, supply `CARBON_BETA_REVOKE_ACCOUNT` as the verified user's UUID. From `apps/cloud`, run `node ops/revoke-beta.mjs check`. Confirm the account, deployment and grant counts privately.
2. Only for the approved write, set `CARBON_BETA_REVOKE_CONFIRM` to `REVOKE <deployment> <account-uuid>` and run `node ops/revoke-beta.mjs apply`. Unset the confirmation and run `check` again. Require zero remaining grants. Verify the new backup and invite policy before reopening.

This preserves the user, password, workspace and audit history. It refuses deployments with downstream activity, sharing or billing. Never delete history to bypass a refusal. Once those features are enabled, reconcile external access and payments, stop work, revoke outstanding grants and follow [account removal](../HOSTED-ACCOUNT-REMOVAL.md) where applicable before reopening.

## Ingress and verification

1. Only the edge gets custom hostnames. In Cloudflare configure a proxied API hostname and a proxied wildcard route for the dedicated preview site, with valid certificates on both. Protect unmatched preview requests from falling back to an origin. Do not point either at the collaboration Worker. Do not change the marketing apex. Reject ambiguous raw paths before normalization, bypass caching and disable request-body, path, query, authorization and cookie logging. Check the three generated rate-limit namespace IDs are unused in this account.
2. Set edge secret `BETA_IPS` to comma-separated individual Cloudflare client IPs, not CIDRs. Use a trusted fixed outbound IP for the native client and checkout browser. This is an additional restriction, not authentication. Do not chain untrusted same-zone Workers ahead of this Worker. Set `ACTIVATE` to the deployment name only after private services are ready. The native build uses `VITE_CARBON_CLOUD_URL` equal to the API origin. Public automation webhook routes stay closed; manual and interval schedules remain available.
3. Verify `/plans`, native signup, sign-out and denial from outside the allowlist. `/health` is hidden until `full`, then reports 503 until the worker holds its lease. Keep Polar products unpublished. Register a raw `2026-10` webhook at `/polar` only after separately approving the receiver and secret handoff; select `customer.state_changed` and `customer.deleted` only. Test rejection of unsigned and stale events, plus exact redelivery. Require separate approval for a purchase or any Boat allocation.
4. Before the private sign-in test, verify Cloudflare placement, Neon TLS and sender configuration. Check actual mail delivery with the approved testers. Before opening full access, also verify cron continuity, isolated preview cookies, authenticated Boat forwarding in both directions, loss of a container mid-claim, and recovery without duplicate dispatch or use. Repeat [monitoring and recovery](../HOSTED-READINESS.md) against the deployed services. Local tests cannot prove these provider behaviors.

**Stop:** remove edge activation to close admission. This alone does not stop cron, Boat usage or Polar subscriptions. Pause schedules and reconcile pending deliveries. Fence and drain the worker, revoke its approval, verify lease expiry and check provider inventory and usage before replacement. Revoke billing separately, protect retries, and retain the manifest and backups. Never change the deployment name to bypass a failed takeover.

# Split Cloud rehearsal

The **rehearsal** and **isolated** profiles use synthetic data and a dedicated desktop test build. Do not point a public proxy, real checkout or customer repository at these processes. The API and separate billing listener bind to IPv4 loopback. Neither profile can select Boat. The [private Boat worker](#private-boat-worker) uses a separate database and authorization. No worker accepts inbound public traffic.

## Run the journey

From `apps/cloud`, with Node 24, the workspace dependencies and Rust installed:

```sh
unset BOAT_API_KEY POLAR_ACCESS_TOKEN POLAR_WEBHOOK_SECRET PREVIEW_CODE DATABASE_URL
pnpm run build:serve
node --test split*.test.mjs dispatchQueue.test.mjs desktopTasks.test.mjs privateBoat.test.mjs boatBilling.test.mjs hostedOnboarding.test.mjs
```

For Postgres, repeat with `CARBON_TEST_PG_SOCKET` set to the absolute socket directory of a **disposable local cluster**. The suite needs permission to create and drop databases and login roles, local socket authentication for those test identities, and matching `pg_dump` and `pg_restore` clients. Never enable trust authentication on a shared server. Without the variable the tests use SQLite and skip the Postgres role drill.

`splitCloud.test.mjs` provisions a synthetic verified account, private project, model connection, signed Polar fixture and scoped key. It starts the API **without a worker**, submits a task, checks that no time is reserved, starts the worker and waits for a receipt. The worker launches local `carbon-serve` with a fixture agent. Retrying the same request and adding a reply leave one reservation. The test closes both processes and removes the database.

`splitRoles.test.mjs` verifies email with a local mail trap, then runs onboarding, a signed billing event, a task, a reply, access revocation and periodic refresh using distinct Postgres logins. It attempts forbidden queries directly, not just through HTTP. A fresh database accepts no paid work. There is no verification bypass. The CLI API rejects `/polar`.

## Try desktop checkout without providers

Use a disposable local Postgres cluster and build `carbon-serve` as above. The fixture creates a unique database and three temporary logins. It runs the API, billing and private worker in one test process with separate database connections. Only this fixture adds an empty private project and synthetic model connection after checkout. Never use it on shared infrastructure. From `apps/cloud`:

```sh
unset BOAT_API_KEY POLAR_ACCESS_TOKEN POLAR_WEBHOOK_SECRET DATABASE_URL PREVIEW_CODE
CARBON_TEST_PG_SOCKET=/path/to/test/socket DESKTOP_ORIGIN=http://127.0.0.1:1420 node fixture-desktop.mjs
```

In another shell, from `apps/desktop`:

```sh
VITE_CARBON_CLOUD_URL=http://127.0.0.1:4719 pnpm dev --host 127.0.0.1
```

1. Open `http://127.0.0.1:1420/demo/workspace-cloud.html`. Choose **Create an account** from sign-in or **My account**. Use a synthetic email and a unique disposable password. The fixture prints the path of a private mailbox file, not its contents. Paste the latest code from that file into Carbon. Do not share it.
2. Name the unpaid workspace and select a plan. In the new tab, leave the payment unconfirmed and return to Carbon. **Check payment** must not give you an allowance. Confirm the test subscription in the other tab. Check the verified plan and available weighted minutes, then continue into the desktop.
3. Choose **New private task** under the workspace’s Sandbox heading in the sidebar (above Profile in the browser harness). Refresh if the test project is still being prepared. Pick a size and send a short task. After the worker accepts it, wait for the test agent’s message, then reply. The reservation should not double. Close the chat and reopen it from the task list.
4. In **My account**, select **Manage subscription** and cancel. Check that Carbon removes the allowance and sandbox tasks. `desktopTasks.test.mjs` checks queued writes, lost responses, changed configuration, sign-out and cancellation on a real local guest.
5. **Continue with Free** never needs a subscription or account. The test allowance cannot enable paid machines, shared projects or Atoms. Sign out before ending the drill.
6. Stop the fixture with Ctrl+C before shutting down Postgres. It removes the mailbox, database and roles. A hard kill can leave test data behind: check the isolated cluster for `desktop<uuid>` and matching `carbon_desktop<uuid>_*` logins before discarding the cluster.

For a different port, set `PORT` on the fixture and match `VITE_CARBON_CLOUD_URL` to the printed API address. Match `DESKTOP_ORIGIN` to the exact browser origin, including the port. The API allows only that optional loopback origin, its own origin and the packaged Tauri origins.

## Basic rehearsal

1. Use a new database, an unprivileged OS account and private directories. Deny outbound network access except to the dedicated database. Keep clocks synchronized. Do not share a database, secret or process environment with the preview, demo or private machine service.
2. Set `CARBON_SPLIT_PROFILE=rehearsal`, `CARBON_SPLIT_NAME` (3–63 lowercase letters, digits or hyphens, starting with a letter or digit), and `CARBON_SPLIT_URL=http://127.0.0.1:4719` or another free loopback port. Choose exactly one of `CARBON_SPLIT_DATABASE_URL` for Postgres or `CARBON_SPLIT_FILE` for a local SQLite file. Prefer Postgres for separate processes.
3. Generate five independent random secrets of at least 32 bytes. Inject them from private storage, not arguments, shell history or the desktop bundle. Every role needs `CARBON_DISPATCH_SECRET` and `CARBON_PROOF_SECRET`. Add only the keys listed below. The CLI fixes the products to `test-plus`, `test-pro` and `test-max`.

| Command | Additional secrets | Purpose |
| --- | --- | --- |
| `node split.mjs migrate` | All three below | Initialize an empty database. Run one migrator, with the services down. |
| `node split.mjs api` | `CARBON_IDENTITY_SECRET` | Verified email sign-in, key management, usage, activity and queue admission. No guest or model decryption key. |
| `node split.mjs worker` | `CARBON_WORKER_SECRET`, `CARBON_ENCRYPTION_SECRET` | Own the fleet, decrypt connections and run simulated tasks. No sign-in or Polar credentials. |
| `node split.mjs status` | None | Schema version, last heartbeat, ownership, active machines and queue counts. Queue reads also reconcile stale claims. |
| `node split.mjs erase` | Same as migrate | Offline workspace deletion, with the confirmation below. |

4. Verify version 2. To upgrade a version 1 rehearsal, stop both roles cleanly, back up the database and rerun `migrate` with the original secrets. The upgrade adds verification codes, billing retry records and indexes. It does not convert symmetric proofs into isolated credentials. A mismatched deployment, URL, product order, relevant secret or schema fails startup. An interrupted initial migration stays at version 0; rerun the same migrator with the same secrets. Never edit the mode or manifest to get past a refusal.
5. Start one worker, then the API. `GET /health` returns 200 for a current worker lease and 503 otherwise. For planned shutdown stop the API first, let queued and claimed counts reach zero, then send the worker SIGTERM. It drains in-flight work and stops local guests. Verify zero active machines and no owner. Shutdown is not a disk snapshot.

## Isolated Postgres profile

Use this profile to check production permission boundaries **without** activating live providers. Use a new empty Postgres database, not a restored demo, preview, private service or basic rehearsal. Use a separate database owner for offline commands. The owner must own the database and its tables. Keep each runtime in its own OS account and network boundary. Do not reuse logins across deployments. The worker is trusted with customer model decryption and the fleet, not with identity or proof signing.

1. Set `CARBON_SPLIT_PROFILE=isolated`, the same loopback `CARBON_SPLIT_URL` for all roles and a unique `CARBON_SPLIT_NAME` of 3–45 characters. For `team-drill`, have the database administrator provision these roles, with independent authentication managed outside SQL history:

   ```sql
   CREATE ROLE carbon_team_drill_api LOGIN NOINHERIT;
   CREATE ROLE carbon_team_drill_worker LOGIN NOINHERIT;
   CREATE ROLE carbon_team_drill_billing LOGIN NOINHERIT;
   ```

   Hyphens in the name become underscores. Use no memberships, elevated attributes, object ownership or additional grants. Use the default `public` search path. Migration revokes PUBLIC database privileges and schema creation **in this dedicated database**. It grants only the operations listed in `splitRoles.mjs`. Nullable `split_guard` columns let the roles take Postgres row locks without permission to change identity, membership or billing fields. Row policies protect accepted writes and block worker deletion of access grants. The manifest pins those policies. Verify them again after restoring a backup.
2. Generate an Ed25519 pair in private storage. Supply `CARBON_PROOF_PUBLIC_KEY` as single-line base64 DER SPKI to all roles. Only billing gets `CARBON_PROOF_PRIVATE_KEY` (base64 DER PKCS#8). Do not set `CARBON_PROOF_SECRET`. Pin `CARBON_SPLIT_PLUS_PRODUCT`, `CARBON_SPLIT_PRO_PRODUCT` and `CARBON_SPLIT_MAX_PRODUCT` to the same three distinct **sandbox** product UUIDs on every process. The automated tests inject local equivalents and do not call Polar.
3. Set `CARBON_SPLIT_DATABASE_URL` separately per process. The isolated CLI requires the same `CARBON_SPLIT_BILLING_PORT` on migration, API and billing. This separate loopback address is pinned at migration. To upgrade an isolated version 2 or 3 installation to **version 4**, stop all roles, back up the database, then run `migrate` with the original secrets and billing port. Version 3 added one-time tickets. Version 4 adds encrypted conversation snapshots and lets the worker check session ID, member ID and expiry, but not read bearer tokens. Verify `status` before restarting. Do not reuse the basic rehearsal database, which stays at version 2.

   The following table replaces the basic rehearsal secret table. Use a protected secret manager and TLS for remote database connections. Never put URLs containing passwords on command lines.

| Command | Database identity | Extra configuration |
| --- | --- | --- |
| `node split.mjs migrate` or `erase` | Offline owner | Dispatch, identity, worker and encryption secrets as in the basic rehearsal. No private billing key. |
| `node split.mjs status` | Offline owner | `CARBON_DISPATCH_SECRET` only. |
| `node split.mjs billing` | Billing | Private signing key, `CARBON_SPLIT_BILLING_PORT` (different from the API port), `CARBON_SPLIT_SANDBOX_TOKEN` and `CARBON_SPLIT_SANDBOX_WEBHOOK`. |
| `node split.mjs api` | API | `CARBON_DISPATCH_SECRET`, `CARBON_IDENTITY_SECRET`, `CARBON_SPLIT_SENDMAIL` for onboarding, and optionally `DESKTOP_ORIGIN` for browser testing. |
| `node split.mjs worker` | Worker | `CARBON_DISPATCH_SECRET`, `CARBON_WORKER_SECRET`, `CARBON_ENCRYPTION_SECRET`. No mail, identity, Polar or signing credentials. |

4. Migrate once. Start billing, worker and API in that order. On startup, a runtime checks its login, effective table and sequence grants and row security. Wrong login, missing or extra grants, a mismatched public key or signing material in the wrong role must stop startup. Stop all roles if privileges change; correct grants as the owner and restart. Never substitute an owner URL. The isolated API can enqueue and read receipts but cannot claim work or reconcile expired leases. The worker or offline `status` reconciles those. On shutdown, stop the API, drain the worker, then stop billing and let outstanding refreshes finish.

### Verify a new account

Registration is opt-in. Set `CARBON_SPLIT_SENDMAIL` only on the API to an absolute path to a private sendmail-compatible transport. It receives a message on stdin with `-i -t` and a minimal environment. Use a local test mailbox; do not send to real recipients. No codes are returned through HTTP or written to application logs.

1. POST JSON `{email}` to `/onboarding/start`. The response is the same for existing addresses and throttled requests. Limits: one message per minute per address and 100 per ten minutes across the service.
2. Within ten minutes, POST `{email,code,name,password}` to `/onboarding/finish`. Only the recipient chooses the password. The code becomes usable only after the mail transport accepts it. Resending retires the old code, even if an earlier submission finishes late. The service stores a keyed digest, not the code.
3. Sign in separately at `/api/auth/sign-in/email` with `{email,password}` and the configured `Origin`. Use the returned `set-auth-token` as a bearer token for POST `/onboarding/workspace` with `{name}`. A retry returns the same first workspace. No plan, connection, API key or compute is granted. Free stays local.
4. In the isolated profile only billing accepts POST `/polar`. The first entitlement needs a fresh signed customer event and matching authoritative state. Project and model setup in the test is an offline fixture, not a public onboarding route.

### Desktop task delivery

Only the isolated overview advertises `privateTasks`. The desktop uses the signed-in session, never a personal API key. POST `/desktop/create` or `/desktop/reply` returns a queue receipt. The worker checks the original session, email, signed plan, project access, model connection, project setup and machine rate again at dispatch. Replies are limited to the creator’s private tasks. Up to 100 admitted writes per person and project per UTC day share the normal workspace allowance and queue limits.

Carbon saves only the request and project IDs for recovery, scoped to the endpoint, user, workspace and destination. Reopen **Check task delivery** or the conversation to query `/desktop/receipt`. The worker can finish while the window is closed. An offline worker cannot reconcile overdue requests until it returns. Dismissing a receipt does not cancel work. Never send a replacement just because the response was lost.

`/desktop/read` serves the most recent encrypted snapshot, not a direct guest connection. The worker saves the transcript returned by a desktop reply in the same transaction as delivery acceptance. Before recording success for a create or reply, it reads the guest again to pick up any new answer. If that read fails, the last snapshot stands and the receipt still confirms delivery, not model completion.

While a private task runs the worker also samples the latest conversation page about every five seconds. It keeps up to 60 user, assistant or system messages and 128 Ki characters per machine. A stopped machine has only its last saved snapshot. No tool output, interactive approvals, machine controls or full history in this profile. The scoped API event stream remains metadata-only.

### Checkout and portal

Only an authenticated, verified workspace owner can POST `/checkout` with `{workspace,plan}` or `/portal` with `{workspace}`. The API returns a one-use billing URL, not a Polar credential. Tickets expire after 60 seconds; a spent ticket counts toward the limit of five per workspace and 100 total per minute. Do not log full request URLs. Billing checks ownership again, validates the [checkout](https://polar.sh/docs/api-reference/checkouts/create-session) or [customer session](https://polar.sh/docs/api-reference/customer-sessions/create) and redirects to the sandbox. No worker has access to the ticket table.

`/return` and **Check payment** never grant access. Carbon reads `/overview` and waits for the signed billing event. With a real [Polar sandbox](https://polar.sh/docs/integrate/sandbox), delivery to the private billing listener requires a separately authorized transport; a browser redirect is not a substitute. If a handoff fails, open a new one rather than sharing or replaying the previous link. Do not relax the destination allowlist or switch to live credentials. The local fixture simulates these calls and signs its own test events.

### Refresh and incidents

Billing checks up to ten due links on startup and every minute. It refreshes at 12 hours or the end of the paid period, whichever comes first. A valid signed prior link is required. A new webhook supersedes an in-flight refresh. There is no grace period after proof or subscription expiry.

A lookup failure revokes access immediately. A previously signed link can retry after 1, 5, 15 and 60 minutes; the retry record is signed, bound to the original workspace, customer and subscription, and confers no access. Cancellation, a mismatch or exhausted retries require a fresh signed event. A signed deletion permanently retires that customer for the workspace. A hash of that pair stays alongside the replay guards so delayed events cannot restore access. Never replay an old delivery.

Monitor overdue rows in `split_billing_retries`, proofs older than 12 hours, billing process health and `workspace_log` revocations; `/health` covers the worker only. If the signing key is suspect, stop admission and the worker immediately. Restore from a trusted source or rebuild; do not edit proof rows or downgrade profiles.

## Private Boat worker

**Off by default.** The worker-only `boat` profile (v4) has no API or entitlement issuer. [Hosted onboarding](#hosted-onboarding) requires a new v5 database. Neither accepts sandbox payments. Deployment, live billing and paid compute each need separate approval.

### Offline verification

1. Use a fresh Postgres database and service account. Never restore or upgrade a rehearsal, preview or collaboration database into this profile. Use the same restricted login names and grants as isolated Postgres, with a distinct deployment name. Keep the API and billing logins inaccessible to the worker. Generate fresh secrets and an independent Ed25519 key pair. Keep its private half outside the deployment.
2. Set `CARBON_SPLIT_PROFILE=boat`, `CARBON_SPLIT_NAME`, `CARBON_SPLIT_URL` to the intended HTTPS origin (no path or trailing slash), and `CARBON_SPLIT_DATABASE_URL` for each role. Pin the base64 DER SPKI key in `CARBON_BOAT_PROOF_PUBLIC_KEY` and three distinct product UUIDs in `CARBON_BOAT_PLUS_PRODUCT`, `CARBON_BOAT_PRO_PRODUCT`, `CARBON_BOAT_MAX_PRODUCT`. UUID syntax alone does not prove a product is live.
3. On the **empty** database the offline owner runs `node split.mjs migrate` with the same four secret types as the isolated owner. This creates `split-boat`, not `split-isolated`. The owner commands `status` and `grant-monitor` and the separate `monitor` login follow the same rules as isolated Postgres. Never copy credentials across profiles.
4. Supply only the restricted worker URL and the dispatch, worker and encryption secrets in addition to the pinned public settings. Do not supply identity, signing, mail, Polar, preview, sandbox or `BOAT_API_KEY` credentials. Run `node split.mjs boat-check`. It verifies configuration, schema, login, permissions and row policies without claiming a lease, touching the queue or calling Boat.

The manifest binds the mode, deployment name, HTTPS origin, ordered product IDs and public key. The queue and conversation keys are derived separately for this binding. The worker accepts only the signed `carbon/boat-billing/v1:<binding>` entitlement domain, never a `carbon/split-billing/v1` sandbox proof. The desktop session or scoped key, verified membership, project, model connection, rate and remaining allowance still need to pass at dispatch.

### Activation boundary

`worker` remains simulation-only. The separate `boat-worker` command also requires `CARBON_BOAT_APPROVE` to match the deployment name. Leave it unset. This is an operator interlock, not a credential. After approval the host needs a dedicated Boat CLI login under its private `HOME`; the CLI receives no database or model secrets. Never share a provider account with standalone or sandbox work.

The worker checks fleet availability and owns the lease before issuing Boat commands. It uses private machines, a bounded TTL, authenticated forwarding and the same reservation across reconnects. After a failure fence the old worker and compare provider inventory before takeover. Verify the machine ID, guest session, receipt and usage; never infer continuity from a successful reconnect alone. Version 4 and 5 handle task creation and replies. Version 6 adds [queued private workflows](#queued-private-workflows), not interactive jobs or snapshot builds.

Reservations and renewals end no later than the signed proof's freshness cutoff or the subscription expiry, whichever comes first. A missing, conflicting or out-of-bounds reservation blocks reattachment. Stop retains a Boat disk. **Offline `erase` is disabled for Boat**. For private v7 see [single-disk cleanup](#single-disk-cleanup) or [offline account removal](HOSTED-ACCOUNT-REMOVAL.md).

`privateBoat.test.mjs` uses disposable Postgres, a test signing key, a real local `carbon-serve` with a fixture agent, and simulated Boat CLI, tunnels and model upstream. It checks the actual HTTP gateway, worker replacement, duplicate requests, revocation and stop. It does not prove live Boat, live payments or production readiness.

### Single-disk cleanup

**Operator only, hosted v7.** Cancellation stops compute but does not authorize disk deletion. Independently verify the owner's identity and explicit request for this one disk, retention obligations and actual cancellation with billing. A charge failure, lookup outage, suspension, expired proof or scheduled cancellation is not enough. The worker sees revoked access, not why it was revoked. Do not proceed if uncertain.

1. Close admission, drain dispatch, stop the worker cleanly and fence restarts and other provider writers. Confirm the target is a stopped, private, workspace-owner task or Atom with no active reservation, pending prompts, uncertain writes, shares, previews or linked work. Record its workspace, owner, machine UUID and saved Boat ID. Compare a complete provider inventory with independent records, including the other disks. Never change database flags to make a machine eligible.
2. From `apps/cloud` use Node 24 and only the hosted v7 `boat-check` environment (restricted worker login, public pins and three worker-side secrets). Run `node split.mjs preflight boat-cleanup` before adding approvals. Use the dedicated operator Boat CLI login, not an API key. No compute window, publishing credentials or `CARBON_BOAT_APPROVE`.
3. For `node split.mjs boat-cleanup` alone, inject the following variables, each prefixed with `CARBON_BOAT_CLEANUP_`. Use exact values from the approved request, not a pasted command from a requester.

   | Suffix | Value |
   | --- | --- |
   | `APPROVE` | Deployment name |
   | `TEAM` | Independently pinned Boat team ID, **not** the Polar organization |
   | `WORKSPACE`, `MACHINE`, `PROVIDER` | Workspace UUID, machine UUID, saved `bx_…` ID, respectively |
   | `VERIFIED` | `CANCELLATION AND DELETION REQUEST FROM <owner-UUID>` |
   | `CONFIRM` | `DELETE <deployment> <team> <workspace> <machine> <provider>` |

The command holds the worker lease without claiming jobs, starting machines or sweeping siblings. It checks the Boat team, ownership, signed allocation, stopped state and unique ID/label match, records approval, checks again and deletes by ID. Only confirmed absence by **both** ID and label permits the database cleanup. Usage, receipts, workspace and account remain. Recheck inventory independently and verify siblings before reopening admission.

**Interrupted or uncertain result:** fence the process and inspect the database and provider. Before approval, a crash rolls back the lease and no deletion has started. After approval, let the lease expire. If already deleted in Carbon, do not repeat. If the disk is absent but Carbon still records it as stopped, repeat the checks and use `RECONCILE` instead of `DELETE` in `CONFIRM`. This never sends a delete. It requires the saved approval for the same target, session and reservation, and a fresh complete inventory in the pinned team. A failed reconciliation leaves the old lease in place. If the disk remains, investigate and obtain fresh approval before retrying `DELETE` after clean shutdown. If a worker takeover is needed, escalate rather than start compute or clear a lease by hand. Never infer consent from a missing disk.

Local drill: `node --test boatCleanup.test.mjs` with a disposable Postgres socket as above. The CLI, billing and guest fixtures use synthetic data; no live provider is tested.

## Hosted onboarding

**Preparation only. Leave both approval variables unset.** For a local drill, use a disposable Unix socket in `CARBON_TEST_PG_SOCKET` and run `node --test hostedOnboarding.test.mjs boatBilling.test.mjs` without live credentials. The fixture provisions and removes its own database, roles and local guest. Mail, Polar, GitHub, Anthropic and Boat are simulated. The test checks the worker's setup inputs; it does not clone a real repository or run its install command.

For a separately approved deployment use the Boat settings above, with a fresh deployment name, database, secrets and signing pair. Pin `CARBON_BOAT_POLAR_ORGANIZATION` to the same dedicated organization UUID on **every** process, including migration, worker and monitor. This changes the manifest binding and selects v5. Do not upgrade an existing v4 database in place. Provision a fourth restricted `LOGIN NOINHERIT` role, `carbon_<name>_setup`, alongside API, billing and worker before migration. Restore all four logins, their `CONNECT` grants and the setup insert policy when testing recovery.

Each hosted listener has a separate `CARBON_BOAT_LISTEN_PORT` on IPv4 loopback, its own database URL and an independent process environment. `node split.mjs` requires `CARBON_BOAT_HOSTED_APPROVE` equal to the deployment name for these commands. This does not authorize `boat-worker`.

The worker publishes supported machine sizes after checking Boat limits on startup. The API advertises those sizes only while the worker holds its lease. If no machines appear, check the lease and the worker's startup result. Restart the worker under the takeover procedure after a fleet change. A missing plan or worker does not remove the owner’s link to manage an existing Polar subscription.

| Command | Additional private settings | Responsibilities |
| --- | --- | --- |
| `boat-api` | `CARBON_IDENTITY_SECRET`, `CARBON_DISPATCH_SECRET`, absolute `CARBON_BOAT_SENDMAIL` path | Verify email, sign in, create an unpaid workspace, issue setup and billing tickets, enqueue tasks. No provider decryption or signing key. |
| `boat-billing` | `CARBON_BOAT_PROOF_PRIVATE_KEY` (base64 DER PKCS#8), `CARBON_BOAT_POLAR_TOKEN`, `CARBON_BOAT_POLAR_WEBHOOK` | Own checkout, portal, webhooks and refresh. No identity, queue or encryption secrets. |
| `boat-setup` | `CARBON_ENCRYPTION_SECRET` shared with the worker | Verify repository, branch and personal keys. Insert private project settings and encrypted credentials. Cannot read session tokens, change existing keys, grant a plan or claim a task. |

Use one trusted HTTPS origin matching the desktop's `VITE_CARBON_CLOUD_URL`. Route exact `/provision` to setup, `/handoff/<ticket>` and `/polar` to billing, and API routes including `/return` to the API. Reject ambiguous paths and redirects. Never log request bodies, authorization, cookies, ticket paths or redirect locations. Preserve webhook bytes and signature headers. Limit body sizes, timeouts and request rates at ingress, including mail and authentication. No custom browser origin is allowed.

Use an organization token with checkout read/write, customer state read, `subscriptions:read` and customer session creation. Subscribe to `customer.state_changed` and `customer.deleted`. Configure one fixed monthly USD price per product ($15, $50, $100), no trials or discounts. A browser return never grants access. Billing validates the signed delivery and fetches the customer, subscription and initial successful checkout, including deployment metadata and catalog prices. If the first lookup fails temporarily, retry the signed delivery. If the provider exhausts retries, reconcile the checkout before allowing a new purchase. Never edit an entitlement manually.

After verification, the owner selects **Set up private project**. A single-use, two-minute ticket tied to the login replaces the session bearer for this request. Use a GitHub token scoped to read the repository's contents and a personal Anthropic API key. Only use trusted code. Private variables reach the agent after initialization, not the initialize command. Existing keys are reused, not overwritten. The first hosted task supports Claude Code only. Rotation, disconnection and provider-aware deletion still need separate work. Treat setup as a trusted secret-handling service, not a public database client.

## Queued private workflows

Version 6 extends the hosted Boat profile only. **Off by default.** For an approved upgrade, stop admission, drain claims, shut down the worker and other services, and back up the v5 database. Keep all four runtime logins and the original deployment pins and secrets. Set `CARBON_BOAT_WORKFLOWS=1` on every role, including the offline owner and monitor. Run `node split.mjs migrate` as the owner, then check `status` and `boat-check`. The same setting works on a fresh hosted database. Restore the v5 backup with its matching code for rollback; never change the version by hand. This setting does not replace either approval gate.

To rehearse locally, build `carbon-serve` and use a disposable Postgres socket as above. Run `node --test queuedWorkflows.test.mjs splitAutomation.test.mjs splitReviews.test.mjs` from `apps/cloud`. No live provider keys are needed. The hosted fixture runs real login, payment verification, queue and local guest code with simulated providers. The review tests also use disposable Git repositories.

- **New private Atom** creates a named, private project machine. Send messages to the existing conversation. Sending to a stopped Atom queues a resume and reply at the displayed rate. The receipt and message journal prevent a lost reply acknowledgement from becoming a second send.
- **Automations** can run manually, on an interval, or from a signed webhook. Choose a fresh private task or your own project Atom. Confirm the account, project setup, branch, size, rate, daily limit and retry policy. The API also accepts signed GitHub and Slack events for configured triggers. Forward exact POST `/automation-events/<schedule UUID>` to the API, preserving the raw bytes and signature headers. Never log bodies, signing keys or delivery URLs. The API verifies and records an event but cannot allocate a machine. The worker rechecks the runner’s standing consent at launch. Signing out blocks pending desktop commands; pause or delete a saved automation to stop future runs.
- **Private reviews** need read access to contents and pull requests. Choose manual, once or every push. The worker checks the exact head and base, runs bounded passes without project initialization or personal variables, and keeps findings and triage in Carbon. The hosted GitHub transport never posts a review or changes a repository. The existing standalone publication flow is separate.

`POST /workflows/submit` takes `{workspace, requestId, action, data}`. Use a fresh UUID per intent. Keep it through timeouts and query `/workflows/receipt` with `{workspace, requestId}` under the original login. The worker commits settings and the encrypted response together with the receipt. Responses expire after 15 minutes. Refresh history instead of blindly reissuing a mutation. Rotate a lost webhook secret by pausing and re-enabling the automation.

`schedule_events` and `review_rounds` retain the workflow history. A worker-generated dispatch identifies the exact run attempt or review round. `dispatch_audit` tracks claim delivery, not model success. A queued launch can wait for capacity; the claim deadline still applies. Existing Atom work and commands can proceed without a free machine slot. Check run history for the final outcome. On takeover, reconcile interrupted sends and review passes without repeating an ambiguous external action.

## Hosted task delivery

Version 7 adds private HTTP previews and one-teammate handoff. GitHub publishing is a separate opt-in. **Leave all approval variables unset until separately authorized.** Start with the [offline preflight and security audit](HOSTED-READINESS.md). The collaboration preview, demo and older profiles cannot select these features.

1. For an approved v6 upgrade, stop admission, drain claims, stop all roles cleanly and back up Postgres. Keep the four logins, deployment name, proof key, organization, products, secrets and API origin. Set `CARBON_BOAT_DELIVERY=1` and `CARBON_BOAT_PREVIEW_DOMAIN` on all roles, including offline commands and the monitor. Delivery implies the v6 workflows. Use a lowercase DNS suffix without `https://`, a wildcard or a port, on a **different site** from Carbon. Run `node split.mjs migrate` as owner, then `status` and `boat-check` with their usual credentials. Check version 7. Never edit the manifest. Roll back from the matching v6 backup and code only after reconciling machines, usage and external writes.
2. Give `boat-worker` its own loopback `CARBON_BOAT_PREVIEW_PORT`. Terminate TLS for `*.<preview-domain>` at an isolated proxy. Forward only single-label preview hosts to this listener, preserving Host, Origin, cookies and path. Never route API, setup or billing traffic there. Disable caching, request logging and redirects. Limit request sizes, rates and timeouts. The relay buffers HTTP only (1 MiB request, 8 MiB response, 15 seconds). No WebSockets, service workers or application cookies. Do not expose admin or debug ports.
3. To enable writes, install a dedicated GitHub App only on approved repositories. Grant Contents and Pull requests read/write, Checks and Commit statuses read, Metadata read. No workflow writes or protection bypass. Give **only** `boat-worker` `CARBON_BOAT_APP_ID`, `CARBON_BOAT_APP_SLUG`, `CARBON_BOAT_APP_PRIVATE_KEY` (PEM) and `CARBON_BOAT_PUBLISH_APPROVE` equal to `CARBON_SPLIT_NAME`. Omit all four to disable publishing. Neither the API nor the checkout receives the App key. Keep the owner's GitHub token read-only; their account still needs push rights. The hosted and worker approval gates still apply.
4. Route `/workflows/submit`, `/workflows/receipt`, `/desktop/read` and `/team/revoke` to the authenticated API. Use **New private task** after enabling publishing. Old checkouts, Atoms, reviews and scheduled runs do not acquire publishing rights. Review the exact changes in **Pull request**. Publishing uses a dedicated task branch. Open PRs are polled roughly every 90 seconds, not through a delivery webhook. Automatic fixes require a test command and consent to billed resumes, stop after two rounds and never merge. Merge requires separate confirmation of a green current head.
5. **Share task** authorizes one verified Carbon account to read the whole task and reply while it runs, not to join the workspace or publish. Trust them with the checkout and environment. Replies use the owner's model account and workspace allowance (100 teammate dispatch attempts per task per UTC day, including rejected attempts recorded by the worker). Share individual ports separately in **Previews**. A copied link alone grants nothing. Open from Carbon to exchange a one-use 60-second ticket for a host-only cookie valid for at most 30 minutes. Reopen after worker restart.

**Incident response.** Revoke the named grant in **Manage access**. The API deletes it without waiting for the worker, including its preview grants. This blocks future reads, queued replies and preview requests, not an already accepted turn or data already downloaded. Publication stays on hold. Stop the machine if needed. For suspected publication misuse, hold publishing, suspend the App installation and isolate the worker. For preview exposure, block the wildcard route. Inspect the receipt, branch head, PR and provider state before retrying an ambiguous write. Never replay it from a backup. Resume publishing manually only after checking the diff.

## End-to-end delivery rehearsal

Run these paths from `apps/cloud` on a disposable machine with Node 24, Git, Python 3, Rust, pnpm and a local PostgreSQL cluster. Use the Unix socket directory of a **test** cluster where your login can create databases and roles. Keep real provider credentials out of the environment. The fixtures start their own loopback listeners and remove their databases, roles and checkouts. They do not use an existing deployment.

```sh
unset BOAT_API_KEY
export CARBON_TEST_PG_SOCKET=/absolute/path/to/test-socket-directory
pnpm run build:serve
node --test --test-name-pattern='(private|hosted) delivery:|hosted v7|hosted hold|v7 grants' deliveryRehearsal.test.mjs queuedWorkflows.test.mjs
```

Expect **eight passed, zero skipped**. An unset socket runs the private path on SQLite and skips hosted validation. A skip is not a hosted pass.

1. **Private machine service.** A teammate files a workspace issue. The owner copies its number, title and instructions into a private task. A scripted agent edits a local Git clone through `carbon-serve` and runs the singular-label test. The authenticated HTTP preview shows the bug: `2 item`. The owner approves the exact diff and opts into follow-up. The GitHub App client opens one fixture PR. The simulated check runs a second assertion against the published Git tree and fails on the plural.
2. **Recovery.** Deliver the same signed failure twice. Restart the machine service and guest after the fix turn, before retesting or pushing. A fresh delivery ID for the same failure wakes the saved work. Expect one repair prompt, one follow-up test, two commits on the same branch, one PR and no merge. The stable preview URL needs a new sign-in and now returns `2 items`. Revoking GitHub write access blocks the next review reply.
3. **Handoff.** The owner records the PR, head and preview on the issue and shares the test report, task, project and preview. A teammate with no provider connections continues the same conversation and verifies the fix without a new checkout. This does not transfer publishing rights. The task still uses the creator's model account. Removing project access blocks chat, the artifact and the existing preview cookie. After the owner stops the task, the two reservations must not overlap or retain unused time.
4. **Hosted v6, separate database.** The owner completes verified signup, checkout and project setup. Submit the same task twice, restart the worker before dispatch, then restart again after saving the answer. Expect one job, one launch, one reservation and a readable test result. Both direct and queued requests for issue creation, publication, previews and sharing must fail. The issue text here is supplied in the prompt, not synced from the private service.

5. **Hosted v7.** Upgrade a disposable v6 database. Check the restricted logins. Expect one PR, one tested fix after restart, a review reply and no merge. A hold during testing must block the push. Redeem a teammate's ticket over loopback HTTP, read the preview and send a reply. Revoke access before a queued message runs. Check the old cookie, transcript and pending message are denied. A fresh grant restores transcript access, not the old cookie. Confirm the owner can stop and resume the machine.

This tests HTTP, session and permission checks, real local Git trees, Node assertions and guest processes. GitHub, the model, provider networking, Boat, mail and billing are fixtures. A restart is not uninterrupted execution or a power-loss test. Hosted issue creation and cross-service synchronization are not supported. Do not bridge databases, forward a personal write token or route hosted traffic to the private service. Wildcard DNS, TLS and live providers need separate verification and approval.

## Read-only fleet check (isolated Postgres v4)

For hosted v7 use the [hosted role settings](HOSTED-READINESS.md#prepare-without-activation) instead of the isolated settings below. Re-run `grant-monitor` after upgrading. The monitor also verifies the preview domain and requires inventory even with no recorded machines. `overdueDeliveries` means an unheld PR poll is at least five minutes late. `proofDeadlineMismatch` means an active machine lacks a current proof timestamp or its reservation extends past proof freshness. Stop new work and check the worker, billing refresh and provider deadline. The monitor cannot verify signatures or read delivery contents.

Use `node split.mjs monitor` from an independent runner, not `status`: `status` can reconcile the very claim you want to inspect. The monitor takes a read-only, repeatable-read snapshot using database time. It never claims work, extends leases, changes usage or contacts Boat.

1. For `team-drill`, create `carbon_team_drill_monitor LOGIN NOINHERIT` like the other restricted logins. Give it separate authentication. On the migrated database run `node split.mjs grant-monitor` once with the owner's **status** environment. This grants column reads only. It does not remove existing privileges; an overprivileged login fails the check. Deployments not using monitoring need no migration or fourth login.
2. For the check itself use the monitor's `CARBON_SPLIT_DATABASE_URL`, `CARBON_SPLIT_PROFILE=isolated`, `CARBON_SPLIT_NAME`, `CARBON_SPLIT_URL`, `CARBON_PROOF_PUBLIC_KEY` and the same product IDs as the worker. **No** dispatch, worker, encryption, identity, signing or provider secrets. Do not reuse the grant command's environment.
3. Run every 30 seconds under an external scheduler with a timeout and no overlapping runs. Exit **0** means no alerts in the checked data, **2** means incidents, **1** means the check failed. Treat timeout, missing output and failure as loss of monitoring, not a healthy fleet. Route nonzero exits to the on-call operator. Suppress expected offline alerts during planned shutdown. This command does not install a scheduler or send notifications.

The JSON line contains counts, not IDs or prompts. Compare `queue.failed` and `queue.expired` across runs. `alerts` contains only nonzero counts:

- `workerOffline`, `invalidHeartbeat`, `lostClaims`, `overdueJobs`: no current owner lease, inconsistent heartbeat, a missed claim lease, or unfinished work five minutes old or past deadline. `uncertainPrompts` counts sends still unconfirmed after five minutes. Do not resubmit automatically.
- `unownedMachines`, `staleMachines`, `stalledTransitions`, `expiredMachines`, `missingAllocation`: active records without a live owner, running without a heartbeat for a minute, transitions without a recent heartbeat for five minutes, expired reservations or a running machine without a provider ID. Check long setup work before intervening.
- `reservationMismatch`, `reservedAfterStop`, `overlappingUsage`, `invalidUsage`, `overBudget`: compare `machines`, `machine_leases` and `usage` by machine and period. An in-flight extension uses `extending` until the provider confirms. Check provider stop times before correcting a ledger. Historical overlaps remain visible until resolved.
- `billingRetries` and `staleProofs` allow one minute past the retry or 12-hour refresh time. Monitor the billing process separately.

**Provider coverage:** `inventoryChecked:false` means database checks only. Recorded `bx_` machines require an inventory (`missingInventory`). To find a VM with no database row, supply `CARBON_SPLIT_INVENTORY` pointing to a private JSON file from a trusted collector scoped to just this deployment. This is a normalized snapshot, not raw CLI output. Set `deployment` to the exact split name, `capturedAt` to Unix seconds (at most two minutes old), `complete:true` only after all pages, and `items` to an array of `{id, machine, state}`. Use the exact `bx_` ID, the `carbon_cloud` label UUID or `null`, and `running`, `stopped` or `unknown`. Stale, incomplete or wrong-deployment input fails the check.

For Boat, run the collector separately from the monitor. Use a dedicated account scoped to exactly one deployment. Verify its identity before collecting. From `apps/cloud`, with a private directory shared only with the monitor, run in Bash:

```bash
(
set -euo pipefail
umask 077
tmp=$(mktemp "${CARBON_SPLIT_INVENTORY:?}.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
boat list --all --json --no-update |
  env -i PATH="$PATH" CARBON_SPLIT_NAME="${CARBON_SPLIT_NAME:?}" node boatInventory.mjs > "$tmp"
mv -f -- "$tmp" "$CARBON_SPLIT_INVENTORY"
)
```

Arrange read access for the monitor via a protected handoff if the users differ. Run before each check and alert independently on collection failure. The adapter accepts one complete page only. It cannot tell whether the operator used a filter or the wrong account. Never pipe a subset or replay a saved response: the adapter timestamps capture. Don't store raw provider output. The v7 monitor also flags a missing machine label on a known ID. Use [the HTTPS wrapper](MONITOR-ALERTS.md) for count-only notifications and a separate receiver to detect missing checks.

`orphanProvider`, `missingProvider`, `duplicateProvider`, `providerMismatch` and `providerState` need manual inventory reconciliation. A stopped disk alone is not an orphan. Never delete based on a count or an untrusted label. For worker loss follow the fencing procedure below. Check again after takeover: the replacement worker, not the monitor, retries interrupted cleanup and reconciles expired claims. Escalate persistent alerts.

## Dispatch and incident response

The [scoped API](README.md) request bodies stay the same. In this profile writes return HTTP 202 with `{id, requestId, action, state, status, taskId}` while pending. Poll `GET /api/v1/requests/<requestId>` with the **same key**. HTTP 200 on a receipt does not mean success: check `state`. `succeeded` means the guest accepted the request, not that the agent finished. `status` records the dispatch result. An identical POST returns the original receipt; changed work with that UUID conflicts.

- **Worker missing:** suspend submissions. A 10-second heartbeat renews a 45-second fleet lease. Check database access, clock skew and deployment fingerprints. Fence the old process before starting a replacement. Do not force-clear leases. Local guests exit on worker pipe closure; inspect and remove abandoned temporary homes only after confirming their processes are gone. The replacement reconciles interrupted machines before claiming work.
- **Backlog:** monitor status, oldest unfinished `dispatch_jobs.created`, and changes in failed and expired counts. Alert on a missed lease, work waiting five minutes, or machines stuck in `starting`, `stopping` or `deleting`. Limits: 256 ordinary jobs, 32 per workspace; four concurrent claims, one per workspace. At capacity, v7 reserves one owner hold per publishable task after the latest pending non-hold workflow, which could be a resume. The hold blocks writes immediately, even while its receipt is queued. Existing per-key and weighted usage limits still apply. A 429 is not permission to bypass them.
- **Starts:** v7 requires complete shared fleet limits at startup and checks them alongside the [workspace limits](README.md#what-access-covers). The supervised ceiling stays one. Older profiles retain eight machines across the fleet and two per workspace. A queued launch waits without a claim or reservation until capacity returns or its original deadline expires. Stops and replies to running machines can pass a waiting launch. A full queue still admits one owner stop per active task or pending resume target. A successful stop cancels older queued resumes of that task. Provider limits still apply to every request, including activity outside Carbon.
- **Lost response:** compare `dispatch_audit` by job ID with `api_writes` by workspace, member and request. Never log prompts, headers, tokens, webhook bodies or database URLs. Claims last 45 seconds, with at most three attempts and a hard 15-minute or earlier authorization deadline. An accepted journal entry recovers a lost acknowledgement. Treat an unconfirmed send as potentially delivered. Inspect it before creating a new request. Never clear a journal entry to force a retry. Terminal transitions erase the queue payload, not the task or its history.
- **Billing or access change:** the worker checks membership, verified email, scope, project, pinned settings, current plan and proof before sending. A proof expires after 24 hours or at paid expiry, whichever comes first. A signature alone is not enough: the customer, subscription, monthly price and currency must match authoritative state. Invalid signatures do not grant access. A processed event ID cannot be reused, including after a failed lookup. Fix the lookup and supply a **new** signed fixture event. Never edit plan fields to restore service.
- **Orphan:** close admission, fence the old worker and rule out pending sends. Use an independent operator login in the pinned organization. Check complete inventory for a single owner match by saved provider ID or `carbon_cloud=<machine UUID>`. Both must agree and `carbon_allocation` must match the worker HMAC for this deployment and machine. If interrupted before saving an ID, the worker records the unique signed match before deleting by ID. Investigate missing labels, ambiguity or partial inventory. Recheck for late allocations. Never delete by label.
- **Failed stop:** after those checks, stop only the verified ID. Keep its disk. Before cutoff let the authorized worker confirm the stop, then verify `stopped`, a cleared deadline and no future usage. If time ran out or confirmation fails, keep admission closed and escalate. Never extend the window or edit reservations. Deleting first can strand the reservation and trigger `missingProvider`.
- **Disk disposal:** a stop is not permission to delete. With separate authorization use a Carbon deletion path scoped to the approved target, then verify `deleted`, a cleared provider ID and absence from fresh inventory. If access has ended or no such path is available, retain the disk and escalate. `discardStopped` targets the entire workspace, not one machine. Do not delete behind Carbon's back or suppress inventory alerts.

`CARBON_TEST_REAL_LEASE=1 node --test hostedCrash.test.mjs` with a disposable `CARBON_TEST_PG_SOCKET` kills a real child worker while the simulated Boat allocation is in flight. It waits for lease expiry, starts a replacement and checks the failed job, reservation and inventory. No Boat credentials or provider calls.

## Backup, rollback and deletion

Stop admission, drain and stop the worker, then stop billing. Record the revision, schema and secret versions, queue counts and last accepted writes. Confirm `split_runtime.expires=0`. Store backups encrypted, separately from secrets, with restricted access and an explicit expiry. For SQLite use the online backup API (`node:sqlite` `backup` as in the test), not a copy of the main file with a live WAL.

For Postgres use a private service file or socket credentials and database names, never credential-bearing URLs. Take a **full** custom archive as the source owner. Use a private encrypted volume for the archive and any temporary files. Verify backup integrity before restoring.

```sh
umask 077
pg_dump -Fc -f "$BACKUP" "$SOURCE_DB"
```

Create a **new** database from `template0` with a dedicated owner on an isolated destination. For the isolated profile, provision the same three restricted login names. Restoring into a database you created does not restore database-level privileges. As the destination owner, revoke all database privileges from `PUBLIC` and grant only `CONNECT` to the three logins. For example, for `team-drill`:

```sql
REVOKE ALL ON DATABASE restored FROM PUBLIC;
GRANT CONNECT ON DATABASE restored TO carbon_team_drill_api, carbon_team_drill_worker, carbon_team_drill_billing;
```

Also provision the setup and monitor logins if present and grant them `CONNECT` before restoring (five logins for monitored hosted v7). Restore as the owner with `pg_restore --exit-on-error --single-transaction --no-owner -d "$RESTORE_DB" "$BACKUP"`. For Neon to stock Postgres use the procedure below **instead**. Do not use `--no-acl` or grant elevated permissions to get past restore errors.

### Neon 17 to standard PostgreSQL 17

Neon archives can include `pg_attver` column settings and two `cloud_admin` default grants to `neon_superuser`. Stock Postgres rejects them. The v7 drill had the settings but no provider grants. Inspect `pg_restore --schema-only --no-owner -f - "$BACKUP"` privately first. Proceed only if the matching default ACLs are absent or contain just those two provider grants, one each for tables and sequences. Never discard application grants. Use the full archive above, not `-n public`.

Run in Bash with `PRIVATE_DIR` on the encrypted volume. Filter only the archive list and pre-data DDL. Never filter row data. Keep application grants, policies and constraints. Discard the destination on any error.

```bash
(
set -euo pipefail
umask 077
work=$(mktemp -d "${PRIVATE_DIR:?}/restore.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
pg_restore --list "$BACKUP" > "$work/list"
provider='^[0-9]+; [0-9]+ [0-9]+ DEFAULT ACL public DEFAULT PRIVILEGES FOR (SEQUENCES|TABLES) cloud_admin$'
if grep -E "$provider" "$work/list" > "$work/provider"; then
  test "$(grep -c 'FOR SEQUENCES cloud_admin$' "$work/provider")" = 1
  test "$(grep -c 'FOR TABLES cloud_admin$' "$work/provider")" = 1
else
  test "$?" = 1
fi
grep -Ev "$provider" "$work/list" > "$work/keep"
restore=(pg_restore --exit-on-error --no-owner --use-list "$work/keep")
"${restore[@]}" --section=pre-data -f - "$BACKUP" |
  grep -Ev '^ALTER TABLE ONLY public\.[a-zA-Z0-9_"]+ ALTER COLUMN [a-zA-Z0-9_"]+ SET \(pg_attver=[0-9]+\);$' > "$work/pre"
"${restore[@]}" --section=data -f "$work/data" "$BACKUP"
"${restore[@]}" --section=post-data -f "$work/post" "$BACKUP"
psql -X -w -v ON_ERROR_STOP=1 --single-transaction -d "$RESTORE_DB" \
  -f "$work/pre" -f "$work/data" -f "$work/post"
)
```

### Check before restarting

1. Keep both workers off. Compare row counts and contents in every application table and check sequence positions. Use the same time zone (UTC) for timestamp comparisons. Verify every runtime login's grants and row policies. `status` checks the owner configuration, not those logins, and can reconcile expired claims. Inspect the queue and audit records first.
2. Reconcile accepted writes, revocations, billing receipts and deletions since the backup. Keep admission and workers off if anything is uncertain. Never replay an old queue blindly. Roll back code and schema together by restoring the pre-upgrade backup into another fresh database with its matching revision and secrets, not by editing version numbers.
3. Run `status` in isolation. Start only the chosen copy. In a disposable rehearsal, stop the worker after one completed task, queue a second task, then stop the API and billing before the backup. Verify the first receipt and saved conversation survive, the queued task runs once, and another restart produces no new sends or reservations.

To delete a non-Boat rehearsal workspace, shut all roles down cleanly. Confirm the workspace ID and exact name independently. Set `CARBON_ERASE_WORKSPACE` and `CARBON_ERASE_CONFIRM` for `node split.mjs erase` only. Verify the workspace, jobs, proofs, scoped keys and usage are gone. Hashed billing delivery IDs remain to reject replays. Account identities, personal provider connections and backups are separate; destroy the disposable database, residual homes, backups and keys at the end of the drill.

For hosted v7 see [account removal](HOSTED-ACCOUNT-REMOVAL.md) and [offline rotation](SPLIT-ROTATION.md). Identity rotation revokes sessions. Encryption rotation requires a pre-compute database. For unsupported secrets or a suspected compromise, isolate the installation, revoke affected keys at their issuers and rebuild with fresh secrets. Never edit the manifest to bypass a refusal.

**Before production:** provision and audit real infrastructure, transport security and independent monitoring. The basic rehearsal still shares a proof secret; use the isolated profile to test role boundaries. Verify a production mail transport, checkout and live-only product binding, provider inventory reconciliation, secure rekey and recovery drills. Move the remaining compute routes behind the queue and test each workflow. Require separate explicit approval before deployment, billing activation or any paid provider test.

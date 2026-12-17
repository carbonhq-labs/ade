# Carbon Cloud test service

**Hosted v7 is not activated.** See the [security review, offline configuration checks and recovery drill](HOSTED-READINESS.md) before preparing a deployment.

For the [production Cloudflare build](cloudflare/README.md), use the dedicated edge Worker and four private container services. The root `wrangler.jsonc` in this package is **only** the collaboration preview.

For the separate API, durable queue and private worker, see the [deployment and incident runbook](SPLIT-RUNBOOK.md). The [isolated profile](SPLIT-RUNBOOK.md#isolated-postgres-profile) adds separate Postgres logins, verified email enrollment and signed billing refresh. The [desktop drill](SPLIT-RUNBOOK.md#try-desktop-checkout-without-providers) uses a local mailbox, simulated Polar and a private worker running a local test agent. Choose **New private task** under Sandbox to start a task and reply without a personal API key. This does **not** enable paid compute. The existing demo, hosted preview and private Boat service keep their original flows.

The private machine service runs on Node 24 with Postgres or SQLite. Run one machine service per database. The hosted collaboration preview uses a Cloudflare Worker and Postgres. The desktop switches to managed Cloud when built with `VITE_CARBON_CLOUD_URL`. Builds without it keep their current Boat integration. Managed builds offer sign-in or Continue with Free. Free works locally without an account and remembers that choice until you sign in. Standalone builds work without an account.

## Run without provider charges

After workspace setup and `pnpm install` at the repository root, run the tests and start the demo. Both commands build the headless server with Cargo.

```sh
cd apps/cloud
pnpm test
pnpm demo
```

In a second terminal from the repository root, start the desktop frontend.

```sh
cd apps/desktop
VITE_CARBON_CLOUD_URL=http://127.0.0.1:4719 pnpm dev
```

Open [the onboarding demo](http://localhost:1420/demo/workspace-cloud.html). After the welcome animation, click Get started. Sign in, create a test account or choose Continue with Free to work locally. You can sign in later in Settings → My account. After creating an account, choose Continue with Free to stay signed in without checkout, or choose a paid plan, name your workspace and confirm test checkout. Then set up your profile and take the tour, or skip those steps. Free accounts skip Cloud setup. In Settings → My account → Plans and workspaces, choose a plan, name a workspace and confirm checkout in the new tab, or join with an invite code. Paid accounts can connect Anthropic with Use test connection, invite teammates as an owner and add a project. Both paths offer local agents, a default agent, a private project and an optional SSH server. Use the desktop app for these local actions. Setup starts no Cloud machines or tasks. If you skipped setup, select Cloud to open Settings → Accounts and connect a model. Once connected, open Carbon Cloud to create an Atom. Create a second machine to check that the first connection is reused. Invite a second account using a one-use code from Members. Use a separate window for the second account. Give the second member access to both a project and its Atom. Remove either grant to verify loss of access. Manage subscription under Billing simulates immediate cancellation.

The demo uses Better Auth, an in-memory database, signed test events and a separate local `carbon-serve` per machine. Repositories are empty directories. A fixture answers in place of Claude Code. Closing the service discards the demo.

For native development run `VITE_CARBON_CLOUD_URL=http://127.0.0.1:4719 pnpm tauri dev` in apps/desktop. Restart the service with `DESKTOP_ORIGIN=http://localhost:<dev port>` using the port printed by the Tauri shim. Open Profile menu → Carbon Cloud, Settings → Accounts, the machine picker or New Atom.

## Run the hosted collaboration preview

Use a dedicated empty Postgres database for testing. The Worker handles sign-in and collaboration even when the workspace owner's Mac is offline. Better Auth accounts, membership, invitations, settings, project grants, shared pages, canvas documents and simulated checkout state persist in Postgres. Existing local files stay on their original machines.

This preview accepts email signups with a private preview code. It simulates checkout and blocks machine starts, model connections, agent edits and automation runs. Use test data. Email addresses are unverified. Never reuse this database for real compute.

Create an owner-only, git-ignored `.env.test.local` in apps/cloud with just `DATABASE_URL`, `BETTER_AUTH_SECRET` and `PREVIEW_CODE`. Use a direct Postgres connection with certificate verification and two different random secrets. Keep these out of the desktop bundle. Configure Cloudflare credentials separately. Run migrations from Node once before deploying each schema change. Use the existing Wrangler installation in apps/web.

```sh
cd apps/cloud
export BETTER_AUTH_URL=https://carbon-cloud-test.YOUR-SUBDOMAIN.workers.dev
export DESKTOP_ORIGIN=http://localhost:1473
node --env-file=.env.test.local migrate-preview.mjs
../web/node_modules/.bin/wrangler deploy --secrets-file .env.test.local \
  --var BETTER_AUTH_URL:"$BETTER_AUTH_URL" --var DESKTOP_ORIGIN:"$DESKTOP_ORIGIN"
node --env-file=.env.test.local check-preview.mjs
cd ../desktop
CARBON_DEV_PORT=1473 VITE_CARBON_CLOUD_URL="$BETTER_AUTH_URL" pnpm dev
```

Open `/demo/workspace-cloud.html` at the desktop origin. Enter the preview code once when creating a test account. The smoke test creates two synthetic users, checks isolation and sharing, cancels the subscription and deletes its own workspace. It signs both accounts out. The user records remain in the test database.

To run the entire API test suite against a disposable local Postgres cluster, set `CARBON_TEST_PG_SOCKET` to its absolute socket directory and set `PGPORT` before running `pnpm test`. Use matching `pg_dump` and `pg_restore` tools. The test role needs permission to create databases and disposable login roles. Each test drops its own database and roles at the end. Without the socket setting the suite uses SQLite and skips the Postgres role test.

## Check a fully discounted subscription without compute

This is separate from sign-in staging and the Boat service below. From `apps/cloud`, run `node --test polarDiscount.test.mjs` for the offline checks. They use the Polar SDK with simulated HTTP responses.

For a provider check, use a disposable [Polar sandbox](https://sandbox.polar.sh) organization, not the production dashboard. In a clean Node 24 environment, inject only a temporary `CARBON_SPLIT_SANDBOX_TOKEN` with `products:write`, `discounts:write`, `checkouts:write`, `subscriptions:write`, `customers:read` and `orders:read`. Run `node check-polar-discount.mjs` **once**. It does not need a card, a webhook, a running service, a database URL or a Boat login.

The script creates a private $15 monthly Plus product and a single-use [100% forever discount](https://polar.sh/docs/features/discounts) restricted to that product. It applies the discount by ID with code entry disabled and uses a unique [test inbox](https://resend.com/docs/dashboard/emails/send-test-emails). It confirms only a sandbox checkout showing $0 due and no payment or card setup.

Polar reports $0 on the subscription and customer state, but $15 on the catalog price. The normal billing check would not grant Plus for that $0 amount. Only this script, after verifying the price ID, discount, subscription and paid $0 order, supplies the catalog amount to Carbon's in-memory plan lookup. It then revokes the subscription immediately and checks that access ends. This does not test webhook delivery, an actual renewal or a production entitlement. Hosted billing continues to reject discounts.

The script deletes the discount and archives the product. Polar retains sandbox history, including the synthetic customer and order. If interrupted or uncertain, use the printed run ID to find `Carbon Plus test <id>` in the sandbox. Check for a subscription, revoke it if still active, delete the discount and archive the product before another run. Retire the test token. Do not reuse the token in hosted services.

## Run Polar sandbox with real Boat

**Boat and model providers bill real usage.** Keep this service private. Anyone who can reach the API can sign up and use sandbox payment details to start billable machines. Bind the reverse proxy to a trusted test network. Expose only the signed POST /polar route and, if configured below, POST /github/events and specific POST /automation-events/{id} endpoints for webhook delivery. Never pass provider secrets to Vite.

1. Sign the service account into the Boat CLI. Check `boat limits --json`. Use a dedicated Carbon account and host. The service uses the CLI account under HOME and checks available sizes at startup.
2. In [Polar sandbox](https://polar.sh/docs/integrate/sandbox) create three fixed monthly USD products. With a sandbox organization token in the environment, `node check-polar.mjs` finds or creates them, prints their IDs and verifies the prices on one checkout. Add `--checkout` to test Plus payment through http://127.0.0.1:4732 within four minutes. This creates a sandbox subscription. The check uses an isolated database.
3. Subscribe a sandbox webhook to `customer.state_changed` at the service's /polar route. Configure the token for checkout, customer state and customer session access. Copy the sandbox webhook signing secret and product IDs into apps/cloud/.env.
4. Fill in the remaining settings. Generate the Better Auth secret with `openssl rand -hex 32`. To enable social sign-in, register the callback paths `/api/auth/callback/github` and `/api/auth/callback/google` under BETTER_AUTH_URL. Use HTTPS beyond loopback.

```dotenv
BETTER_AUTH_URL=http://127.0.0.1:4719
BETTER_AUTH_SECRET=
DESKTOP_ORIGIN=http://localhost:1420
POLAR_ACCESS_TOKEN=
POLAR_WEBHOOK_SECRET=
POLAR_PLUS_PRODUCT=
POLAR_PRO_PRODUCT=
POLAR_MAX_PRODUCT=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
```

Run `pnpm start` in apps/cloud. Use the same frontend command as the demo. Set `DATABASE_URL` to use a separate Postgres database. Without it this mode persists data in cloud.sqlite. The listener defaults to loopback. Only override `HOST` behind a private network boundary. It cannot load the demo checkout. To smoke-test a disposable real small VM with a simulated Anthropic response, run `node check-boat.mjs --bill-boat`. It stops, resumes and deletes the test machine. Inspect Boat usage after any interrupted test.

### Check private Boat forwarding

The private host needs [Boat SSH access](https://docs.boat.dev/ssh-access#forward-a-port). With CLI 1.0.151, `--local` names the **listening** port even with `--reverse`. This differs from the CLI help. Before changing CLI versions, check the `forward` JSON event and verify a round trip with synthetic data:

- The reverse model and checkout gateway uses `--reverse --local 7412 --remote <gateway-port>`. Expect `sandboxPort: 7412` and `localPort` equal to the worker's gateway port.
- The regular guest connection uses `--local <worker-port> --remote 7317`. Expect `sandboxPort: 7317`. Keep both listeners on loopback.
- Confirm the authenticated gateway probe succeeds. After disconnecting, the guest must stop listening on 7412 before a new gateway takes over. On Linux and macOS Carbon closes the CLI and its SSH process together. A running CLI alone does not prove the tunnel works.

## Give an integration scoped API access

In **Settings → Workspace → General → API keys**, choose **New key**. Select the fewest permissions you need, review the account and project, then copy the key to a secret manager before dismissing it. The service stores only a digest. Each key acts as the person who issued it in one workspace. Keys expire after 1, 7, 30 or 90 days. Revoke old keys to rotate them or free one of the 20 slots per person per workspace. Only your signed-in account can manage your keys. The local demo simulates compute. The hosted preview has no API access. Keep the private worker behind a trusted network and use HTTPS outside loopback.

| Permission | HTTP route | Access |
| --- | --- | --- |
| `tasks:create` | `POST /api/v1/tasks` | Start a private task in the approved project with the selected agent, connection and size. |
| `tasks:events` | `GET /api/v1/tasks/{id}/events` | Stream activity for a task or Atom you can access in that project. Owner-only events stay private. |
| `tasks:reply` | `POST /api/v1/tasks/{id}/replies` | Send a follow-up to a running task or Atom you own in that project with the approved agent and connection. No automatic wake or approval of agent requests. |
| `usage:read` | `GET /api/v1/usage` | Read the **whole workspace's** plan and balance, without individual usage rows. |

Task permissions require exactly one project. Every request checks current membership, plan and grants; the machine owner must still have project access too. Losing membership invalidates your keys. Losing project access invalidates keys tied to that project, including any usage permission on the same key. Restoring those grants does not restore the keys. A disabled plan blocks requests but you can still revoke keys. Revocation stops new requests, not work already sent. Stop the machine in Carbon to end that work.

**Write keys can spend money.** They allow an agent to run code with the project's environment, including variables, on the issuer's behalf. Normal machine-minute weights and workspace limits apply. Model charges are separate. The daily limit (1–100 creations and replies combined per key, UTC) counts admitted requests, including uncertain deliveries. It is not a spending cap. A new key is needed if the approved model or GitHub connection, project setup, uploaded copy, branch or creation rate no longer matches. A reply uses the running machine's existing rate. Keys cannot manage connections, change sharing, publish a PR or mint other keys.

### Example client

With Node 24, set `CARBON_CLOUD_URL` to the private service origin and supply `CARBON_API_KEY` from a secret manager. **This example starts a machine and sends a second prompt.** Try it on the local demo first. To use an existing task instead, copy the full ID from **Activity**.

```js
import { randomUUID } from "node:crypto";

async function api(path, body) {
  const response = await fetch(new URL("/api/v1/" + path, process.env.CARBON_CLOUD_URL), {
    method: body ? "POST" : "GET", redirect: "error",
    headers: { Authorization: `Bearer ${process.env.CARBON_API_KEY}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Cloud ${response.status}: ${(await response.json()).message}`);
  return response.json();
}

console.log(await api("usage"));
const start = { requestId: randomUUID(), prompt: "Check the project's test commands." };
const { taskId } = await api("tasks", start);
console.log(taskId);
const followUp = { requestId: randomUUID(), prompt: "Summarize any missing prerequisites.", delivery: "queue" };
console.log(await api(`tasks/${taskId}/replies`, followUp));
```

Persist each `requestId` and body **before** sending if you need recovery. Use a fresh lowercase UUID for each new write. A prompt is required and limited to 16,000 characters. Do not send credentials. Only replies accept `delivery`: `queue`, `steer` or omit it for the agent default. No other fields or query parameters are accepted. The response is `{taskId, requestId, deduped}`: `201` for creation, `202` for a reply, `200` for a previously accepted write. This acknowledges dispatch, not completion.

After a timeout, retry with the same body and ID, including after key rotation. The workspace and issuing member share the request-ID namespace. A definite allocation failure before any send can release the slot after cleanup. An ambiguous send never runs again automatically. Check Carbon before taking further action on `409` (changed, outstanding or unconfirmed work). `401` means invalid, revoked or expired key, `402` plan or allowance, `403` insufficient access, `429` daily limit or stream capacity.

### Follow activity without opening chat

Send the bearer header to the events route. Use a streaming HTTP client rather than a browser `EventSource`, which cannot supply that header. For example, with `TASK_ID` set to the full ID:

```sh
curl -NsS --fail-with-body -H "Authorization: Bearer $CARBON_API_KEY" \
  -H "Last-Event-ID: ${LAST_ID:-0}" "$CARBON_CLOUD_URL/api/v1/tasks/$TASK_ID/events"
```

The response is `text/event-stream`. Each `activity` frame has a numeric `id` and a JSON `data` line containing `id`, `machine`, `kind`, `label`, `created` (Unix seconds), `actor` (member ID or null) and `alert` (`completed`, `asking`, `failed` or null). Events include machine state, message delivery, agent results and other [task activity](#follow-a-cloud-task-or-atom), **not transcript text, tool output or live tokens**. Reading a stream does not mark inbox items read, wake a machine or extend a reservation.

Reconnect with the last processed ID in `Last-Event-ID` to receive strictly newer events for that machine. Omit it or use `0` to replay from the start. IDs can have gaps. Each page of up to 100 rows and each one-second poll rechecks access. A lost grant ends an open stream; reconnect to get the HTTP error. Expect heartbeat comments every 15 seconds, disconnect after two idle minutes or 15 minutes total, and a five-second limit on blocked writes. At most eight streams per user and 64 per service.

Usage returns `workspace`, `plan`, `periodStart`, `periodEnd` (Unix seconds) and `unit: "weighted_seconds"`. `limit` is the monthly allowance, `used` is elapsed weighted time, `reserved` **includes** used time and outstanding reservations, and `available` is the remaining unreserved allowance. Divide by 60 to get weighted minutes.

## Publish a private task to GitHub

These instructions cover the private machine service. For the separately gated split worker use the [hosted v7 runbook](SPLIT-RUNBOOK.md#hosted-task-delivery) instead. The hosted collaboration preview, local demo and standalone Boat integration do not publish. **The private service's Polar checkout is a sandbox, but GitHub writes are real.** Start with a disposable repository. Use one machine service per database.

1. Install a dedicated GitHub App on just the repositories you want Carbon to publish to. Grant Contents and Pull requests read/write, Checks and Commit statuses read, and the default Metadata read. Do not grant branch protection bypass or workflow write access. Keep the task owner's GitHub connection separate: the service checks that account's identity and repository push rights, but publishes as the App bot with short-lived, single-repository tokens. The machine only has the existing read-only checkout route.
2. Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG` (without `[bot]`) and `GITHUB_APP_PRIVATE_KEY` (PEM, literal or escaped newlines) on the **server only**. Do not put these in project settings, snapshots, desktop builds or Boat. Restart the service. Leave them unset to disable publishing.
3. Optionally set a random `GITHUB_WEBHOOK_SECRET` and configure the same secret on the App. Send JSON to `/github/events` for pull requests, reviews, review comments, issue comments, check runs, check suites and commit statuses. Signed events schedule a refresh; Carbon reads GitHub again before acting. It also checks open PRs about every 90 seconds to recover missed events. No webhook is needed for polling.
4. Connect GitHub and a model under Settings → Accounts. Start a **new private task** on a GitHub project and choose a pushed base branch. Ask the agent to edit and run tests. Check the output in chat, then choose **Pull request → Review changes**. Check the diff, author, destination and title. Publish a draft or ready PR. Later updates use the same `carbon/task-<id>` branch and show only changes since the last published commit. Carbon never force-pushes or pushes directly to the base.
5. Use **Pull request** to refresh checks, reply to inline reviews, pause publication or confirm a merge of the displayed head. Drafts must be marked ready on GitHub. Merge requires a green check list and GitHub clearance. An external head or base-branch change stops publishing. A conflict requires human review.

**Fix feedback automatically** is off by default. Turning it on lets Carbon resume the machine at normal rates for up to two rounds per task. It passes failed checks and eligible human feedback to the agent, then runs your test command in the Boat checkout (120-second timeout). Use a command without secrets. Failed tests, unexpected edits during testing or an interrupted turn stop automatic publication. Hold publishing stops further writes, not an already running command or an already accepted GitHub request. Resume manually does not restore automatic permission. Sharing or losing access pauses publication.

The service handles up to 100 regular UTF-8 files and 200 KiB including before and after contents and the patch. It rejects hidden paths (including workflows), suspected credentials, binaries, links and mode changes as a set. Inspect the diff for sensitive data yourself. The service stores the approved file versions, test command and recent delivery activity encrypted using a key derived from `BETTER_AUTH_SECRET`. Keep it stable. Removing a Cloud task does not delete its GitHub branch or PR.

`pnpm test` uses disposable Git checkouts, simulated agents and mocked GitHub calls. It does not require a GitHub App, a Boat account or model usage.

## What access covers

One Polar customer per workspace pays for unlimited members. The workspace owner manages billing, invitations and removals. A draft workspace only holds billing details until the service verifies an active subscription with Polar. The owner can refresh to recover a missed delivery. The browser return page never activates a plan.

| Monthly plan | Weighted minutes | Concurrent sandboxes | Starts per minute | Saved snapshots | Compute at full use |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plus · $15 | 10,000 | 10 | 3 | 3 | $3 |
| Pro · $50 | 50,000 | 50 | 8 | 10 | $15 |
| Max · $100 | 150,000 | 150 | 15 | 25 | $45 |

At [Boat's published rates](https://docs.boat.dev/pricing), a 4 GB machine costs $0.018/hour. 8 GB and 16 GB consume 2× and 4× minutes. The estimate excludes storage, network, fees and other overhead.

Free stays local. These are workspace ceilings shared by all members, not reserved fleet capacity. Each new machine reservation or resume counts once for 60 seconds, even if stopped early. Renewals do not count as starts. Starting and stopping machines keep their slots until cleanup confirms the stop. The hosted v7 queue waits for capacity without charging minutes. The supervised beta still permits only one small machine across the fleet.

Saved snapshots require a capable provider and worker. The hosted worker keeps them off. Where enabled, an activation reserves a slot while it builds. A replacement for the same project, creator, size and harness reuses that slot. A downgrade preserves existing slots but blocks new ones until usage falls below the new limit. Test builds do not retain a saved snapshot.

## Work, sleep and recovery

**Reserved until** shows the end of the current reservation, not a fixed session limit. Starts and renewals share one workspace allowance across tasks, Atoms, reviews and automations. Each reservation covers at most the next 30 minutes, capped by the remaining allowance and billing period. A renewal extends the same usage entry and sets [Boat’s remaining lifetime](https://docs.boat.dev/long-running-tasks/auto-stop). A confirmed stop returns unused time. A failed stop stays pending for cleanup. Delete a machine to remove its disk.

- A focused, visible conversation sends presence every 45 seconds. Reading history and background polling do not keep machines awake. The service also accepts preview presence, but this does not create or share a preview. An agent turn, queued work, a live permission request, or a supervised job keeps the machine running. Otherwise it sleeps after about two idle minutes. The creator can choose **Machine → Keep awake** for up to four hours at normal rates. Provider and workspace limits still apply.
- **Machine → Jobs** runs one command at a time on a private-service Boat machine, in the project directory if present. Choose 1–360 minutes. The creator can cancel a job and inspect the last 20 results, including up to 16 KiB of output. Commands, output and pending messages are encrypted in the service database. Do not enter secrets. Keep `BETTER_AUTH_SECRET` stable across restarts. A continuous agent turn also has a six-hour limit.
- **Steer** sends a message into the current turn. **Queue** holds it for a later turn. Stop turn does not stop the machine. Only the creator can answer permission requests and questions. A reconnect reads the live queue and requests from Carbon. If a message may have been sent, check the conversation before copying it back into the composer. Carbon never automatically resubmits an uncertain command or message.
- After a tunnel loss or service restart, the worker reconnects to the original session and checks the existing job by process ID. It does not rerun setup or launch another job. If recovery fails, check the stop reason and job history. Resume keeps the disk while Boat retains it, not necessarily the processes. A cold start cannot restore an in-memory permission request. The local demo has no Boat renewals or supervised jobs. The hosted collaboration preview has no compute.

`pnpm test` includes a simulated 75-minute build, interrupted renewals, concurrent budget exhaustion, sleep and wake. The Boat tests run local command wrappers with a fake CLI transport. The chat tests use a real local `carbon-serve` with a fixture agent. None of these tests starts a paid VM or measures live Boat costs.

## Inspect a machine and continue work elsewhere

Open **Machine** on a running private-service project task or Atom. **Overview** shows setup logs, test commands, job output and exit codes. **Inspect** lets the creator browse visible text files in the primary checkout, see changes against HEAD, or attach to one interactive Bash terminal. Switching tabs detaches without closing the shell. The guest helper keeps 64 KiB of scrollback and closes after 15 minutes without a client. Normal sleep still applies. Use Jobs for unattended commands. The terminal runs as the machine user, not in a second sandbox. Don’t type credentials. Neither the simulated demo nor the hosted collaboration preview offers these tools.

**Previews → Browser** takes a fresh Chromium screenshot of a local port and path. **Desktop** captures the existing X11 display. These are owner-only stills, not provider stream URLs. The guest needs a sandbox-capable Chrome or Chromium for the browser, or X11 with ffmpeg, scrot or ImageMagick for the desktop. Large images need ffmpeg.

### Private preview links

Leave `CARBON_PREVIEW_DOMAIN` unset to disable links. To enable them on a private test network:

1. Use a dedicated wildcard HTTPS domain on a **different registrable domain** from Carbon and other trusted apps. For `*.apps.example.test`, set `CARBON_PREVIEW_DOMAIN=apps.example.test`. No scheme or wildcard in the setting.
2. Terminate TLS at the private reverse proxy. Forward only those wildcard hosts to `127.0.0.1:4720` (`CARBON_PREVIEW_PORT` overrides it). Preserve the original Host without a port. Never route preview requests to the API, trust this origin for sign-in, log cookies or request bodies, or cache responses.
3. Start an HTTP app on an IPv4 port from 1024 to 65535, excluding 7317 and 7412. **Create link** starts private. **Share** allows people who also have machine and project access to use the application, including writes. Never share admin, debug or credential-bearing services. **Make private** ends browser grants; **Revoke** retires the link without stopping the server.

The stable URL alone grants nothing. Choose **Open** in Carbon to authorize a browser for up to 30 minutes via a one-use code. A service restart requires opening again. Each request checks the session, membership, project and task grants, preview and running lease. Requests keep the VM awake at normal rates. Resume in Carbon, then reload the same URL. A missing server restarts on wake if the pinned setup has a startup command with that port. Restart ad hoc commands yourself. The relay uses Boat loopback forwarding, not a public Boat host. Limits: eight links per machine, HTTP only, 1 MiB request, 8 MiB response, 15 seconds. No application cookies, authorization headers, service workers, WebSockets or streaming.

### Handoff

Both ends need an updated `carbon-serve`. Open **Machine → Handoff** on your idle private task. Use the same GitHub repository, agent and exact HEAD commit. Review the before/after files and conversation for credentials, then confirm. Carbon copies settled user and assistant messages, not tools, permissions, attachments or processes. The new session starts in manual permission mode. Handoff is unavailable for pi because it cannot enforce that mode. The source stays intact.

- **Cloud to local** creates an isolated worktree in the attached local project. It never resets your current checkout.
- **Local to Cloud** uses the existing task’s clean primary checkout. Save or move any conflicting destination work first. The old conversation remains read-only under **Previous Cloud conversations → Load older messages**. A restore pauses automatic publishing and retires preview links. It does not run worktree setup on the primary checkout. If the connection drops, reopen the task. Carbon checks the reserved session ID on the machine before allowing further writes or sharing. It does not apply the checkpoint twice. If the guest itself died mid-write and cannot confirm the outcome, access stays blocked pending inspection.

This is a manual checkpoint of the primary repository, not continuous sync. Staged and unstaged edits travel as working files, along with nonignored untracked files and deletions. Push commits separately. Up to 100 regular text files, 200 KiB including originals and patch, and 2 MiB of dialogue. Hidden paths, symlinks, executables and suspected secrets block the transfer. Detection is not proof of safety. Use LF checkouts without Git content filters. If Git changes the bytes on checkout, commit and push those changes instead.

## Sharing and setup

- New local tasks start private. Access can publish a read-only transcript with messages, tool inputs and tool outputs. These may contain sensitive text. Files, model reasoning and remote control stay local. The desktop syncs while connected. Stop sharing in Machines removes the Cloud copy.
- Cloud tasks and Atoms have their own access lists. Each Atom has its own machine and chat, including direct child tasks. Only the creator can share a task, Atom or project. Both grants must allow the viewer. Members with access can prompt, stop and resume the Atom. A project clones the selected GitHub repository on first start. Give access only to people who can read the entire checkout.
- The composer shows minimum CPU and RAM. Plus offers 1/4, 2/8 and 4/16 at 1×, 2× and 4×. Pro adds 8/32 at 12×. Max lists 16/64 as unavailable until the fleet supports it. Boat supplies at least the advertised resources. The service checks plan and fleet capacity on creation and resume.
- Project setup applies to new project tasks and Atoms, including scheduled tasks. Atom children share their parent’s disk and environment. Reviews use a separate, disposable checkout without project setup or personal settings.
- Everyone with access to a Cloud task or an Atom can direct its agent, read its chat and spend its creator's model budget. Use dedicated keys with spending limits. Each machine has its own proxy credential. Its reverse tunnel only permits the chosen provider’s inference routes during an active reservation. A separate checkout credential permits only the initial read of the selected repository. The machine never receives the original credentials.
- Carbon remembers local setup per Carbon home. Each new account gets the full onboarding flow after plan selection, even on a computer that already completed setup. If you finished the shorter Cloud flow, Carbon offers the missing steps once. Skip onboarding dismisses them. Log out from the profile menu to end your Cloud session. The Mac app saves the session in Keychain for this service and Carbon home. Browser and other desktop sessions last for the window lifetime. Email/password signup has no verification in this test service. OAuth uses a single-use browser code tied to the initiating desktop. These are test accounts. Keep real projects and sensitive content out of the demo.

### Reproduce a project

Open **Projects → Settings → Setup and snapshots**. The project creator manages the shared version. The primary checkout stays at `~/project` and remains the publication target. Add up to seven other GitHub repositories at `~/repos/owner/name`. Each has its own base branch; blank follows the remote default. Choose always cloned or on demand. Select optional checkouts when starting a task or Atom. Each clone uses the runner’s GitHub access. Give access only to people you trust with the entire checkout and its scripts.

**Save version** checks for concurrent changes. Rollback appends an earlier recipe as a new version. Existing machines keep their pinned recipe. Personal setup and startup remain private additions to the first repository. A project with no shared version inherits its existing branch and personal settings. Use **Use .carbon/setup.json** to read one repository’s scripts from its configured base branch, not the task branch. The private worker checks opted-in files hourly; manual sync also works. Rollback pauses automatic sync until a new save or explicit sync.

Check the project owner, repositories and scripts before starting. Carbon rejects a launch if the setup version changes while you review it. Project automations that create tasks and automatic PR reviews pause when the version changes, including after a repository sync. Review the new version before enabling them again.

See [this repository’s setup](../../.carbon/setup.json). Scripts run in Bash from each checkout. Initialize and refresh take 60–3600 seconds. Startup entries run in order; a successful exit or a listening loopback port signals readiness. A failed step or timeout stops provisioning. Fix the recipe and retry explicitly. **Machine** lists setup phase results and named commands. Named commands run as supervised jobs. Port checks do not expose a preview.

Task variables override personal values, which override shared values. The project creator controls shared values. Machine creators can replace, expire or remove task variables. Settings show names, not values. Changes stop affected machines to reload at next boot. Expiring a variable does not revoke its upstream account: use short-lived credentials and revoke them at their issuer. The worker injects values after initialization, before startup, through a mode-0600 file in `/tmp`. Personal HTTPS MCP definitions live in Carbon’s catalog. Never paste secrets into setup or commands. Code on a machine can read its environment, copy files or print values to the transcript.

### Build and verify snapshots

**Test build** prepares a clean machine and verifies a separate restore without changing the active snapshot. **Build and activate** switches only after both phases succeed and the project, access, recipe and heads still match. Both machines use normal workspace minutes. Boat must support [saved snapshots](https://docs.boat.dev/snapshots/templates); check the service account’s allowance and storage charges first. A failed candidate does not replace the last good image. Unverified legacy images are not promoted. Set `CARBON_BOAT_IMAGE_REVISION` on the worker and bump it when changing the fleet image. The worker also checks x86_64 and binds each image to its creator, workspace, project, setup, agent, branches and size.

Only private, compatible machines restore a cache. No uploaded folders, lazy checkouts, runtime variables, model credentials, MCP catalog or conversation history are baked. Carbon scrubs and checks known sensitive paths before saving and validates the manifest on restore. This cannot prove that user scripts never wrote sensitive files elsewhere. A missing or rejected cache falls back to a clean start before scripts run. The worker rechecks base commits hourly. Before that check, moved checkouts run refresh; if a dependency lock changed without a refresh script, Carbon runs initialize or starts fresh. A failed script is not replayed automatically.

| Workflow checked 2026-12-15 | Carbon implementation and evidence | Remaining difference |
| --- | --- | --- |
| [Projects](https://docs.capy.ai/projects) | `recipes.test.mjs` and desktop fixtures: multiple checkouts, file sync, history and rollback | On-demand selection is at launch; no live checkout picker inside a running task. |
| [Environment](https://docs.capy.ai/environment) | Live Boat small machine: initialization, scoped variable, TCP readiness, supervised command and disk persistence over stop/resume. Local fixtures: separate disk restore, changed source and lockfiles, activation, failure, leases and invalidation. | Saved snapshot restore still needs live verification on an eligible account. Hourly invalidation, explicit rebuild. No separate child VM launcher yet. |
| [Secrets](https://docs.capy.ai/secrets) | Two-user tests cover precedence, expiry and review isolation. | Variable edits interrupt the machine instead of hot-patching live processes. No cloud-provider credential broker. |
| [Machines](https://docs.capy.ai/machines) · 2026-12-15 | Local PTY, real loopback HTTP, X11 capture, two-user revocation, mocked Boat wake and terminal recovery. | Private HTTP links require wildcard TLS. No live Boat or external TLS verification for these tools. |
| [Device moves](https://docs.capy.ai/desktop) · 2026-12-15 | `handoff.test.mjs` moves edits and dialogue between two real local servers, refuses a conflict and preserves a dirty checkout. | Manual, online, primary repo only. No offline checkpoint or transfer of local commits. |
| [Review](https://docs.capy.ai/review) · 2026-12-15 | `reviewWorkflow.test.mjs`: exact Git checkout, divergent base, inline defect in file 34 past the former cutoff, rechecks, triage, stale-head suppression and metering. | GitHub, Boat and model responses are simulated. Rechecks review the full change, not just new commits. Triage stays in Carbon. |
| [Automations](https://docs.capy.ai/automations) · 2026-12-15 | Signed GitHub, Slack and webhook fixtures exercise the private service through HTTP. `automationWorkflow.test.mjs` covers acceptance, deduplication, restarts, caps, retries and Atom delivery. Desktop fixtures cover consent and rotation. | One source per automation plus manual runs. Fixed intervals, no timezone cron, burst grouping, model filters or service accounts. Live provider delivery and paid compute unverified. |
| [Subagents](https://docs.capy.ai/subagents) and [Captains](https://docs.capy.ai/captains) · 2026-12-15 | `crewWorkflow.test.mjs`: a Cloud Atom proposes a plan, an owner approves a reader and a private writer, answers decisions and returns reports. HTTP fixtures cover access loss, sleep and worker restarts. Local tests exercise the guest reader and real headless transcript with simulated replies. | One owner-approved level, one current batch. Readers inspect selected files only. Results are text, not shared files or automatic patches. No live Boat or model verification for delegation. |
| [Drive](https://docs.capy.ai/drive) and [thread files](https://docs.capy.ai/threads) · 2026-12-15 | `artifacts.test.mjs`: private and shared files, task and project grants, history, restore and revocation across service restarts. `artifactCapture.test.mjs` runs the guest reader locally with binary data. | Explicit copies, not mounted folders, agent instructions, file sync or public links. Text and common raster previews only. Simulated Boat calls; no live capture or production storage test. |
| [Threads](https://docs.capy.ai/threads) and [desktop notifications](https://docs.capy.ai/desktop) · 2026-12-15 | `taskActivity.test.mjs` covers two users, nested grants, sleep, handoff and restarts. `carbonActivity.test.mjs` exercises a local headless server with a simulated agent. Desktop tests cover preferences, grouped alerts, read state and navigation. | Main conversations only. Polling can miss short-lived requests or long gaps. No mobile push, email, live Boat or native banner verification. Scoped API access is separate. |
| [API authentication](https://docs.capy.ai/api-reference/authentication), [events](https://docs.capy.ai/api-reference/streaming), [creation](https://docs.capy.ai/api-reference/threads/create-thread), [replies](https://docs.capy.ai/api-reference/messages/send-message) and [usage](https://docs.capy.ai/api-reference/usage/get-usage-balance) · 2026-12-15 | `taskApi.test.mjs` and `apiEvents.test.mjs`: scoped personal keys, private launch, resumable activity, replies, revocation, restart and weighted usage. Desktop fixtures cover consent and one-time copy. | Carbon HTTP contract, not an SDK-compatible clone. No service identities, transcript or token streaming, attachment writes or per-key money caps. Local headless and simulated provider verification only. |
| Deployment · 2026-12-15 | Demo simulates compute. Hosted preview blocks compute. Private service uses Boat. [Split rehearsal](SPLIT-RUNBOOK.md): `splitCloud.test.mjs` and `dispatchQueue.test.mjs` exercise a real local guest, lost claims, mocked Boat cleanup, restore and deletion. | Rehearsal supports scoped API and desktop task creation and replies. One worker, no paid compute. Run the preview migration before deploying the preview. |
| Verified access · 2026-12-15 | `splitRoles.test.mjs`, `splitOnboarding.test.mjs` and `splitBilling.test.mjs`: three Postgres logins, single-use email codes, unpaid workspace creation, signed subscription refresh, recovery and revocation. | Test mailbox and simulated Polar. No production mail delivery, public endpoint or production activation. |
| [Desktop tasks](https://docs.capy.ai/threads) · 2026-12-15 | `desktopTasks.test.mjs` and `WorkerComposer.test.tsx`: session-bound creation, private replies, queue receipts after reconnect, recent messages and revocation. | Local `carbon-serve` and fixture agent. Project and model provisioning remain offline. No production worker, remote controls or full history. |
| Private guest · 2026-12-15 | Separate operator test on one small Boat VM: queued creation, duplicate requests, disconnect, reconnect to the same `carbon-serve` session and reply. Both agent requests crossed the authenticated reverse gateway. One reservation. VM deleted. | Real Boat and both SSH tunnels, simulated model upstream and operator-only test authorization. No live model bill, checkout or deployed worker. `boatTunnel.test.mjs` checks port direction and SSH cleanup without spending money. |
| [Private Boat worker](SPLIT-RUNBOOK.md#private-boat-worker) · 2026-12-16 | `privateBoat.test.mjs` covers the separate Postgres profile, worker login, signed entitlement, private allocation, authenticated gateway, replacement, one reservation and shutdown on revocation. | Real local guest, simulated Boat and upstream. Worker-only v4 has no hosted admission. The earlier operator test did not run this worker. |
| [Hosted onboarding](SPLIT-RUNBOOK.md#hosted-onboarding) · 2026-12-16 | `hostedOnboarding.test.mjs`, `boatBilling.test.mjs` and `HostedSignup.test.tsx`: verified email, checkout, signed plan, private GitHub project, personal Anthropic key, initialize command, variables, first task and revocation. No manual project or credential rows. | Dedicated v5 Postgres and local guest with simulated providers. First private project and Claude Code only. No live mail, subscription, repository, model, Boat or deployment test. |
| [Queued private workflows](SPLIT-RUNBOOK.md#queued-private-workflows) · 2026-12-16 | `queuedWorkflows.test.mjs`, `splitAutomation.test.mjs`, `splitReviews.test.mjs` and `PrivateWorkflow.test.tsx`: project Atoms, automated tasks and exact-head reviews on the private worker. Covers recovery, consent, duplicate events, revocation and private findings. | Opt-in hosted v6, one owner, Claude Code, simulated providers. No GitHub writes, shared Atoms, Crew or live rollout. |
| [PR delivery](https://docs.capy.ai/pull-requests), [background work](https://docs.capy.ai/async-work) and [previews](https://docs.capy.ai/machines#previews) · 2026-12-16 | [Delivery rehearsal](SPLIT-RUNBOOK.md#end-to-end-delivery-rehearsal): `deliveryRehearsal.test.mjs` takes a workspace issue through a local checkout, private HTTP preview, one fixture PR, duplicate CI failure, restart, tested fix, review reply and teammate handoff. | Private machine service only. Issue details copied manually. Hosted v6 separately proves queued execution and recovery, not publishing, preview or sharing. No live provider calls. |
| [Hosted task delivery](SPLIT-RUNBOOK.md#hosted-task-delivery) · 2026-12-16 | `queuedWorkflows.test.mjs`, `splitDelivery.test.mjs`, `splitPreviews.test.mjs`, `HostedTaskControls.test.tsx`: owner-approved PR, bounded fixes, hold, private HTTP link, verified teammate reply and revocation. Two native dev app profiles exercised one fixture PR and handoff. | Opt-in v7, one task and one teammate, not workspace membership, shared Atoms or issue sync. Loopback preview and simulated providers only. Public DNS/TLS, live writes and rollout unverified. |
| [Hosted recovery](HOSTED-READINESS.md#recovery-and-maintenance-evidence) · 2026-12-16 | Encrypted Neon 17 restore, killed worker and lease takeover, signed allocation checks, TLS alert delivery, offline rotation and private account removal. | Synthetic data, simulated Boat allocation, local receiver and signed test cleanup evidence. Real escalation, provider deletion and live billing remain unverified. |
| [Polar sandbox](https://polar.sh/docs/integrate/sandbox) · 2026-12-15 | `SandboxSignup.test.tsx`, `splitCheckout.test.mjs` and `splitDesktop.test.mjs`: desktop signup, owner-only checkout and portal, allowance after verification, cancellation blocking new and queued writes, local Free. | Browser test of the desktop UI against disposable Postgres. No real Polar sandbox transaction or native system browser test. |

After explicit billing approval only, run `node check-setup-boat.mjs --bill-boat` from `apps/cloud` with the CLI signed in. This creates two disposable small machines sequentially with 600-second TTLs and one temporary saved snapshot. It checks a generated disk marker and a loopback service without a model key or customer repository. Check the printed labels, snapshot name and provider usage after any interruption.

## Shared work

- Workspace Spaces and Design folders contain shared pages and canvases. Use Share a copy on an existing local page or canvas to publish a snapshot. Local attachments stay local. Shared pages reject stale writes. Shared canvases merge independent changes by layer ID and field. Incompatible edits report a conflict. The editor checks for changes every 1.5 seconds.
- Shared canvases support documents up to 8 MB and exclude executable React layers. On the machine service, multiple authorized Atoms can propose edits to the same canvas. An agent request must fit the 16,000-character prompt including the document. Replies have 90 seconds to arrive.
- Under Projects, the owner selects GitHub repositories and Linear teams. Only source identifiers and names are shared. All issues reads and edits each external tracker with the current member's own account. Workspace issues and assignments live in Carbon.

### Follow a Cloud task or Atom

Open **Activity** on a running or stopped machine to see what happened. Creators follow automatically. **Follow** adds future notifications to your personal workspace **Inbox**. **Mute** stops new notifications without deleting old ones. Use the bell in the Cloud sidebar or open **Inbox** from Cloud machines. Opening the inbox marks nothing read. Choose a row to mark just that update read and open its machine, or mark the displayed unread rows together. Neither action resumes a machine.

Agent results, Crew outcomes and unexpected stops can notify followers. Only the creator sees agent requests, Crew decisions, supervised jobs and pull request events in the feed. Activity records labels, identities and times, not prompts, answers or outputs. A task’s name comes from its prompt, so the inbox uses its short ID and project instead. Both the reader and machine creator need project access. Losing access removes follows and receipts. Restoring access does not replay notifications. Deleting the machine deletes its activity.

The worker checks running machines every 15 seconds and makes a final bounded read on a normal stop. It does not start machines or extend reservations. Existing conversations start at the first observation without replaying old turns. Recovery reads up to four history pages per check; an outage beyond that window can leave gaps. Pending questions and permissions are live only, so requests resolved between polls may never appear. The timeline records observations, not a transcript or a list of still-open requests.

The inbox and read state persist in Cloud. In-app cards and desktop banners are best effort while Carbon is open. They use **Notifications → Remote tasks** and the selected workspace, skip old updates on sign-in, and group new arrivals from the latest 12 unread entries on refresh. The app refreshes every 30 seconds and on focus. This inbox is separate from the admin activity log, local tasks and read-only transcripts. The hosted preview has no task activity.

### Keep files in Artifacts

Open **Artifacts** from Carbon Cloud or **Settings → Workspace → Cloud machines**. Upload a file to the workspace or choose a project. Open **Artifacts** inside a task or Atom to see files attached to that machine. Only its creator can add files there, including while stopped. In **Crew**, expand a completed report and choose **Save private artifact** to keep it before starting another batch. This saves a text copy on the parent without sending it to chat.

On a running project machine with the private worker, **Upload → Read file** reads a relative path under `~/project`. Review the bytes before saving. Carbon refuses hidden paths, links, sensitive names, known machine credentials and recognizable secrets. Checks cannot detect every secret, especially in archives, encoded data or a compromised guest. Never upload credentials. Capture uses the existing machine reservation. Browsing, downloading, restoring and uploading from a device do not start a machine or use a model.

Files start private, regardless of workspace defaults. **Share** grants read and download access to every version, including future versions, within the file’s scope. A task or Atom grant never bypasses its project. Only the author can change access, add a version, restore one or delete an accessible file. **Make private** blocks new reads immediately, not copies people already downloaded. There are no public URLs. Removing a member or revoking the author’s project access resets sharing. Deleting a machine keeps its artifacts private to their authors in the project, or workspace if it had no project. Deleting an artifact removes all versions.

The library stores encrypted names and file bytes in the Cloud database. [Boat](https://docs.boat.dev/llms.txt) provides the running checkout and stopped disk, not the library: stopped disks have a retention window and a machine snapshot would include unrelated private data. A saved file survives a worker restart independently of the VM. Restoring an older version appends a new one. Limits here are 8 MiB per file, 20 versions per artifact, 200 artifacts and 64 MiB including history per workspace. These are service limits, not pricing changes. Unrecognized or executable download names get a safe `.bin` suffix; the native save sheet won’t replace existing files.

Only the workspace owner sees total storage use. Files whose authors lost access still count. The owner can use **Free space** to permanently delete that set after reviewing its count and total size, without seeing names or content. Restoring an author’s access before cleanup preserves their private copies and invalidates the previous cleanup confirmation.

The demo and hosted preview support uploads and sharing with test data only. They cannot read a live machine. Run the database migration before updating the stateless preview. Production storage, backups and activation remain separate.

### Delegate from a Cloud task or Atom

On the private worker, open **Crew** in the main conversation of a project task or Atom. Use an Atom for coordination that continues across batches. The machine owner can ask the parent agent for a plan or add tasks manually. The goal and the agent’s proposed plan appear in the parent chat. Review titles, instructions, paths and dependencies before **Approve and start**. A plan alone does not provision writers. Starting a new batch replaces the previous batch and its reports, not its writer machines.

- Choose up to eight tasks. Each can wait for earlier tasks. Completed prerequisites pass potentially shortened reports, not edits. A failed, interrupted or cancelled task blocks its dependents. Other tasks can continue.
- A **reader** makes a tool-free model request on the parent machine. Enter an API model ID for the parent’s provider. Each call reads the selected live files again: one to six visible text files, at most 48 KiB in total. Inspection rejects links, sensitive names and recognizable credentials. Do not select secrets. Readers add no machine reservation.
- A **writer** starts a separate private task with the parent’s harness and provider. Review the project setup and the selected rate per writer. Each starts from the project checkout or uploaded copy, not the parent’s uncommitted edits. Each uses workspace minutes while running. Model charges are separate for both modes. Open a writer to review its work or handle a normal tool permission. Publishing and merging are separate decisions.

Only the owner directs the crew. People with both project and parent access see task titles, modes, dependencies and status. The crew panel keeps instructions, questions, answers, writer links and results private to the owner. Review completed reports before **Send reports to parent**: anyone with access to that conversation now or later can read them. This sends one summary request, not the writer’s files.

Answer a **Decision** in Crew to continue the same task (up to five answers), or cancel a waiting, queued or decision task. A sleeping parent does not prevent an approved fresh writer from starting. Resume the original machine for queued reads, replies or pending results. Carbon checks recorded turns after a worker restart instead of automatically resending uncertain prompts. Interrupted reads and incomplete starts require inspection before a new batch. Lost membership or project access cancels outstanding approvals; changed connections, rates, setup or folder copies can require a fresh approval.

### Workspace automations

Open **Automations → Workspace automations → New automation**. Choose a schedule (15 minutes to seven days), manual runs only, or an event source. **Share a copy** leaves the local schedule untouched. Choose a new private task or a Cloud Atom owned by the runner. Existing Atoms keep their conversation and resume if asleep. Anyone who can read the destination can read the event in its chat. The workspace list shows the instructions, filters and last 20 run statuses, not event bodies or signing keys.

Only the runner can accept, resume or run manually. If you nominate someone else, they must review the instructions, setup, account and rate first. The private service pauses older schedules without a recorded account and rate on upgrade. Resume each one to confirm those settings. The event sender is never the runner. Runs use existing weighted workspace minutes and the runner’s separately billed model. Use a dedicated account with spending limits. Treat every sender who can satisfy a filter as someone who can direct the agent and spend that budget. Do not connect untrusted channels or public issue traffic to a privileged environment.

The demo simulates scheduled and manual work. The hosted collaboration preview cannot run automations. On the private worker, forward only each configured HTTPS **POST** path to Carbon, preserve raw bodies and signature headers, limit request rates, and disable request logging. `BETTER_AUTH_URL` determines the endpoint shown to the runner. Leave the rest of the API private. Migrate the preview database before deploying a schema change.

- **GitHub:** add a repository webhook with the endpoint and one-time signing secret, choose JSON and subscribe to the selected event. This is separate from the publishing App’s `/github/events`. Carbon validates `X-Hub-Signature-256`. Match `push`, `pull_request`, `issues`, `issue_comment`, `pull_request_review`, `check_run` or `workflow_run`. Author means sender; a PR branch means its base. Carbon deduplicates the signed body rather than trusting the unsigned delivery header.
- **Slack:** use a dedicated Slack app for the endpoint. The runner supplies the app signing secret on acceptance. Set Event Subscriptions → Request URL, subscribe to message events and invite the app to the channel. Carbon checks the Slack v0 signature and timestamp, answers verification challenges and matches human messages or mentions by team, channel and optional user. Each Slack event ID is accepted once.
- **Webhook:** POST JSON `{"text":"Build failed"}`. Set `X-Carbon-Timestamp` to Unix seconds and `X-Carbon-Delivery` to a unique stable ID. Send `X-Carbon-Signature: sha256=<hex>` where the digest is HMAC-SHA256 with the one-time secret over the timestamp, a period, delivery ID, a period and the exact request bytes. Reuse the delivery ID on retry. Slack and webhook timestamps have a five-minute tolerance.

Requests are limited to 256 KiB. Text filters match literal substrings without case sensitivity. Carbon sends up to 2,600 characters as untrusted event context alongside the stored instructions. HTTP 202 reports `accepted`, `duplicate`, `no-match` or `skipped`. Acknowledgement means receipt, not task completion. Signing secrets and queued context are encrypted. Copy generated secrets when shown. **Pause** cancels waiting work, not an already dispatched turn. Resume issues a new GitHub or webhook secret; update the sender. For Slack, enter the current app secret again.

The UTC daily limit covers starts from every source. Choose **Skip** or queue up to 32 overlaps in order. An Atom handles one automation at a time. Waiting entries expire after 24 hours. Unavailable capacity or a busy Atom can retry up to three times before dispatch, after 15, 30 and 60 seconds. Carbon never automatically resends a possibly delivered prompt. On interruption, inspect the destination and run history before starting again. When a project setup, grant, rate or account changes, review the settings before re-enabling.

## Workspace settings

Open the profile menu to switch workspaces or open Workspace settings. General shows the workspace ID and sharing defaults for new projects and Atoms. Owners can rename a workspace, set defaults, issue and revoke invitations, remove members and manage billing. Each person can override the default before sharing. Projects and Cloud machines show only resources the current member can access. Usage shows shared weighted minutes for the current period.

To leave, stop your machines and confirm the workspace name. Owners must cancel billing and wait for checkout and active machines to settle before confirming deletion. Deletion removes stopped machines for all members.

## Connect once per provider

Members with an active workspace plan can open Settings → Accounts → Manage connections in a managed build. Connect the provider once on the Mac that will use it. The service verifies the key and encrypts it in SQLite with AES-256-GCM. Keep BETTER_AUTH_SECRET stable and separate from the database backup. Losing it requires reconnecting each provider.

| Connection | Carbon agents |
| --- | --- |
| Anthropic API key | Claude Code and pi |
| OpenAI API key | Codex and pi |
| xAI API key | Grok Build |
| Mistral API key | Vibe |
| Vercel AI Gateway key | fx |
| GitHub App or fine-grained token | Repository clone |

Use a GitHub token with read-only Contents access to selected repositories. For native device sign-in, set the public `VITE_CARBON_GITHUB_APP_CLIENT_ID` in the desktop build. Enable [device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) for a GitHub App with the same permissions. This is separate from signing in to Carbon. Reconnect if the GitHub token expires.

The desktop saves keys entered there in Mac Keychain. Sign-out disables them. Browser-only connections stay in Cloud. A refresh retires outdated local copies. Restart running local agents after a change. Cloud machines use the new key on the next request. Disconnecting stops the owner’s machines using that provider. Separately added servers keep independent logins.

This test service supports the six built-in agents through the providers above. Local CLI subscriptions, other pi providers and custom ACP agents remain local. The service does not upload device sessions or refresh tokens.

## Settings and reviews

- The workspace owner can promote admins. Admins can invite teammates, revoke codes, remove ordinary members and view recent activity. Invite codes are single use. Optional email restrictions match the account email, which is unverified in the test service. Share codes privately.
- The owner sets a prefix, states and labels for workspace issues. Existing issues must move off a state or label before it can be removed. GitHub and Linear use their own workflows.
- A project can start empty. The creator can upload a folder copy after confirming the file list. Up to 2,000 files and 12 MiB are encrypted with the project configuration. Review the list for secrets. Members with project access can read the files on new Cloud tasks. Removing the copy leaves existing checkouts intact. Uploaded copies bypass snapshots.

### PR reviews

In **Settings → PR reviews**, the project creator chooses Off (default), Once per PR, On every push or Manual only. Enabling reviews requires repository write access and consent to comment as that GitHub account. Check the machine rate, workspace and model before saving. Each run uses the normal weighted workspace minutes on one disposable machine, with separate model billing. Manual reviews and full rechecks count toward the same 1–50 starts per UTC day. Retrying a request with its original ID does not start another machine.

- The private worker polls up to 1,000 recently updated open PRs every two minutes, starting at most one new automatic review per project per scan. It skips drafts, bots and exclusions by author, label, title or base branch. Rapid pushes between scans can collapse to the newest head. Use **Review PR** or **Recheck** for an explicit run.
- The worker lists up to 3,000 changed files. If every file is excluded and the list is complete, it skips the machine. Otherwise it fetches the PR ref and base branch through a temporary read-only proxy. It verifies both tips, checks out the head detached and diffs from `git merge-base` with 12 context lines. It samples root and relevant nested `AGENTS.md` from the base branch, not the PR, alongside the saved instructions. It removes the checkout before starting the agent. The model gateway strips tool definitions. No project scripts, hooks, submodules, extra repos, snapshots, MCP configuration or task variables.
- Carbon budgets 230 KiB of patches and up to 16 passes of 15,000 characters. History shows completed passes, files reviewed and skipped paths with reasons. Binary, sensitive, excluded, mismatched and oversized changes can leave coverage incomplete. A run with no reviewable files skips publication. In-flight passes and finding content are encrypted. The worker clears pass data when a run ends.
- Carbon rechecks access, settings, base and head before submitting a GitHub `COMMENT` pinned to the reviewed commit. It never approves or requests changes. GitHub does not offer an atomic head check with this write. If publication is unconfirmed, check GitHub. Carbon withholds those inline comments on subsequent runs rather than risk posting duplicates.
- Up to 40 new findings are posted on added or deleted lines. Confirmed medium and high findings qualify by default. Choose a different threshold or include findings needing investigation. Carbon deduplicates by PR, path and normalized message across line moves. **Irrelevant** suppresses repeats; a **Resolved** finding can reopen on a new head. Changing status does not edit GitHub comments.

After upgrading, save older settings again to confirm the GitHub and model connections and the displayed machine rate. Reviews pause if the connections, setup version, machine size or rate no longer match. The local demo simulates PR 1 with test GitHub and Anthropic connections. The hosted preview has no compute worker. Run the preview migration before deploying the schema change.
- Slack and Paper use the local Carbon MCP configuration. Slack needs a Slack MCP user token in an environment variable available to Carbon. Paper uses browser sign-in. These grants stay on the local device.

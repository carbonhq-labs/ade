# Hosted Cloud readiness · 2026-12-16

**Decision: keep production off.** These hosted v7 drills are not a penetration test, provider certification or permission to deploy. The public collaboration preview stays compute-disabled. Do not use its database, identities or credentials.

For a private two-person test before activating providers, use [sign-in staging](SIGNIN-STAGING.md) instead. It uses the hosted schema but a different database mode, approvals and ingress. It cannot accept a hosted worker or billing service.

## Security review

| Boundary | What the local drill verifies | What still needs an operator |
| --- | --- | --- |
| Sign-in → work | `queuedWorkflows.test.mjs`: a suppressed session deletion cannot return success. Hosted sign-out removes the desktop login and all unredeemed billing links for that member, including other devices. Setup tickets expire with their session. Queued tasks are bounded by the original key/login, subscription and signed proof. | Check mail delivery and ingress throttling. A previously redeemed Polar session or accepted action is not recalled by sign-out. Pause standing automations separately. |
| Billing → fleet | `boatBilling.test.mjs`, `privateBoat.test.mjs`: replay protection, customer and product verification, signed proof expiry and reservation checks. `fixture-hosted-restore.mjs`: alert on a deadline beyond proof freshness. | Verify the live organization, monthly USD prices and webhook delivery. Compare provider times to the ledger. Customer model billing remains separate. |
| Checkout → GitHub | `publicationGithub.test.mjs`, `splitDelivery.test.mjs`: distinct App permissions, verified identity and repository, exact parent and patch on recovery, PR-only confirmation after an accepted push, and a final check of runs and statuses. Neutral or skipped is not success. | Install only on approved repositories. Require server-side branch protection and required checks with no App bypass. The merge request pins a SHA, not CI state; a check can still change after the final read. |
| Teammate → private task | `queuedWorkflows.test.mjs`, `HostedTaskControls.test.tsx`: exact verified recipient, one private project task, no workspace membership or publication rights. Revocation blocks queued work. A lapsed owner can still revoke before renewing. | Share only with someone trusted with the entire task and its environment. An accepted prompt may have changed files or disclosed data. Rotate exposed values. |
| Browser → private port | `splitPreviews.test.mjs`, `hostedOps.test.mjs`: separate HTTPS site, one-use ticket, session and grant revision, buffered-response checks, no forwarding preview authorization to the app. | Verify public DNS, certificate renewal, production proxy settings and real Boat forwarding. A running app can disclose its own data. Do not share a debug or admin service. |
| Role → database | `splitRoles.test.mjs`, `queuedWorkflows.test.mjs`: restricted grants, no billing bearer tokens, worker cannot grant membership, monitor cannot read task contents. | Verify encrypted retention, independent restore credentials and recovery objectives on the intended deployment. A database restore does not restore Boat disks or undo provider writes. |

## Recovery and maintenance evidence

- **Backup:** Round-tripped a synthetic v7 database through a disposable Neon 17 database. The AES-256-GCM archive rejected tampering. After [restore to stock PostgreSQL 17](SPLIT-RUNBOOK.md#neon-17-to-standard-postgresql-17), all 81 tables matched the local source by count and digest. Sequences, five restricted roles, policies and queued work passed without replay. Removed the temporary Neon database and roles. This was a manual drill, not scheduled backup coverage.
- **Worker loss:** `hostedCrash.test.mjs` killed the worker before it could save the Boat ID. Takeover failed until the real lease expired. The replacement verified one signed allocation, deleted by exact ID, confirmed absence and closed the reservation without replay. Boat was simulated. Read-only CLI checks saw an empty fleet; a live orphan was not created.
- **Monitoring:** `monitorAlerts.test.mjs` sent incident, recovery and failed-check counts to a loopback TLS receiver. It detected both a missing first report and a stopped sender after 60 seconds each, without duplicate incident or recovery notices. An on-call operator must still [verify delivery and escalation on a separate test route](MONITOR-ALERTS.md#verify-an-independent-test-route).
- **Secrets:** [Offline rotation](SPLIT-ROTATION.md) revoked sessions, rejected old secrets and preserved consent and retries. Corrupt ciphertext rolled back the transaction. Encryption rotation is pre-compute only; it does not revoke upstream credentials.
- **Removal and billing:** [Account removal](HOSTED-ACCOUNT-REMOVAL.md) deleted a private test account while preserving a second account and replay guards. It refused unresolved billing or missing cleanup evidence. Provider cleanup was attested with test keys, not performed externally. Billing fixtures cover cancellation, failed verification, retries and mismatched subscriptions, not live charges.

## Prepare without activation

1. Keep the code and Node 24 installation read-only. Use a clean environment for each role. Copy [the public settings example](ops/hosted.env.example) into private operator storage as `hosted.env`. Replace every sample value, including both domains. Use an independent deployment, organization, database, signing key and provider account. The API URL is an HTTPS origin, not a path. The preview suffix is on a separate site, with no wildcard in the setting.
2. Inject secrets from a protected store **per role**, never into the shared file, source tree, arguments or shell history. Use one `CARBON_SPLIT_DATABASE_URL` per login. For remote Postgres use a direct hostname, the intended database name and TLS with a trusted CA. Restricted logins must have the exact names in the [runbook](SPLIT-RUNBOOK.md#isolated-postgres-profile). The offline owner owns the database and is never a runtime login.

| Role | Additional settings (prefix each with `CARBON_`) |
| --- | --- |
| `migrate` | `DISPATCH_SECRET`, `IDENTITY_SECRET`, `WORKER_SECRET`, `ENCRYPTION_SECRET` |
| `status`, `grant-monitor` | `DISPATCH_SECRET` |
| `boat-api` | `DISPATCH_SECRET`, `IDENTITY_SECRET`, `BOAT_SENDMAIL`, `BOAT_LISTEN_PORT=4719` |
| `boat-billing` | `BOAT_PROOF_PRIVATE_KEY`, `BOAT_POLAR_TOKEN`, `BOAT_POLAR_WEBHOOK`, `BOAT_LISTEN_PORT=4720` |
| `boat-setup` | `ENCRYPTION_SECRET`, `BOAT_LISTEN_PORT=4721` |
| `boat-check` | `DISPATCH_SECRET`, `WORKER_SECRET`, `ENCRYPTION_SECRET` |
| `boat-worker` | Same as `boat-check`, plus `BOAT_PREVIEW_PORT=4722`. Optional dedicated App: `BOAT_APP_ID`, `BOAT_APP_SLUG`, `BOAT_APP_PRIVATE_KEY` together. |
| `monitor` | `SPLIT_INVENTORY` pointing to the independent collector's normalized snapshot. No signing, decryption or provider credentials. |

3. From `apps/cloud`, in each isolated environment run **only** `node split.mjs preflight <role>`, for example `node split.mjs preflight boat-worker`. No approval variables are allowed. The command does not open a database, start a listener, send mail or call a provider. Compare `pins` across all reports, check the four ports against ingress and check `publisherConfigured` on the worker. Reject missing or mismatched reports. The digest covers public pins only. It cannot confirm secret equality across processes, database grants, ownership of a domain, mail transport availability or provider permissions.
4. Stage [the NGINX snippet](ops/hosted.nginx.conf) for a dedicated `http` block. Replace `cloud.example.test` and the **escaped** preview suffix. Use two independently managed certificate chains, including a wildcard for the preview site. The snippet assumes private IPv4 loopback upstreams. Use authenticated private forwarding if roles run on different hosts; do not bind them publicly. No access logs, path-bearing error logs, caching or upstream retries. Collect aggregate request counts, latency and failures without paths, headers, bodies, cookies or redirect targets. Terminate TLS here, or revalidate these assumptions for each extra hop.
5. The Linux [runtime template](ops/carbon-hosted@.service) is for `boat-api`, `boat-billing`, `boat-setup` and `boat-worker` only. Provision distinct unprivileged `carbon-<role>` users, a root-owned checkout at `/opt/carbon`, Node and the Boat CLI on the declared PATH, and a non-privileged local mail submission helper. Keep the Boat CLI login only in the worker's private state directory. Root-only `/etc/carbon/roles/<role>.env` files supply per-role settings. Store multiline PEM using escaped newlines. **Leave `/etc/carbon/approved/` empty.** The template requires a separate approval file per instance and does not restart a failed worker. Never put offline owner credentials in a service file.
6. Stage [the monitor](ops/carbon-monitor.service) and [timer](ops/carbon-monitor.timer) on a separate runner. Configure [the independent collector](SPLIT-RUNBOOK.md#read-only-fleet-check-isolated-postgres-v4) and [alert receiver](MONITOR-ALERTS.md) separately. After an approved migration or upgrade, grant the monitor columns with `grant-monitor` before checking the new code. For an existing v7 monitor, re-run the grant offline. Check pins, inventory and database alerts every 30 seconds. Page on failure, missing output, alerts or two missed intervals.

## Reproduce the local evidence

Use a disposable Unix-socket cluster with matching `pg_dump` and `pg_restore`, NGINX with TLS support, OpenSSL, and the [rehearsal prerequisites](SPLIT-RUNBOOK.md#end-to-end-delivery-rehearsal). No real keys. From `apps/cloud`:

```sh
unset BOAT_API_KEY
export CARBON_TEST_PG_SOCKET=/absolute/path/to/disposable/socket
export CARBON_TEST_NGINX=/absolute/path/to/nginx
pnpm run build:serve
node --test hostedOps.test.mjs queuedWorkflows.test.mjs splitDelivery.test.mjs splitPreviews.test.mjs publicationGithub.test.mjs
CARBON_TEST_REAL_LEASE=1 node --test boatInventory.test.mjs hostedCrash.test.mjs monitorAlerts.test.mjs splitMonitor.test.mjs
node --test splitRotation.test.mjs accountRemoval.test.mjs boatBilling.test.mjs polarDiscount.test.mjs
systemd-analyze verify ops/carbon-hosted@.service ops/carbon-monitor.service ops/carbon-monitor.timer
```

Require zero skips. The TLS test substitutes ephemeral loopback ports and a temporary certificate, then sends synthetic traffic to four local upstreams. The restore test stops all roles, archives synthetic data, restores into a fresh database and verifies grants and data **before** simulating an incident on the copy. Never run these drills against an existing deployment.

**Next gate:** verify the independent pager with the on-call operator. Before any beta, agree on retention and recovery targets, verify the target deployment's backup, rotation and external deletion procedures, and reconcile inventory and billing with the providers. A live rehearsal requires separate approval of provider scope, cost ceiling, cleanup and repository permissions. See [activation and incident response](SPLIT-RUNBOOK.md#hosted-task-delivery).

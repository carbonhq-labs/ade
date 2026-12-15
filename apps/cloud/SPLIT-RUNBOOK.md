# Split Cloud rehearsal

This is a **local rehearsal**, not a way to enable production. Use synthetic data only. Do not point a desktop build, public proxy, real checkout or customer repository at these processes. The API binds to IPv4 loopback. The worker has no HTTP listener. The CLI refuses live credentials and cannot select Boat.

## Run the journey

From `apps/cloud`, with Node 24, the workspace dependencies and Rust installed:

```sh
unset BOAT_API_KEY POLAR_ACCESS_TOKEN POLAR_WEBHOOK_SECRET PREVIEW_CODE DATABASE_URL
pnpm run build:serve
node --test splitCloud.test.mjs splitBilling.test.mjs dispatchQueue.test.mjs
```

For Postgres, repeat with `CARBON_TEST_PG_SOCKET` set to the absolute socket directory of a **disposable local cluster**. The suite needs permission to create and drop databases and matching `pg_dump` and `pg_restore` clients. Without the variable it uses temporary SQLite files.

`splitCloud.test.mjs` provisions a synthetic verified account, private project, model connection, signed Polar fixture and scoped key. It starts the API **without a worker**, submits a task, checks that no time is reserved, starts the worker and waits for a receipt. The worker launches local `carbon-serve` with a fixture agent. Retrying the same request and adding a reply leave one reservation. The test closes both processes and removes the database.

The CLI itself has no registration, verification bypass, checkout or live webhook adapter. A fresh database accepts no paid work. The fixture injects the test customer lookup and signing secret only into its setup API. An ordinary CLI API rejects `/polar`.

## Start and stop the roles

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

4. Verify version 1. A mismatched deployment, URL, product order, relevant secret or schema fails startup. An interrupted initial migration stays at version 0; rerun the same migrator with the same secrets. Never edit the mode or manifest to get past a refusal.
5. Start one worker, then the API. `GET /health` returns 200 for a current worker lease and 503 otherwise. For planned shutdown stop the API first, let queued and claimed counts reach zero, then send the worker SIGTERM. It drains in-flight work and stops local guests. Verify zero active machines and no owner. Shutdown is not a disk snapshot.

## Dispatch and incident response

The [scoped API](README.md) request bodies stay the same. In this profile writes return HTTP 202 with `{id, requestId, action, state, status, taskId}` while pending. Poll `GET /api/v1/requests/<requestId>` with the **same key**. HTTP 200 on a receipt does not mean success: check `state`. `succeeded` means the guest accepted the request, not that the agent finished. `status` records the dispatch result. An identical POST returns the original receipt; changed work with that UUID conflicts.

- **Worker missing:** suspend submissions. A 10-second heartbeat renews a 45-second fleet lease. Check database access, clock skew and deployment fingerprints. Fence the old process before starting a replacement. Do not force-clear leases. Local guests exit on worker pipe closure; inspect and remove abandoned temporary homes only after confirming their processes are gone. The replacement reconciles interrupted machines before claiming work.
- **Backlog:** monitor status, oldest unfinished `dispatch_jobs.created`, and changes in failed and expired counts. Alert on a missed lease, work waiting five minutes, or machines stuck in `starting`, `stopping` or `deleting`. Limits: 256 outstanding jobs, 32 per workspace; four concurrent claims, one per workspace; eight active machines, two per workspace. Existing per-key and weighted usage limits still apply. A 429 is not permission to bypass them.
- **Lost response:** compare `dispatch_audit` by job ID with `api_writes` by workspace, member and request. Never log prompts, headers, tokens, webhook bodies or database URLs. Claims last 45 seconds, with at most three attempts and a hard 15-minute or earlier authorization deadline. An accepted journal entry recovers a lost acknowledgement. Treat an unconfirmed send as potentially delivered. Inspect it before creating a new request. Never clear a journal entry to force a retry. Terminal transitions erase the queue payload, not the task or its history.
- **Billing or access change:** the worker checks membership, verified email, scope, project, pinned settings, current plan and proof before sending. A proof expires after 24 hours or at paid expiry, whichever comes first. A signature alone is not enough: the customer, subscription, monthly price and currency must match authoritative state. Invalid signatures do not grant access. A processed event ID cannot be reused, including after a failed lookup. Fix the lookup and supply a **new** signed fixture event. Never edit plan fields to restore service.
- **Orphan:** keep admission stopped. Match the recorded provider ID or exact `carbon_cloud=<machine UUID>` label to the isolated inventory. Check for a pending send and verify the stop or deletion before releasing capacity. The test injects a lost allocation response into the Boat adapter and confirms targeted deletion by label. It does not contact Boat or discover unrecorded production resources. Escalate any real resource to its owner; do not run a broad cleanup.

## Backup, rollback and deletion

Stop both roles and record the revision, schema version, queue counts and secret versions. Store backups encrypted, separately from secrets, with restricted access and an explicit expiry. For local Postgres, use a private client service file or socket credentials:

```sh
umask 077
pg_dump -Fc -f "$BACKUP" "$SOURCE_DB"
createdb "$RESTORE_DB"
pg_restore --exit-on-error --no-owner -d "$RESTORE_DB" "$BACKUP"
```

Use database names, not credential-bearing URLs. For SQLite use the online backup API (`node:sqlite` `backup` as in the test), not a copy of the main file with a live WAL. Restore to a **new** location. Verify the matching revision and secrets with `status` in isolation. Do not run two workers against divergent copies. Before rollback reconcile accepted writes, revocations, billing receipts and deletion records since the backup. Never replay an old queue blindly. Keep admission off if reconciliation is uncertain. Roll back code and schema together, not by changing version numbers.

To delete a rehearsal workspace, shut both processes down cleanly. Confirm the workspace ID and exact name independently. Set `CARBON_ERASE_WORKSPACE` and `CARBON_ERASE_CONFIRM` for `node split.mjs erase` only. Verify the workspace, jobs, proofs, scoped keys and usage are gone. Hashed billing delivery IDs remain to reject replays. Account identities, personal provider connections and backups are separate; destroy the disposable database, residual homes, backups and keys at the end of the drill. For a suspected secret leak isolate the installation, revoke affected keys and rebuild the rehearsal with fresh secrets. There is no in-place rekey.

**Before production:** separate database permissions and worker identities at the infrastructure boundary. The rehearsal trusts its database and both processes; the shared proof key is not protection against a compromised API. Add real verified onboarding, live-only product binding and scheduled proof refresh, independent monitoring, provider inventory reconciliation, secure rekey and recovery drills. Move the remaining compute routes behind the queue and test each workflow. Require separate explicit approval before deployment, billing activation or any paid provider test.

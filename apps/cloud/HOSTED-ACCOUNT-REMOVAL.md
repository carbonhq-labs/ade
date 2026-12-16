# Offline removal of a private hosted account

**Local drill only.** This owner command deletes Postgres data, not provider resources. It adds no API, deployment permission or live collector. `split.mjs erase` still refuses Boat. Use only a dedicated hosted v7 `split-boat` database, never sign-in staging or the preview.

1. Verify the requester's identity and authority separately. Confirm **every** owned workspace and check retention obligations. Stop admission and drain the entire fleet. Resolve payments and pending external work before stopping billing. A previously linked customer needs the actual signed Polar `customer.deleted` delivery, not just a cancelled subscription or expired proof. Stop all roles and monitoring cleanly, fence restarts, close database clients and keep a protected, tested backup.
2. Have a separate authorized operator reconcile provider records. Verify billing is closed even when Carbon has no customer ID. Revoke credentials, account for repository access and verify disk deletion by exact Boat ID **and** `carbon_cloud` machine UUID, including deleted rows and lost allocations. A stopped VM still has a disk. Never delete by label alone. Get the signed evidence below after reconciliation. If any fact is uncertain, **stop and keep the records**. Do not clear flags, alter tables or invent a receipt.
3. Use Node 24 in `apps/cloud`, in a clean, isolated environment with the [hosted status settings](HOSTED-READINESS.md#prepare-without-activation) (offline owner URL over a Unix socket or `sslmode=verify-full`, and dispatch secret), plus `CARBON_IDENTITY_SECRET` to locate onboarding hashes. No runtime approvals or provider keys. Supply `CARBON_REMOVE_PUBLIC_KEY` from a separately trusted pin, not the evidence file. Set `CARBON_REMOVE_REQUEST` and `CARBON_REMOVE_EVIDENCE` to private JSON file paths outside the checkout.
4. With `CARBON_REMOVE_CONFIRM` **unset**, run `node remove-hosted-account.mjs check`. It locks the database and checks the same conditions without deleting. Compare counts with independent records. Only after explicit approval, inject the exact string `REMOVE <deployment> <account-UUID>` as `CARBON_REMOVE_CONFIRM` for `node remove-hosted-account.mjs remove` alone. The transaction rechecks everything. A failure or lost response calls for inspection, not a blind retry. Verify absence and retained replay guards before reopening admission.

Request: `{"account":"<UUID>","email":"<exact email>","workspaces":[{"id":"<UUID>","name":"<exact name>"}]}`. Include all owned workspaces ordered by ID; an account with none uses `[]`.

Evidence: `{"statement":{...},"signature":"<lowercase hex>"}`. The independent verifier signs the UTF-8 bytes of `JSON.stringify(statement)` with Ed25519. Preserve field order. The public key is base64 SPKI DER, distinct from billing. The verifier and key distribution are external prerequisites. A valid signature authenticates the signer, not the truth of their checks.

```json
{
  "purpose": "carbon/hosted-account-removal/v1",
  "deployment": "<split name>", "database": "<database name>", "pins": "<status preflight pins>",
  "account": "<UUID>", "workspaces": [{"id": "<UUID>", "customer": "<Polar UUID>"}],
  "disks": [{"id": "<machine UUID>", "provider": "bx_example"}],
  "credentials": [{"provider": "github", "version": "<connection nonce in lowercase hex>"}],
  "billingClosed": true, "credentialsRevoked": true, "disksDeleted": true,
  "inventory": {"deployment": "<split name>", "complete": true, "capturedAt": 0, "items": []}
}
```

List all target workspaces and machines in database ID order, retaining JSON `null` for missing customer IDs and deleted machines' cleared provider IDs. List credentials by provider. Use `[]` for empty lists. On clean shutdown the hosted worker clears `available_sizes` and sets `split_runtime.heartbeat` to the database shutdown time. Wait until the next whole second before **starting** inventory capture. `capturedAt` must be strictly later than shutdown and at most 120 seconds old. If an older worker left advertised sizes, do not clear them by hand. The complete dedicated Boat inventory must contain **only** the other accounts' remaining disks, each exactly once as `{"id":"bx_…","machine":"<label UUID>","state":"stopped"}`.

**Limits:** Shared membership or history, grants, handoffs, previews, linked publication, reviews, schedules and unsupported records can require manual review. Some blockers are fleet-wide. No partial removal or override. The transaction removes scoped history, login sessions, credentials and onboarding codes; hashed billing receipts, customer tombstones and GitHub replay receipts stay. Backups, WAL, logs, mail, third-party copies and previously downloaded data need separate handling. Reconcile removals before restoring any backup.

The command checks the v7 deletion relationships before touching data. A missing cascade can leave records behind; an extra one can delete another account's data. If the check fails, review the schema and the command together rather than dropping constraints.

Test with `node --test accountRemoval.test.mjs` and a disposable `CARBON_TEST_PG_SOCKET` plus `PGPORT`. Require three passes, zero skips. Only synthetic provider data is tested.

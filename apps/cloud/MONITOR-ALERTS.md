# Hosted v7 monitor alerts

Stage the [service](ops/carbon-monitor.service) and [30-second timer](ops/carbon-monitor.timer) on a runner independent of the fleet. Leave them off pending approval. Use [the monitor login and pins](HOSTED-READINESS.md#prepare-without-activation), a fresh [inventory](SPLIT-RUNBOOK.md#read-only-fleet-check-isolated-postgres-v4) and no provider credentials. Run `node split.mjs preflight monitor` **before** injecting alert settings.

Give only this runner a root-only `/etc/carbon/roles/monitor-alerts.env` with `CARBON_MONITOR_ALERT_URL` (HTTPS endpoint, no userinfo, query or fragment) and `CARBON_MONITOR_ALERT_TOKEN` (a distinct random 32-byte secret encoded as base64url). Use a dedicated route and token per deployment. Disable request and header logging. The wrapper withholds both settings from `split.mjs monitor`.

**Receiver contract.** Validate the bearer token, durably accept each JSON POST and return 2xx without redirecting. Treat each message as the current state, not a new page:

| Body | Action |
| --- | --- |
| `{"event":"incident","alerts":{"workerOffline":1}}` | Open or update the fleet incident using the nonzero counts. |
| `{"event":"checkFailed","alerts":{}}` | Page for lost monitoring. Do not clear an existing fleet incident. |
| `{"event":"resolve","alerts":{}}` | Healthy heartbeat. Resolve open incidents and notify recovery once. |

Arm an independent dead-man check **before the first tick**, outside the runner. Page through a separate path after two missed 30-second intervals, including no first report. A failed runner cannot report its own absence. A fresh post restores contact; only `resolve` means a healthy fleet.

`node monitorAlerts.mjs` runs one check (15 seconds maximum) and one POST (4 seconds). Exit 0 means healthy, 2 means incident, 1 means failed check, configuration or delivery. Watch the unit for delivery failures too: the next tick sends current state, not a replay of missed events. Do not admit work until the on-call operator verifies incident, recovery and missing-heartbeat routing.

The systemd unit adds `--log-queue`. Each valid check writes the database time and queued, claimed, failed and expired counts to the local journal before delivery. Compare `queue.failed` and `queue.expired` across checks; historical failures alone do not keep an incident open. The receiver never gets these counters.

## Cloudflare beta: one fresh inventory per tick

Use an **always-on Linux host outside Cloudflare**, not a developer laptop, role container or Cloudflare Cron Trigger. Supply the HTTPS receiver above and a separate paging route outside this host. Neither receiver is included. Keep admission closed until both routes and the independent 60-second timeout have passed a drill.

1. Install the reviewed checkout with its locked dependencies at `/opt/carbon`, Node 24 and the pinned Boat CLI in `/opt/carbon/bin`. Give the services read-only access to code and binaries. Create separate `carbon-monitor` and `carbon-collector` users. Give only the collector a private `0700` home at `/var/lib/carbon-collector` with a dedicated Boat CLI login. Verify it sees **exactly** this fleet, including stopped disks. An empty page from the wrong account cannot be detected. The adapter rejects multiple pages.
2. Keep `/etc/carbon/hosted.env` public pins only. After the offline owner runs `node split.mjs grant-monitor`, give `/etc/carbon/roles/monitor.env` only `CARBON_SPLIT_DATABASE_URL` for the restricted monitor login (direct Neon, `?sslmode=verify-full`). Check the `preflight monitor` digest against the deployment. Do **not** schedule a separate inventory file: the beta drop-in replaces that handoff.
3. Supply the primary `monitor-alerts.env` above. In a different root-only file `monitor-failure.env` in the same directory, set `CARBON_FAILURE_ALERT_URL` and `CARBON_FAILURE_ALERT_TOKEN` for a **different** HTTPS route and token. This route receives only `checkFailed`: deduplicate, page immediately, and require manual acknowledgment and clearance. A later healthy primary tick must not clear this page.
4. Stage `carbon-monitor.service`, `carbon-monitor.timer`, `carbon-monitor.service.d/beta.conf` (retain the directory), `carbon-boat-collector.socket`, `carbon-boat-collector@.service` and `carbon-monitor-failure.service` from `ops/` under `/etc/systemd/system/`. Verify the units with `systemd-analyze verify` and run `systemctl daemon-reload`. Check `systemctl cat carbon-monitor.service` includes `beta.conf`. After approval and arming the receiver, run `systemctl add-wants timers.target carbon-monitor.timer` and `systemctl start carbon-monitor.timer`. Verify a report every 30 seconds and automatic restart after reboot.

Each tick opens a monitor-only Unix socket. Systemd starts one collector, which runs an unfiltered `boat list --all --json --no-update` with only its home and path. It sends normalized inventory only after successful completion. The monitor uses a new private temporary file for that tick and removes it afterward. A failed, partial or late collection sends `checkFailed`, never the previous inventory. Exit 2 means an incident reached the receiver. Exit 1 or timeout also triggers the separate failure unit, including when the primary POST fails. Watch the failure unit itself and keep the external silence timer armed. Neither alert closes the edge automatically.

Before inviting users, test a failed collection immediately after a good tick and a rejected primary POST on isolated test routes. Verify the secondary page survives a subsequent healthy tick. Check the billing refresh, edge and cron separately; a green fleet report does not cover them. For a local rehearsal `node --test betaMonitor.test.mjs` uses a fake Boat CLI, simulated database report and loopback TLS, not deployed services.

## Rehearse without contacting an operator

From `apps/cloud` with Node 24, OpenSSL, no provider credentials and `CARBON_TEST_PG_SOCKET` set to a disposable Postgres socket, run `CARBON_TEST_REAL_HEARTBEAT=1 node --test monitorAlerts.test.mjs`. Require zero skips. The independent loopback TLS receiver waits through two one-minute gaps: before any valid report, and after a healthy report. The ordinary suite advances its test clock instead. The receiver records expected pages in memory, not in a real pager.

## Verify an independent test route

Get approval from the on-call operator for the destination, recipient and test window. Use a **dedicated test route** at `https://<receiver>/carbon-monitor-drill` with the same timing and escalation rules as the planned deployment. Never attach the route to a live incident or reuse its token: a synthetic `healthy` could clear it. Label notifications as drills at the receiver.

Use a clean shell in `apps/cloud` with only `CARBON_DRILL_ALERT_URL`, `CARBON_DRILL_ALERT_TOKEN` (a separate test token) and `CARBON_DRILL_APPROVE` (the exact HTTPS origin, without a trailing slash). Supply values from protected storage. The sender uses the same TLS transport as the real monitor, without a database, provider keys or a scheduler. Each invocation sends just one report.

1. Arm the independent timeout **without** running the sender. Confirm a missing-heartbeat page after 60 seconds.
2. Run `node ops/monitor-drill.mjs healthy` and confirm recovery. Run `node ops/monitor-drill.mjs incident` twice. Confirm one open fleet incident with `workerOffline: 1`, not two pages.
3. Run `node ops/monitor-drill.mjs failed`. Confirm a separate check failure while the fleet incident remains open. Run `node ops/monitor-drill.mjs healthy` twice. Confirm both recover, without duplicate recovery notices.
4. Stop sending. Confirm a second missing-heartbeat page after 60 seconds. Send `healthy` again, verify recovery, disarm the test route and revoke the test token. Keep the gaps between other commands under 30 seconds.

Record UTC send and receipt times, acknowledgements, escalation path and incident IDs in the private operations log. A 2xx response means the receiver accepted a message, **not** that anyone received a page. A missed page, duplicate, premature recovery or unacknowledged escalation blocks admission.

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

# Two-account sign-in staging

Use this to verify registration, email delivery, desktop sign-in and separate workspaces before connecting providers. It is **not** the collaboration preview or a paid Cloud deployment. There is no task handoff, preview site, GitHub App, checkout or worker here. Never point it at an existing database.

## Verify locally

Run from `apps/cloud` with Node 24, OpenSSL, NGINX and a disposable PostgreSQL cluster. Its socket directory must be private. The test database owner needs permission to create databases and roles.

```sh
unset BOAT_API_KEY
export CARBON_TEST_PG_SOCKET=/absolute/path/to/disposable/socket
export CARBON_TEST_NGINX=/absolute/path/to/nginx
node --test signInStage.test.mjs
```

Require all tests to pass without skips. The test uses a temporary certificate and mailbox. It migrates a new database, starts the CLI API behind NGINX, verifies two addresses, rejects a third, restarts the API, checks workspace isolation and signs out. It tests blocked routes at the proxy and directly on the API. It drops the database and four login roles afterward. Resend requests are tested with a simulated response. This is not proof of mail delivery to a real inbox or DNS ownership.

## Prepare a private host

Get approval for the host, mail transport and two recipients first. Use an isolated host on a private network. Keep the API and NGINX on loopback. Give the testers authenticated private forwarding to the TLS listener **only**. Use a separate desktop test build, never the release endpoint. Install from the workspace root with `pnpm install --frozen-lockfile` and run from `apps/cloud` in a read-only checkout. The service imports the canvas model from `apps/desktop`; copying just `apps/cloud` is not enough.

1. Create a fresh database with an offline owner and the [four restricted hosted logins](SPLIT-RUNBOOK.md#hosted-onboarding). For deployment `signin-test`, use `carbon_signin_test_api`, `carbon_signin_test_setup`, `carbon_signin_test_billing`, `carbon_signin_test_worker`. Use `LOGIN NOINHERIT` without memberships or elevated privileges. Only the API login needs a usable runtime credential. Keep the other three without passwords and deny them at the network or database authentication layer. The v7 migration checks all four. Never use trust authentication on a shared host.
2. Run `node ops/signin-pins.mjs` once. Save its output privately. It selects `CARBON_SPLIT_PROFILE=signin`, generates unrelated product and organization IDs and discards the signing key. The `.invalid` preview suffix is unused. **Do not supply real Polar settings.**
3. In both role environments include those pins, `CARBON_SPLIT_NAME`, `CARBON_SPLIT_URL` (the exact trusted HTTPS origin, including any nonstandard port), `CARBON_SIGNIN_EMAILS` (two comma-separated addresses), `CARBON_IDENTITY_SECRET` and `CARBON_DISPATCH_SECRET`. Use fresh, independent random secrets of at least 32 bytes from a protected store. The database binds the normalized pair and rejects changes, even when the same deployment name is reused. Use a new database to change either address.
4. In each role set its own `CARBON_SPLIT_DATABASE_URL`. For remote Postgres use a direct TLS connection with host and certificate verification. Only `migrate` receives the owner URL, `CARBON_WORKER_SECRET` and `CARBON_ENCRYPTION_SECRET`. Only `boat-api` receives the restricted API database URL, `CARBON_BOAT_LISTEN_PORT=4719` and **one** mail transport. Never log the message, password, session, code or URL credentials.
   - **Resend:** create a [Sending access key](https://resend.com/api-keys) restricted to the verified `carbonhq.sh` domain and inject it as `CARBON_SIGNIN_RESEND_KEY`. Do not reuse the website's `RESEND_API_KEY`. Staging sends from `signin@carbonhq.sh` without subscribing anyone to the newsletter. A message ID means accepted, not delivered. Confirm receipt in each inbox.
   - **Local mailbox:** use `CARBON_BOAT_SENDMAIL`, an absolute path to a nonprivileged `-i -t` helper. It receives the message on stdin with only `PATH` set. Restrict its recipients independently.
5. Without any approvals, run `node split.mjs preflight migrate` and `node split.mjs preflight boat-api` in their own environments. Require equal `pins`, version 7 and no publisher. The preflight does not connect or send mail. With the owner run `node split.mjs migrate` once, then remove the owner environment. The resulting `split-signin` database rejects ordinary hosted roles even with matching keys. Do not convert it to another profile.
6. Put [the private NGINX configuration](ops/signin.nginx.conf) in a dedicated `http` block. Replace `signin.example.test` and certificate paths. Validate the certificate chain and hostname on each test device. Do not disable TLS verification. The default loopback port is 8443. Do not use the general hosted proxy or publish this listener.
7. Only for an approved sign-in session, set `CARBON_SIGNIN_APPROVE` equal to the deployment name in the API environment. Run `node split.mjs boat-api` as a dedicated unprivileged user. No Boat CLI, billing keys, model keys, setup process or worker is needed. Use `GET /plans` as the readiness check: `hosted.enrollment` must be true, `hosted.checkout` and `hosted.setup` false, and no machine available.

## Check and retire

Set the test build's `VITE_CARBON_CLOUD_URL` to the HTTPS origin. Each tester creates an account, enters their own emailed code, signs in and creates a private workspace. Restart just the API with the same settings. Confirm each account sees only its own workspace. Sign out of one and verify the other still works. Check that no third recipient received mail and that `/checkout`, `/polar`, `/provision` and `/desktop/create` return 404.

Stop the API and proxy, remove the approval and forwarding, then retire the dedicated database, roles, mail queue, test credentials and certificates according to the staging retention policy. A paid rehearsal needs a separate deployment and approval. [Polar's 100% forever discount](https://polar.sh/docs/features/discounts) avoids collecting a card but does **not** satisfy Carbon's full-price subscription checks.

# Carbon Cloud test service

This service runs on Node 24 with SQLite. Use one process per database. The desktop switches to managed Cloud when built with `VITE_CARBON_CLOUD_URL`. Builds without it keep their current Boat integration. Local sessions work without a Cloud account.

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

Open [the workspace dialog](http://localhost:1420/demo/workspace-cloud.html). Choose a plan, create a test account, name a workspace and confirm checkout in the new tab. Select New Cloud Atom, enter a name and choose Connect Anthropic → Use test connection. Create a second machine to check that the first connection is reused. Invite a second account using a one-use code from Members. Use a separate window for the second account. Give the second member access to both a project and its Atom. Remove either grant to verify loss of access. Manage subscription under Billing simulates immediate cancellation.

The demo uses Better Auth, an in-memory database, signed test events and a separate local `carbon-serve` per machine. Repositories are empty directories. A fixture answers in place of Claude Code. Closing the service discards the demo.

For native development run `VITE_CARBON_CLOUD_URL=http://127.0.0.1:4719 pnpm tauri dev` in apps/desktop. Restart the service with `DESKTOP_ORIGIN=http://localhost:<dev port>` using the port printed by the Tauri shim. Open Profile menu → Carbon Cloud, Settings → Accounts, the machine picker or New Atom.

## Run Polar sandbox with real Boat

**Boat and model providers bill real usage.** Keep this service private. Anyone who can reach the API can sign up and use sandbox payment details to start billable machines. Bind the reverse proxy to a trusted test network. Only the signed POST /polar route needs to be public for webhook delivery. Never pass provider secrets to Vite.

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

Run `pnpm start` in apps/cloud. Use the same frontend command as the demo. This mode persists data in cloud.sqlite. It cannot load the demo checkout. To smoke-test a disposable real small VM with a simulated Anthropic response, run `node check-boat.mjs --bill-boat`. It stops, resumes and deletes the test machine. Inspect Boat usage after any interrupted test.

## What access covers

One Polar customer per workspace pays for unlimited members. The workspace owner manages billing, invitations and removals. A draft workspace only holds billing details until the service verifies an active subscription with Polar. The owner can refresh to recover a missed delivery. The browser return page never activates a plan.

| Monthly plan | Weighted minutes | Compute at full use |
| --- | ---: | ---: |
| Plus · $20 | 30,000 | $9 |
| Pro · $100 | 150,000 | $45 |
| Max · $200 | 300,000 | $90 |

At [Boat's published rates](https://docs.boat.dev/pricing), a 4 GB machine costs $0.018/hour. 8 GB and 16 GB consume 2× and 4× minutes. The estimate excludes storage, network, fees and other overhead. A start reserves at most 30 minutes of wall time, capped by the remaining pool and period. Stopping returns unused seconds. Boat also gets a TTL. Delete unused machines to remove their disks.

- Tasks stay private. Each Atom has its own machine and chat, including direct child tasks. Only the creator can share an Atom or project. Both grants must allow the viewer. Members with access can prompt, stop and resume the Atom. A project clones the selected GitHub repository on first start. Give access only to people who can read the entire checkout.
- Everyone with access to an Atom can direct its agent, read its chat and spend its creator's model budget. Use dedicated keys with spending limits. A reverse tunnel gives each machine a temporary credential for the chosen provider’s inference routes. GitHub access permits only the initial read of the selected repository. The machine never receives the original credentials.
- Desktop sign-in lasts for the window lifetime. Email/password signup has no verification in this test service. OAuth uses a single-use browser code tied to the initiating desktop. These are test accounts. Keep real projects and sensitive content out of the demo.

## Connect once per provider

Open Settings → Accounts → Manage connections in a managed build. Connect the provider once on the Mac that will use it. The service verifies the key and encrypts it in SQLite with AES-256-GCM. Keep BETTER_AUTH_SECRET stable and separate from the database backup. Losing it requires reconnecting each provider.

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

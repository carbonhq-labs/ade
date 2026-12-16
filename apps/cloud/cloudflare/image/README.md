# Hosted role images

Build from the repository root with Docker BuildKit. Both Dockerfiles use the
same explicit file allowlist. Update `Dockerfile.dockerignore` when the role
imports another source file. Never add operator settings to the build context.

```sh
docker build --platform linux/amd64 -f apps/cloud/cloudflare/image/Dockerfile -t carbon-test-service .
docker build --platform linux/amd64 -f apps/cloud/cloudflare/image/Worker.Dockerfile -t carbon-test-worker .
```

Run the offline drill in a clean environment with Node 24, workspace
dependencies and a **disposable**, local Postgres cluster. Its Unix socket
directory must be mountable by Docker. The current user needs permission to
create and drop a database and roles on that cluster.

```sh
cd apps/cloud
CARBON_TEST_PG_SOCKET=/absolute/path/to/socket-directory CARBON_TEST_IMAGES=1 node --test cloudflareImage.test.mjs
```

Expect four passes, no skips. The last test migrates a fresh database and
starts all four roles separately with `--network=none`. It checks readiness,
HTTP routing and SIGTERM. A fake Boat CLI checks the login pipe and environment;
Resend is tested with a fake HTTPS response. This does not test Cloudflare
ingress, remote Postgres TLS, email delivery, live provider access or SSH
tunnels. Do not publish port 8080 or use real credentials for this drill.

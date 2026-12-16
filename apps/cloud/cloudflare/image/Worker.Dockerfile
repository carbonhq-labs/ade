FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /opt/carbon
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/bot-avatars@0.2.2.patch patches/
COPY apps/cloud/package.json apps/cloud/
RUN --mount=type=cache,target=/root/.cache --mount=type=cache,target=/root/.local/share/pnpm/store \
    test "$(uname -m)" = x86_64 && corepack pnpm --filter carbon-cloud install --prod --no-optional --frozen-lockfile --ignore-scripts
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssh-client && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:29851955ecb17ea64369c782b2e46b244599e88640d4a3b5431aaf6691659e99 --chmod=755 https://github.com/ariana-dot-dev/agent-server/releases/download/boat-cli-v1.0.151/boat-linux-x64 /usr/local/bin/boat-cli
COPY --chmod=755 apps/cloud/cloudflare/image/boat /usr/local/bin/boat
COPY apps/desktop/src/components/canvases/ apps/desktop/src/components/canvases/
COPY apps/cloud/*.mjs apps/cloud/
COPY apps/cloud/cloudflare/image/start.mjs apps/cloud/cloudflare/image/
COPY carbon-build /opt/carbon/carbon-build
WORKDIR /opt/carbon/apps/cloud
USER node
EXPOSE 8080
ENTRYPOINT ["node", "cloudflare/image/start.mjs", "worker"]

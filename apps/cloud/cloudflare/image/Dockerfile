FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /opt/carbon
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/bot-avatars@0.2.2.patch patches/
COPY apps/cloud/package.json apps/cloud/
RUN --mount=type=cache,target=/root/.cache --mount=type=cache,target=/root/.local/share/pnpm/store \
    test "$(uname -m)" = x86_64 && corepack pnpm --filter carbon-cloud install --prod --no-optional --frozen-lockfile --ignore-scripts
COPY apps/desktop/src/components/canvases/ apps/desktop/src/components/canvases/
COPY apps/cloud/*.mjs apps/cloud/
COPY apps/cloud/cloudflare/image/start.mjs apps/cloud/cloudflare/image/
COPY carbon-build /opt/carbon/carbon-build
WORKDIR /opt/carbon/apps/cloud
USER node
EXPOSE 8080
ENTRYPOINT ["node", "cloudflare/image/start.mjs", "service"]

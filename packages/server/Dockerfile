# SiPSi server image. Build from the repository root:
#   docker build -f packages/server/Dockerfile -t ghcr.io/jsilvanus/sipsi .
#   docker build -f packages/server/Dockerfile --build-arg LOCAL_PROCESSING=false -t ghcr.io/jsilvanus/sipsi:lean .
FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@11.23.0 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages ./packages
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @simple-print/server deploy --prod --legacy /out

FROM node:24-alpine
# LOCAL_PROCESSING=true (default) installs poppler for WORK_BACKEND=local. Build the -lean image with
# --build-arg LOCAL_PROCESSING=false; it needs WORK_BACKEND=fleet.
ARG LOCAL_PROCESSING=true
RUN if [ "$LOCAL_PROCESSING" = "true" ]; then apk add --no-cache poppler-utils; fi
# Set DATABASE_URL at run time (shared PostgreSQL); without it PGlite keeps its data under /data/pgdata.
# See docs/DATABASE.md.
ENV NODE_ENV=production \
    SIPSI_DATA_DIR=/data \
    SIPSI_HOST=0.0.0.0 \
    SIPSI_PORT=3000
WORKDIR /app
COPY --from=build /out ./
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]

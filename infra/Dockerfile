# Production images of Crewboard. The context is the repository root; targets: api and web.
# Same Node version as .node-version. See docs/self-hosting/README.md.
FROM node:26.15.1-alpine3.25 AS base
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1

FROM base AS build
# Same version as packageManager. Node 25 and later no longer ship Corepack.
RUN npm install --global pnpm@10.26.0
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline
RUN pnpm turbo run build --filter=@crewboard/api --filter=@crewboard/web
# Each app with only its production dependencies.
RUN pnpm --filter @crewboard/api deploy --prod --legacy /out/api
RUN pnpm --filter @crewboard/web deploy --prod --legacy /out/web && rm -rf /out/web/.next/cache

# Also runs the migrations and the operator commands.
FROM base AS api
ENV NODE_ENV=production API_HOST=0.0.0.0 API_PORT=3001
WORKDIR /app
COPY --from=build /out/api ./
USER node
EXPOSE 3001
CMD ["node", "dist/server.js"]

FROM base AS web
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/web ./
# Next.js writes its cache there.
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 3000
# Without pnpm or a shell in between, so that SIGTERM reaches Next.js.
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]

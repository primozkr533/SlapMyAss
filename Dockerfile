# syntax=docker/dockerfile:1.7
# SLAP MY ASS: one container serves the web app (static), the API and the Socket.IO game server.

FROM node:22-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/motion-engine/package.json packages/motion-engine/
COPY packages/scoring-engine/package.json packages/scoring-engine/
COPY packages/game-engine/package.json packages/game-engine/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build \
 && pnpm --filter @sma/server deploy --legacy --prod /out/server \
 && cp -r apps/server/dist apps/server/drizzle /out/server/ \
 && cp -r apps/web/dist /out/web

FROM node:22-slim AS runtime
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 STATIC_DIR=/app/web
WORKDIR /app/server
COPY --from=build /out/server /app/server
COPY --from=build /out/web /app/web
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]

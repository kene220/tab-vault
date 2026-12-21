FROM node:24-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/server/package.json packages/server/tsconfig.json ./packages/server/
COPY packages/extension/package.json packages/extension/tsconfig.json ./packages/extension/

RUN npm ci

COPY packages/shared/src ./packages/shared/src
COPY packages/server/src ./packages/server/src

RUN npm run build:shared && npm run build:server

FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV TABVAULT_DB=/data/tabvault.db

COPY package.json ./
COPY --from=builder /app/packages/shared/package.json ./node_modules/@tabvault/shared/package.json
COPY --from=builder /app/packages/shared/dist ./node_modules/@tabvault/shared/dist
COPY --from=builder /app/packages/server/package.json ./packages/server/package.json
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY web ./web

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "packages/server/dist/cli.js"]

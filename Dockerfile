FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY apps/api ./apps/api
COPY packages ./packages
COPY scripts/setup.ts ./scripts/setup.ts
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production APP_MODE=production HOST=0.0.0.0 PORT=3100 RUN_WORKER=false
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/build ./build
COPY apps/student ./apps/student
COPY supabase/prod-ca-2021.crt ./supabase/prod-ca-2021.crt
USER node
EXPOSE 3100
CMD ["node", "build/apps/api/src/server.js"]

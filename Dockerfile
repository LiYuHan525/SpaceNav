# Stage 1: Build Frontend & Backend
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build:server

# Stage 2: Lightweight Production Runtime
FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3002
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV DIST_DIR=/app/dist

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/.server-build ./.server-build
COPY --from=builder /app/package.json ./package.json

VOLUME ["/app/data"]
EXPOSE 3002

CMD ["node", ".server-build/server/index.js"]

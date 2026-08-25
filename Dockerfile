# ==============================================================================
# Dockerfile: Minecraft Bedrock Dedicated Server Web Dashboard
# Multi-stage, non-root, production-hardened Node.js 20 image
# ==============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Production Dependencies Resolver
# ------------------------------------------------------------------------------
FROM node:20-alpine AS deps
WORKDIR /app

# bedrock-protocol's relay creates an upstream client that uses the native
# RakNet backend by default, so build the binding in the runtime dependency set.
RUN apk add --no-cache python3 make g++ cmake

# Install only production dependencies for the final runtime layer
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && \
    npm cache clean --force
COPY scripts ./scripts
RUN node scripts/patch-mcdata.cjs

# ------------------------------------------------------------------------------
# Stage 2: Build & Asset Compilation
# ------------------------------------------------------------------------------
FROM node:20-alpine AS builder
WORKDIR /app

# bedrock-protocol may compile its RakNet native backend when no prebuild
# exists for the container's Node/Alpine combination.
RUN apk add --no-cache python3 make g++ cmake

# Install all dependencies (including devDependencies like typescript & tsx)
COPY package.json package-lock.json ./
RUN npm ci

# Copy configuration, source files, and build scripts
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN node scripts/patch-mcdata.cjs

# Compile TypeScript backend/frontend and copy static HTML/CSS assets to /app/dist
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 3: Hardened Production Runtime
# ------------------------------------------------------------------------------
FROM node:20-alpine AS runner
WORKDIR /app

# Environment metadata
LABEL maintainer="Minecraft Bedrock Dashboard Maintainers"
LABEL description="Web Dashboard for Minecraft Bedrock Dedicated Server"

# Production environment variables
ENV NODE_ENV=production \
    PORT=3000 \
    RCON_HOST=127.0.0.1 \
    RCON_PORT=19132 \
    RCON_PASSWORD=minecraft \
    PROPERTIES_PATH=/app/data/server.properties \
    ALLOWLIST_PATH=/app/data/allowlist.json \
    MOCK_MODE=false

# Create standard data directory for Bedrock configuration files and set ownership
RUN mkdir -p /app/data && \
    chown -R node:node /app

# Copy production node_modules from deps stage
COPY --from=deps --chown=node:node /app/node_modules ./node_modules

# Copy compiled dist bundle from builder stage
COPY --from=builder --chown=node:node /app/dist ./dist

# Copy package.json (essential for Node.js ESM "type": "module" resolution)
COPY --chown=node:node package.json ./

# Switch to unprivileged built-in 'node' user (UID: 1000, GID: 1000)
USER node

# Expose HTTP & WebSocket management port
EXPOSE 3000

# Declare persistent data volume mount point for Bedrock properties & allowlist
VOLUME ["/app/data"]

# Container healthcheck using Node.js built-in fetch API (zero external tool dependency)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PORT || 3000) + '/api/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Start the dashboard server (Exec form ensures PID 1 receives SIGTERM/SIGINT)
CMD ["node", "dist/backend/server.js"]

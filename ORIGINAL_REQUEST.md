# Original User Request

## 2026-08-25T20:41:35Z

Fix the Minecraft Bedrock proxy connection pipeline so that a real Minecraft Bedrock 1.26.44 game client can connect through the dashboard's proxy (port 19134) and be forwarded to the backend Bedrock Dedicated Server (port 19132). The dashboard is a Node.js/TypeScript web application running in Docker.

Working directory: D:\Code\minecraft bedrock server dashboard
Integrity mode: development

## Background & Current State

The dashboard project uses `bedrock-protocol@3.58.3` to create a `Relay` proxy server. The proxy listens on port 19134 (UDP), intercepts player login metadata (device info), and forwards all gameplay packets to the actual Minecraft Bedrock Dedicated Server running on port 19132 on the Windows host.

**The actual Bedrock Dedicated Server (BDS)** lives at `D:\Downloads\bedrock-server-1.26.44.3\` and is started manually by the user via `bedrock_server.exe`. Its `server.properties` has:
- `server-port=19132`
- `online-mode=false`
- `transport=raknet`

**The confirmed root-cause error** is a protocol deserialization failure. When a real Minecraft 1.26.44 client connects to the proxy on port 19134, the proxy successfully:
1. Receives the RakNet connection
2. Receives `request_network_settings` with `client_protocol: 2168`
3. Sends back `network_settings` (compression config)

Then it **fails** when the client sends its next packet (the `login` packet after compression is enabled). The proxy's `protodef` deserializer throws:
```
PartialReadError: Read error for undefined : Unexpected buffer end while reading VarInt
```
This causes the proxy to kick the client with "Server error" and close the connection.

**What has already been done (patches already in the codebase):**
- `scripts/patch-mcdata.cjs` patches `minecraft-data`'s `index.js` to alias `data.bedrock['1.26.44'] = data.bedrock['1.26.40']` and adds a `1.26.44` entry to `protocolVersions.json`. This makes `minecraft-data('bedrock_1.26.44')` return non-null data.
- The proxy uses `raknetBackend: 'raknet-native'` (not `jsp-raknet`).
- `PROXY_VERSION=1.26.44` is set in `.env`.
- The Docker image builds successfully and the proxy starts listening on port 19134.

**The problem is that the protocol schema definitions (packet structures) used by `bedrock-protocol` for version `1.26.40` don't match the actual wire format of Minecraft 1.26.44.** The `login` packet format likely changed between 1.26.40 and 1.26.44, so the proxy cannot deserialize it.

## Key Files

- `src/backend/services/device-proxy.ts` — The proxy wrapper around `bedrock-protocol`'s `Relay`
- `src/backend/server.ts` — Main server entry point
- `scripts/patch-mcdata.cjs` — Build-time patch for minecraft-data
- `docker-compose.yml` — Container orchestration
- `.env` — Environment configuration
- `Dockerfile` — Multi-stage Docker build
- `D:\Downloads\bedrock-server-1.26.44.3\server.properties` — Backend BDS config

## Requirements

### R1. Working proxy connection pipeline
The `bedrock-protocol` Relay proxy must successfully accept connections from a real Minecraft Bedrock 1.26.44 game client, complete the full login handshake (including packet deserialization after compression is enabled), and forward the player to the backend BDS on port 19132. The player must be able to join the world through the proxy.

### R2. Dashboard shows server as online
When the backend BDS is running on port 19132, the dashboard web UI at `http://localhost:3000` must show the server status as "Online" with correct player count and server info.

### R3. No regressions in existing dashboard functionality
The dashboard's web UI, REST API (`/api/status`, `/api/players`, etc.), WebSocket real-time updates, and server.properties editing features must continue to work correctly.

## Acceptance Criteria

### Proxy Connection
- [ ] The Docker container starts without crash-looping
- [ ] `docker logs mc-bedrock-dashboard` shows no `PartialReadError` or `Unsupported version` errors
- [ ] A `bedrock-protocol` ping test from inside the container to `host.docker.internal:19132` returns a valid `ServerAdvertisement`
- [ ] A `bedrock-protocol` client test connecting to `127.0.0.1:19134` from inside the container does NOT receive "Server error" or "Server authentication error" disconnect
- [ ] The proxy correctly handles the 1.26.44 login packet format without deserialization errors

### Dashboard Status
- [ ] `curl http://localhost:3000/api/status` returns `{"status":"online"}` (or equivalent) when BDS is running
- [ ] The web UI at `http://localhost:3000` renders and shows server information

### Build & Deploy
- [ ] `docker-compose up -d --build` completes successfully
- [ ] The container reaches "healthy" state within 60 seconds

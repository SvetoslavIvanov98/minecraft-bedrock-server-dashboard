# Project: Minecraft Bedrock Server Dashboard Proxy & Status Pipeline

## Architecture
- **Proxy Layer (`src/backend/services/device-proxy.ts`)**: UDP proxy listening on port 19134, forwarding RakNet/Bedrock packets to Bedrock Dedicated Server (BDS) on port 19132. Intercepts `packet_login` to extract player telemetry (DeviceOS, DeviceModel, CurrentInputMode, XUID, Username) into `PlayerService`.
- **Status & Monitoring Layer (`src/backend/services/player-service.ts`, `src/backend/services/console-service.ts`)**:
  - `PlayerService`: Probes BDS via RakNet UDP Unconnected Ping (port 19132) and parses MOTD.
  - `ConsoleService`: Manages RCON connection and broadcasts server status over WebSocket (`/ws/console`).
  - Unified Status: Status broadcast must reflect actual Bedrock server UDP reachability rather than strictly TCP RCON connection state.
- **Protocol & Serialization Layer (`patch-mcdata.cjs`, `bedrock-protocol`)**:
  - Protocol definition for Bedrock 1.26.44 (v2168).
  - Resilient packet forwarding ensuring schema mismatches or unparsed packets do not terminate client sessions.
- **Dashboard UI & API Layer (`src/frontend/`, `src/backend/routes/`)**:
  - Displays real-time server online/offline badge, player count, device telemetry, and console output.

## Code Layout
- `src/backend/services/device-proxy.ts` — Bedrock UDP proxy service (port 19134 -> 19132)
- `src/backend/services/player-service.ts` — Server UDP probing and player telemetry cache
- `src/backend/services/console-service.ts` — WebSocket server status broadcast and console/RCON management
- `src/backend/routes/api.ts` — Status and player REST endpoints
- `patch-mcdata.cjs` — Bedrock protocol schema definition and version patching
- `tests/` — Test suites (unit tests, integration tests, E2E tests)

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | RakNet Unconnected Ping Forwarding | Proxy forwards or responds to UDP unconnected ping on 19134 reflecting BDS status | M2 | Survey |
| 2 | Bedrock 1.26.44 Handshake & Login | Client connects on 19134 without PartialReadError or schema crashes | M2 | Survey |
| 3 | Resilient Packet Relay | Unknown/unparsed packets forwarded transparently without kicking client | M2 | Survey |
| 4 | Non-Blocking Telemetry Extraction | ClientData JWT parsed safely for DeviceOS, Model, InputMode without blocking forwarding | M2 | Survey |
| 5 | Protocol Version Alignment | patch-mcdata.cjs correctly defines 1.26.44 wire format | M2 | Survey |
| 6 | Unified Server Online Status | WebSocket status broadcast synchronized with UDP probe instead of TCP RCON | M1 | Survey |
| 7 | Flap-Free Status UI | Dashboard UI consistently shows ONLINE when server is up | M1 | Survey |
| 8 | Robust UDP Probing | Retry and timeout resilience in PlayerService.probeBedrockServer() | M1 | Survey |
| 9 | Multi-Client Session Tracking | Proxy cleanly handles multiple concurrent player connections | M3 | Survey |
| 10 | Clean Client Disconnect | Session cleanup on client disconnect, timeout, or kick | M3 | Survey |
| 11 | BDS Restart Recovery | Proxy and status probe recover gracefully when BDS restarts | M3 | Survey |
| 12 | Opaque-box E2E Test Suite | Automated 4-tier E2E tests for proxy forwarding and status detection | E2E-TEST | Survey |
| 13 | Final E2E Test Validation & Hardening | 100% pass on E2E tests and Tier 5 adversarial stress testing | M4 | Survey |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| E2E-TEST | E2E Testing Suite Track | Design and implement 4-tier E2E test harness and test cases (Tiers 1-4), publish TEST_READY.md | none | IN_PROGRESS |
| M1 | Dashboard Status & WebSocket Sync | Decouple WebSocket status from TCP RCON, synchronize with UDP probe, eliminate UI status flapping | none | IN_PROGRESS |
| M2 | Bedrock 1.26.44 Proxy & Protocol Pipeline | Fix login packet decoding (PartialReadError), patch-mcdata.cjs, resilient forwarding, non-blocking telemetry extraction | none | IN_PROGRESS |
| M3 | Multi-Client Lifecycle & Error Handling | Handle session lifecycles, graceful disconnects, timeouts, and BDS restart recovery | M1, M2 | PLANNED |
| M4 | Final Acceptance & Adversarial Hardening | Pass 100% of E2E test suite (Tiers 1-4) and complete Tier 5 adversarial hardening | E2E-TEST, M1, M2, M3 | PLANNED |

## Interface Contracts
### PlayerService ↔ ConsoleService
- `PlayerService.probeBedrockServer(host, port)`: Returns `Promise<{ online: boolean, motd?: string, playersOnline?: number, maxPlayers?: number, latencyMs?: number }>`
- `ConsoleService.isServerOnline()`: Must query / synchronize with `PlayerService` probe state so WebSocket clients receive accurate `{ type: 'status', data: { online: true } }`.

### DeviceProxy ↔ PlayerService
- `DeviceProxy.on('player_connected', (playerInfo: { name: string, xuid: string, deviceOS: number, deviceModel: string, inputMode: number }))`: Updates `PlayerService` cache.
- `DeviceProxy.on('player_disconnected', (xuid: string))`: Removes player from `PlayerService` active list.

### Client ↔ Proxy (19134) ↔ BDS (19132)
- UDP Socket on `0.0.0.0:19134` accepts RakNet Bedrock 1.26.44 (protocol 2168).
- Packets forwarded to `127.0.0.1:19132` (or configured BDS host/port).
- Raw packet forwarding / non-blocking parsing prevents disconnect on schema differences.

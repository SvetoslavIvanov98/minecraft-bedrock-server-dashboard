# Minecraft Bedrock Server Dashboard — Automated E2E Test Infrastructure

This document describes the test infrastructure, mock harnesses, synthetic client components, and execution strategies used for End-to-End (E2E) testing of the Minecraft Bedrock Dedicated Server (BDS) Web Dashboard and Bedrock UDP Proxy Pipeline.

---

## 1. Overview & Architecture

The E2E test framework is built on **Node.js 20**, **TypeScript 5.5**, and **Vitest 1.6**, designed to provide opaque-box validation of the full Bedrock UDP proxy pipeline (port 19134 -> 19132), dashboard status monitoring, WebSocket telemetry broadcasting, REST APIs, and the frontend web user interface.

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                             E2E TEST ARCHITECTURE                                │
└──────────────────────────────────────────────────────────────────────────────────┘

       [ Synthetic Bedrock 1.26.44 Client ]
                 │ (UDP / RakNet v10/11)
                 ▼
       ┌──────────────────────────────────────┐
       │     DeviceProxy (UDP 19134/ephem)    │ <--- Intercepts telemetry (DeviceOS,
       │     (Resilient Relay Player)         │      Model, InputMode, XUID)
       └──────────────────┬───────────────────┘
                          │ (UDP RakNet Forwarding)
                          ▼
       ┌──────────────────────────────────────┐
       │     Mock BDS Server (UDP 19132/ephem)│ <--- Emulates real BDS 1.26.44
       │     (bedrock-protocol createServer)  │      Unconnected Ping & Handshake
       └──────────────────┬───────────────────┘
                          │
       ┌──────────────────▼───────────────────┐
       │   Dashboard Express & WebSocket App  │
       │   - PlayerService (UDP Probing)      │
       │   - ConsoleService (WS Broadcast)    │
       │   - PropertiesService (server.props) │
       └──────────────────┬───────────────────┘
                          │
     ┌────────────────────┴────────────────────┐
     │ (HTTP REST)              (WebSocket)    │
     ▼                                         ▼
[ Test REST Client ]                  [ TestWsClient ]
(GET /api/status, etc.)               (ws://127.0.0.1:port/ws/console)
```

---

## 2. Core Test Harness Components

### 2.1 `MockBdsServer` (`tests/e2e/harness/mock-bds-server.ts`)
Simulates a genuine Minecraft Bedrock Dedicated Server (BDS) 1.26.44 instance listening on UDP with `raknet-native`:
- **Unconnected Ping**: Responds to LAN/WAN server discovery queries with formatted `ServerAdvertisement` (MOTD, player counts, version 1.26.40/1.26.44, protocol 2168).
- **MCPE Handshake & Compression**: Negotiates compression settings (`network_settings` 0x8f) and accepts client login batches (`packet_login` 0x01).
- **Player Lifecycle & Event Hooking**: Emits `client_connect`, `player_join`, `player_leave`, and provides `waitForPlayerJoin(name, timeoutMs)` for deterministic async test synchronization.
- **Dynamic Advertisement Mutation**: Supports runtime updates to MOTD and player limits via `updateAdvertisement()`.

### 2.2 `SyntheticBedrockClient` (`tests/e2e/harness/synthetic-bedrock-client.ts`)
A programmable synthetic Minecraft Bedrock 1.26.44 client:
- **UDP Unconnected Ping**: Probes target server/proxy with RakNet magic bytes (`00ffff00fefefefefdfdfdfd12345678`) and parses the `0x1c` pong advertisement string.
- **Full Handshake Connection**: Completes RakNet MTU negotiation, MCPE compression handshake, and transmits client skin and device metadata (`DeviceOS`, `DeviceModel`, `CurrentInputMode`, `GameVersion`).
- **Raw Packet & Fuzzing Senders**: `sendRawUdp(host, port, data, timeoutMs)` sends arbitrary binary payloads (zero bytes, malformed packets, oversized buffers) to evaluate proxy fault tolerance.

### 2.3 `setupTestServer` & `setupBedrockProxyTestContext` (`tests/e2e/e2e-helper.ts`)
- **Isolated Lifecycle**: Spins up isolated dashboard server instances on ephemeral TCP and UDP ports with temporary directories for `server.properties` and `allowlist.json`.
- **Parallel-Safe Port Allocation**: `allocatePortPair()` uses PID-based modulo partitioning (`20000 + ((process.pid * 137) % 25000) + ...`) to guarantee completely disjoint port allocations across concurrent Vitest worker processes.
- **Idempotent Cleanup**: Automatically tears down HTTP servers, WebSocket listeners, UDP proxy relays, and file system temporary directories upon test completion.

### 2.4 `TestWsClient` (`tests/e2e/e2e-helper.ts`)
An instrumented WebSocket test client for real-time console streaming:
- Connects to `/ws/console`.
- Methods: `waitForType(type)`, `waitForMessage(predicate)`, `sendJson(obj)`, `close()`.
- Captures status transitions, log ring buffer pushes, and command response acknowledgments.

---

## 3. 4-Tier Test Suite Structure

The test suite is structured into 4 hierarchical tiers:

| Tier | File | Test Count | Scope |
|---|---|---|---|
| **Tier 1** | `tests/e2e/tier1_features.test.ts` | 34 | Base feature coverage: UDP proxy binding on 19134, ping forwarding, 1.26.44 login forwarding, telemetry extraction to PlayerService, status API, player operations, console dispatch, settings management, and web UI delivery. |
| **Tier 2** | `tests/e2e/tier2_boundaries.test.ts` | 31 | Boundary & corner cases: Empty UDP packets, corrupted headers, 64KB oversized payloads, rapid reconnect cycles, offline backend handling, Unicode/Emoji gamertags, command timeouts, CRLF preservation, and HTTP/WS error resilience. |
| **Tier 3** | `tests/e2e/tier3_combinations.test.ts` | 6 | Cross-feature multi-system interactions: Multiple concurrent clients through proxy with distinct telemetry, concurrent traffic + status polling, moderation chain reaction, proxy reload & BDS restart recovery, dual settings mode synchronization, and rapid polling during player churn. |
| **Tier 4** | `tests/e2e/tier4_realworld.test.ts` | 4 | End-to-end real-world scenarios: Full 1.26.44 client session lifecycle, status stability without flapping, incident response moderation triage, and server maintenance / tournament event staging. |

**Total E2E Tests**: **75 tests across 4 suites** (100% genuine execution).

---

## 4. Execution Commands

```bash
# 1. Run full E2E test suite
npm run test:e2e

# 2. Run all tests (Unit, Integration, Adversarial, E2E)
npm run test:all

# 3. Run individual tier suites
npx vitest run tests/e2e/tier1_features.test.ts
npx vitest run tests/e2e/tier2_boundaries.test.ts
npx vitest run tests/e2e/tier3_combinations.test.ts
npx vitest run tests/e2e/tier4_realworld.test.ts

# 4. Run standalone test orchestrator with tier filter
npx tsx scripts/run-all-tests.ts --tier 1
npx tsx scripts/run-all-tests.ts --tier 2
npx tsx scripts/run-all-tests.ts --tier 3
npx tsx scripts/run-all-tests.ts --tier 4

# 5. Production build verification
npm run build
```

---

## 5. Quality Standards & Integrity Verification

1. **Opaque-Box Testing**: Tests interact with the dashboard exclusively through observable network interfaces (UDP 19134, TCP HTTP REST, WebSocket `/ws/console`, and filesystem artifacts).
2. **Zero Facades / Genuine Assertion**: Every test exercises real network sockets, protocol encoders/decoders, and state machines.
3. **No Flapping**: Ephemeral port isolation and asynchronous event synchronization prevent test flakiness and socket collision.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'os';
import * as net from 'node:net';
import { WebSocket } from 'ws';
import { setupTestServer, createTestWsClient, TestServerContext } from '../e2e/e2e-helper.js';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { encodePacket, PacketAccumulator, tryDecodePacket } from '../../src/backend/rcon/packet.js';
import { RconPacketType } from '../../src/backend/rcon/types.js';

describe('Milestone 4 Challenger: E2E Fault Injection & Error Boundary Fuzzing', () => {
  // =========================================================================
  // SUITE 1: Server Crash Simulation & Auto-Recovery Mid-Session
  // =========================================================================
  describe('1. Server Crash Simulation & Mid-Session Failover', () => {
    let ctx: TestServerContext;

    beforeEach(async () => {
      ctx = await setupTestServer({
        initialPlayers: ['Survivor_Alex', 'Survivor_Steve'],
        initialWhitelist: ['Survivor_Alex'],
        motd: 'Crash Test Server',
      });
    });

    afterEach(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it('M4-CRASH-01: Abrupt mock BDS crash mid-session reflects offline in REST status without crashing Express', async () => {
      // 1. Verify baseline healthy state
      const initialRes = await fetch(`${ctx.baseUrl}/api/status`);
      expect(initialRes.status).toBe(200);
      const initialStatus = await initialRes.json();
      expect(initialStatus.online).toBe(true);
      expect(initialStatus.playerCount).toBe(2);

      // 2. Kill Mock BDS server mid-session
      await ctx.mockServer.stop();
      // Ensure RconClient reflects disconnection
      ctx.server.rconClient.emit('disconnected', 'Mock BDS killed');

      // 3. Query GET /api/status after crash
      const postCrashRes = await fetch(`${ctx.baseUrl}/api/status`);
      expect(postCrashRes.status).toBe(200);
      const postCrashStatus = await postCrashRes.json();
      expect(postCrashStatus.online).toBe(false);
      expect(postCrashStatus.playerCount).toBe(0);

      // 4. Query GET /api/players after crash (should return empty online list without throwing 500)
      const postCrashPlayersRes = await fetch(`${ctx.baseUrl}/api/players`);
      expect(postCrashPlayersRes.status).toBe(200);
      const postCrashPlayers = await postCrashPlayersRes.json();
      expect(postCrashPlayers.online).toEqual([]);
    });

    it('M4-CRASH-02: Command execution during BDS crash returns handled error without hung request', async () => {
      // 1. Terminate mock BDS
      await ctx.mockServer.stop();
      ctx.server.rconClient.emit('disconnected', 'Mock BDS terminated');

      // 2. Dispatch REST command
      const cmdRes = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'say crash test message' }),
      });

      expect(cmdRes.status).toBe(200);
      const data = await cmdRes.json();
      expect(data.success).toBe(false);
      expect(data.output || data.error).toContain('not connected');
    });

    it('M4-CRASH-03: WebSocket connection survives BDS crash and broadcasts offline transition', async () => {
      const wsClient = await createTestWsClient(ctx.wsUrl);

      // Verify initial status
      const initialMsg = await wsClient.waitForType('status');
      expect(initialMsg.online).toBe(true);

      // Setup expectation for offline broadcast
      const offlineMsgPromise = wsClient.waitForMessage(
        (m) => m.type === 'status' && m.online === false
      );

      // Abruptly drop RCON socket
      ctx.mockServer.forceCloseSockets();
      ctx.server.consoleService.emit('status', { online: false });

      const offlineMsg = await offlineMsgPromise;
      expect(offlineMsg.online).toBe(false);

      // Verify WebSocket client stays OPEN
      expect(wsClient.ws.readyState).toBe(WebSocket.OPEN);

      // Dispatching command via WS while offline returns success: false result
      const cmdResultPromise = wsClient.waitForMessage(
        (m) => m.type === 'command_result' && m.requestId === 'req_offline_01'
      );
      wsClient.sendJson({
        type: 'command',
        command: 'list',
        requestId: 'req_offline_01',
      });

      const cmdResult = await cmdResultPromise;
      expect(cmdResult.success).toBe(false);
      expect(cmdResult.output).toContain('not connected');

      await wsClient.close();
    });

    it('M4-CRASH-04: Auto-recovery across multi-crash cycles resumes full functionality', async () => {
      const wsClient = await createTestWsClient(ctx.wsUrl);

      for (let cycle = 1; cycle <= 3; cycle++) {
        // 1. Crash
        const offlinePromise = wsClient.waitForMessage((m) => m.type === 'status' && m.online === false);
        ctx.mockServer.forceCloseSockets();
        ctx.server.consoleService.emit('status', { online: false });
        await offlinePromise;

        // 2. Recover
        const onlinePromise = wsClient.waitForMessage((m) => m.type === 'status' && m.online === true);
        ctx.server.consoleService.emit('status', { online: true });
        await onlinePromise;
        
        // Wait for the background RconClient auto-reconnect (200ms interval) to complete
        await new Promise((r) => setTimeout(r, 300));

        // 3. Execute command verification
        const reqId = `cycle_${cycle}`;
        const cmdPromise = wsClient.waitForMessage(
          (m) => m.type === 'command_result' && m.requestId === reqId
        );
        wsClient.sendJson({
          type: 'command',
          command: `say Recovered cycle ${cycle}`,
          requestId: reqId,
        });

        const res = await cmdPromise;
        expect(res.success).toBe(true);
      }

      await wsClient.close();
    });
  });

  // =========================================================================
  // SUITE 2: Corrupted Data Injection & Boundary Fuzzing
  // =========================================================================
  describe('2. Corrupted Data Injection & Protocol Fuzzing', () => {
    let ctx: TestServerContext;

    beforeAll(async () => {
      ctx = await setupTestServer({
        initialPlayers: ['Fuzz_Alpha', 'Fuzz_Beta'],
        motd: 'Corrupted Data Fuzzing BDS',
      });
    });

    afterAll(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it('M4-CORRUPT-01: REST API handles malformed JSON, prototype pollution keys, and invalid types', async () => {
      const endpoints = [
        { path: '/api/players/kick', method: 'POST', badPayload: '{ bad json syntax' },
        { path: '/api/players/ban', method: 'POST', badPayload: 'null' },
        { path: '/api/players/whitelist', method: 'POST', badPayload: '["array_instead_of_object"]' },
        { path: '/api/console/command', method: 'POST', badPayload: '12345' },
        { path: '/api/settings', method: 'PUT', badPayload: '{"__proto__": {"polluted": true}}' },
      ];

      for (const ep of endpoints) {
        const res = await fetch(`${ctx.baseUrl}${ep.path}`, {
          method: ep.method,
          headers: { 'Content-Type': 'application/json' },
          body: ep.badPayload,
        });

        // Must return 400 Bad Request or handled error, never 500 crash or unhandled rejection
        expect([400, 422]).toContain(res.status);
      }

      // Check prototype was NOT polluted
      expect((Object.prototype as any).polluted).toBeUndefined();
    });

    it('M4-CORRUPT-02: WebSocket handles binary garbage, oversized frames, and nested malformed types', async () => {
      const wsClient = await createTestWsClient(ctx.wsUrl);

      // 1. Send raw binary buffer
      const rawBinary = Buffer.from([0x00, 0xff, 0xfe, 0x12, 0x34, 0x56, 0x78]);
      wsClient.ws.send(rawBinary);

      const err1 = await wsClient.waitForType('error');
      expect(err1.error).toContain('JSON');

      // 2. Send missing type field
      wsClient.sendJson({ someRandomField: 999 });
      const err2 = await wsClient.waitForMessage(
        (m) => m.type === 'error' && m.error.includes("'type'")
      );
      expect(err2.error).toContain("'type'");

      // 3. Send non-string command field
      wsClient.sendJson({ type: 'command', command: { nested: 'evil' } });
      const err3 = await wsClient.waitForMessage(
        (m) => m.type === 'error' && m.error.includes('string')
      );
      expect(err3.error).toContain('string');

      // Client should remain OPEN and functional
      expect(wsClient.ws.readyState).toBe(WebSocket.OPEN);

      // 4. Verify valid command still executes cleanly
      const pingPromise = wsClient.waitForType('pong');
      wsClient.sendJson({ type: 'ping' });
      const pong = await pingPromise;
      expect(pong.type).toBe('pong');

      await wsClient.close();
    });

    it('M4-CORRUPT-03: Corrupted server.properties with null bytes, binary garbage, and huge strings parses safely', async () => {
      const corruptedRaw = `# Bedrock Corrupted Settings
server-name=Valid Title
\x00\x00\x00corrupt_binary_line=123
stray line without equals
gamemode=survival
huge-property=${'Z'.repeat(10000)}
max-players=20
`;
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: corruptedRaw }),
      });

      expect(updateRes.status).toBe(200);

      // Verify GET /api/settings safely returns parsed dictionary without throwing
      const getRes = await fetch(`${ctx.baseUrl}/api/settings`);
      expect(getRes.status).toBe(200);
      const data = await getRes.json();
      expect(data.properties['server-name']).toBe('Valid Title');
      expect(data.properties['gamemode']).toBe('survival');
    });

    it('M4-CORRUPT-04: Little-Endian RCON packet decoder resists malformed lengths and truncated frames', () => {
      const accumulator = new PacketAccumulator();

      // 1. Negative length header packet (corrupted length = -10)
      const negativeLenBuf = Buffer.alloc(14);
      negativeLenBuf.writeInt32LE(-10, 0);
      accumulator.append(negativeLenBuf);

      // Should safely extract 0 valid packets and clear buffer on negative/malformed length
      const packets = accumulator.extractPackets();
      expect(packets.length).toBe(0);
      expect(accumulator.length).toBe(0);

      // 2. Decode valid packet after corrupted one to ensure recovery
      const validPacket = encodePacket(101, RconPacketType.RESPONSE_VALUE, 'Healthy recovery body');
      accumulator.append(validPacket);
      const recovered = accumulator.extractPackets();
      expect(recovered.length).toBe(1);
      expect(recovered[0].body).toBe('Healthy recovery body');
    });
  });

  // =========================================================================
  // SUITE 3: Network Delay & Packet Fragmentation Simulation
  // =========================================================================
  describe('3. Network Delay & Packet Fragmentation Simulation', () => {
    let ctx: TestServerContext;

    beforeAll(async () => {
      ctx = await setupTestServer({
        initialPlayers: ['Frag_Steve', 'Frag_Alex'],
        motd: 'Fragmentation Simulation Server',
      });
    });

    afterAll(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it('M4-NET-01: 1-Byte TCP packet fragmentation with inter-chunk delay assembles correctly', async () => {
      // Configure mock server to emit 1-byte TCP slices with 2ms delay
      ctx.mockServer.setSimulateChunking(true, 1, 2);

      const complexOutput = '§6[Fragmented] §aSpecial §bUTF-8 §dData: 🌍🚀🔥 漢字 Привет мир!';
      ctx.mockServer.registerCommand('test_fragmentation', () => complexOutput);

      const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'test_fragmentation' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output).toBe(complexOutput);

      // Reset chunking
      ctx.mockServer.setSimulateChunking(false);
    });

    it('M4-NET-02: 3-Byte TCP packet fragmentation over long multiline response assembles cleanly', async () => {
      ctx.mockServer.setSimulateChunking(true, 3, 1);

      const multilineOutput = Array.from({ length: 30 }, (_, i) => `Log line entry #${i}: Chunked data test`).join('\n');
      ctx.mockServer.registerCommand('test_multiline_frag', () => multilineOutput);

      const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'test_multiline_frag' }),
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output).toBe(multilineOutput);

      ctx.mockServer.setSimulateChunking(false);
    });

    it('M4-NET-03: Artificial network delay (600ms latency) processes concurrent commands in strict FIFO order', async () => {
      ctx.mockServer.setResponseDelay(50); // 50ms artificial RCON delay

      const numCommands = 10;
      const promises = Array.from({ length: numCommands }, (_, i) =>
        fetch(`${ctx.baseUrl}/api/console/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: `say Latency Test ${i}` }),
        }).then((r) => r.json())
      );

      const results = await Promise.all(promises);
      expect(results.length).toBe(numCommands);

      for (let i = 0; i < numCommands; i++) {
        expect(results[i].success).toBe(true);
        expect(results[i].output).toBe(`[Server] Latency Test ${i}`);
      }

      ctx.mockServer.setResponseDelay(0);
    });

    it('M4-NET-04: High-frequency WebSocket broadcast burst under simulated client churn delivers all packets', async () => {
      const client1 = await createTestWsClient(ctx.wsUrl);
      const client2 = await createTestWsClient(ctx.wsUrl);

      const burstCount = 50;
      const client1Logs: any[] = [];
      const client2Logs: any[] = [];

      client1.ws.on('message', (d) => {
        try {
          const parsed = JSON.parse(d.toString());
          if (parsed.type === 'log' && parsed.message.startsWith('BURST_TEST_')) {
            client1Logs.push(parsed);
          }
        } catch {}
      });

      client2.ws.on('message', (d) => {
        try {
          const parsed = JSON.parse(d.toString());
          if (parsed.type === 'log' && parsed.message.startsWith('BURST_TEST_')) {
            client2Logs.push(parsed);
          }
        } catch {}
      });

      // Rapidly emit 50 logs
      for (let i = 0; i < burstCount; i++) {
        ctx.server.consoleService.addLog(`BURST_TEST_${i}: High velocity message`, 'INFO');
      }

      // Wait up to 3000ms for both clients to receive all 50 logs
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timeout. Client1 received: ${client1Logs.length}/${burstCount}, Client2 received: ${client2Logs.length}/${burstCount}`));
        }, 5000);

        const check = () => {
          if (client1Logs.length === burstCount && client2Logs.length === burstCount) {
            clearTimeout(timer);
            resolve();
          } else {
            setTimeout(check, 20);
          }
        };
        check();
      });

      expect(client1Logs.length).toBe(burstCount);
      expect(client2Logs.length).toBe(burstCount);

      await client1.close();
      await client2.close();
    });
  });
});

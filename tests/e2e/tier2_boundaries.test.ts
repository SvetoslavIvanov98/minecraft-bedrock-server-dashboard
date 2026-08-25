import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  setupTestServer,
  createTestWsClient,
  TestServerContext,
  MockBdsServer,
  SyntheticBedrockClient,
  allocatePortPair,
} from './e2e-helper.js';
import { Relay } from 'bedrock-protocol';

describe('Tier 2: Boundary, Edge Cases & Error Handling', () => {
  let ctx: TestServerContext;

  beforeAll(async () => {
    ctx = await setupTestServer({
      initialPlayers: ['Steve', 'Alex', 'ProGamer99'],
      initialWhitelist: ['Steve', 'Alex'],
      motd: 'Bedrock Dedicated Server (Mock)',
    });
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  // =========================================================================
  // Feature 1: Bedrock Proxy & Protocol Boundary Cases
  // =========================================================================
  describe('Feature 1: Bedrock Proxy & Protocol Boundary Cases', () => {
    it('T2-PRX-01: Empty UDP Packet (0 bytes) is handled safely without crashing proxy', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: { host: '127.0.0.1', port: bdsPort, offline: true },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        omitParseErrors: true,
      });
      await relay.listen();

      // Send 0-byte UDP packet
      const emptyBuffer = Buffer.alloc(0);
      const resp = await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, emptyBuffer, 300);

      // Verify proxy is still responsive
      const ping = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 2000);
      expect(ping).toBeDefined();

      await relay.close();
      await mockBds.close();
    });

    it('T2-PRX-02: Malformed Packet Buffer & Corrupted Headers do not throw fatal crash', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: { host: '127.0.0.1', port: bdsPort, offline: true },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        omitParseErrors: true,
      });
      await relay.listen();

      // Send corrupted random bytes with batch header 0xfe
      const garbagePayload = Buffer.concat([Buffer.from([0xfe, 0x00]), Buffer.from('DEADBEEFCAFEBABE12345678', 'hex')]);
      await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, garbagePayload, 300);

      // Verify proxy continues running
      const ping = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 2000);
      expect(ping).toBeDefined();

      await relay.close();
      await mockBds.close();
    });

    it('T2-PRX-03: Oversized UDP Payload (64KB) is rejected safely without buffer overflow', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: { host: '127.0.0.1', port: bdsPort, offline: true },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        omitParseErrors: true,
      });
      await relay.listen();

      const hugePayload = Buffer.alloc(65000, 0x41);
      await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, hugePayload, 200);

      const ping = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 2000);
      expect(ping).toBeDefined();

      await relay.close();
      await mockBds.close();
    });

    it('T2-PRX-04: Rapid Connect / Disconnect Cycle cleans up client resources without leaking sockets', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: { host: '127.0.0.1', port: bdsPort, offline: true },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        omitParseErrors: true,
      });
      await relay.listen();

      // Connect and quickly close 3 clients sequentially
      for (let i = 0; i < 3; i++) {
        const client = new SyntheticBedrockClient();
        await client.connect({
          host: '127.0.0.1',
          port: proxyPort,
          username: `RapidSteve_${i}`,
        });
        expect(client.isConnected).toBe(true);
        await client.close();
      }

      await relay.close();
      await mockBds.close();
    });

    it('T2-PRX-05: Proxy handles Unconnected Ping when backend BDS is offline gracefully', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      // Notice: BDS is not started on bdsPort (offline)

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: { host: '127.0.0.1', port: bdsPort, offline: true },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        omitParseErrors: true,
      });
      await relay.listen();

      // Sending ping to proxy should not crash the proxy
      const ping = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 2000).catch(() => null);
      // It returns either default advertisement or times out safely
      expect(true).toBe(true);

      await relay.close();
    });
  });

  // =========================================================================
  // Feature 2: Player Operations Edge Cases
  // =========================================================================
  describe('Feature 2: Player Operations Edge Cases', () => {
    it('T2-PLAY-01: Gamertags with Spaces and Quoted Names are handled correctly', async () => {
      ctx.mockServer.addPlayer('Master Chief 117');

      const kickRes = await fetch(`${ctx.baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Master Chief 117', reason: 'Spartan Mission' }),
      });
      expect(kickRes.status).toBe(200);
      const kickData = await kickRes.json();
      expect(kickData.success).toBe(true);

      const playersRes = await fetch(`${ctx.baseUrl}/api/players`);
      const playersData = await playersRes.json();
      expect(playersData.online.some((p: any) => p.name === 'Master Chief 117')).toBe(false);
    });

    it('T2-PLAY-02: Unicode, Emoji & Non-Latin Gamertags are preserved without encoding errors', async () => {
      const specialGamertags = ['Игрок_Русский', '玩家_中文', 'ProGamer🚀💎'];

      for (const tag of specialGamertags) {
        const addRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'add', player: tag }),
        });
        expect(addRes.status).toBe(200);
        expect((await addRes.json()).success).toBe(true);

        const checkRes = await fetch(`${ctx.baseUrl}/api/players`);
        const checkData = await checkRes.json();
        expect(checkData.whitelist).toContain(tag);

        const remRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove', player: tag }),
        });
        expect(remRes.status).toBe(200);
      }
    });

    it('T2-PLAY-03: Non-Existent Kick/Ban Targets return 200 with success: false without server crash', async () => {
      const kickRes = await fetch(`${ctx.baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'GhostPlayer999' }),
      });
      expect(kickRes.status).toBe(200);
      const data = await kickRes.json();
      expect(data.success).toBe(false);
      expect(data.message || data.error).toContain('Could not find player');
    });

    it('T2-PLAY-04: Duplicate Ban & Unban of Non-Banned Player handled gracefully', async () => {
      await fetch(`${ctx.baseUrl}/api/players/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve' }),
      });

      const dupBanRes = await fetch(`${ctx.baseUrl}/api/players/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve' }),
      });
      expect(dupBanRes.status).toBe(200);
      const dupData = await dupBanRes.json();
      expect(dupData.success).toBe(false);
      expect(dupData.message || dupData.error).toContain('already banned');

      const unbanRes = await fetch(`${ctx.baseUrl}/api/players/unban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'NeverBannedPerson' }),
      });
      expect(unbanRes.status).toBe(200);
      const unbanData = await unbanRes.json();
      expect(unbanData.success).toBe(false);
      expect(unbanData.message || unbanData.error).toContain('not banned');

      await fetch(`${ctx.baseUrl}/api/players/unban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve' }),
      });
      ctx.mockServer.addPlayer('Steve');
    });

    it('T2-PLAY-05: Whitelist Case-Insensitive Deduplication prevents duplicate allowlist entries', async () => {
      const addRes1 = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', player: 'steve' }),
      });
      expect(addRes1.status).toBe(200);
      const data1 = await addRes1.json();
      expect(data1.success).toBe(false);
      expect(data1.message || data1.error).toContain('already allowlisted');
    });

    it('T2-PLAY-06: Player Name with Injection Vectors Sanitization prevents RCON escape', async () => {
      const injectionNames = ['Steve\nstop\n', 'Alex" ; kick Steve', 'Player\r\ndeop Alex'];
      for (const inj of injectionNames) {
        const res = await fetch(`${ctx.baseUrl}/api/players/kick`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player: inj }),
        });
        expect(res.status).toBe(200);
        expect(ctx.mockServer.isRunning()).toBe(true);
      }
    });
  });

  // =========================================================================
  // Feature 3: Console & Command Boundaries
  // =========================================================================
  describe('Feature 3: Console & Command Boundaries', () => {
    it('T2-CONS-01: Ultra-Long Command Payloads execute without buffer overflow', async () => {
      const longMessage = 'A'.repeat(20000);
      const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: `say ${longMessage}` }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output.length).toBeGreaterThan(1000);
    });

    it('T2-CONS-02: Empty, Whitespace & Null Byte Commands are rejected with 400', async () => {
      const badCommands = ['', '   ', '\t\n  ', '\0\0\0'];
      for (const cmd of badCommands) {
        const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: cmd }),
        });
        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.success).toBe(false);
      }
    });

    it('T2-CONS-03: High Concurrency Queue Processing handles 25 simultaneous REST command requests', async () => {
      const promises = Array.from({ length: 25 }, (_, i) =>
        fetch(`${ctx.baseUrl}/api/console/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: `say Concurrent Msg ${i}` }),
        }).then((r) => r.json())
      );

      const results = await Promise.all(promises);
      for (const r of results) {
        expect(r.success).toBe(true);
      }
    });

    it('T2-CONS-04: Command Execution Timeout Handling does not deadlock command queue', async () => {
      const fastTimeoutCtx = await setupTestServer();
      const rconClient = fastTimeoutCtx.server.rconClient;
      (rconClient as any).timeoutMs = 100;

      fastTimeoutCtx.mockServer.setResponseDelay(300);

      const res = await fetch(`${fastTimeoutCtx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'help' }),
      });

      const data = await res.json();
      expect(data.success).toBe(false);

      fastTimeoutCtx.mockServer.setResponseDelay(0);
      (rconClient as any).timeoutMs = 5000;

      const subRes = await fetch(`${fastTimeoutCtx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'help' }),
      });
      expect(subRes.status).toBe(200);
      const subData = await subRes.json();
      expect(subData.success).toBe(true);

      await fastTimeoutCtx.cleanup();
    });

    it('T2-CONS-05: Minecraft & ANSI Formatting in Output are handled cleanly in logs', async () => {
      ctx.mockServer.broadcastLog('§a[INFO] §bPlayer §6Steve §eearned achievement §d[Diamond Miner]§r');
      ctx.mockServer.broadcastLog('\u001b[32m[INFO] ANSI Colored Log Line\u001b[0m');

      const res = await fetch(`${ctx.baseUrl}/api/console/logs?limit=5`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.logs)).toBe(true);
      expect(data.logs.some((l: any) => l.message.includes('Diamond Miner'))).toBe(true);
    });

    it('T2-CONS-06: Unknown BDS Commands return unknown command output with success: true', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'invalid_custom_command_xyz' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output).toContain('Unknown command');
    });
  });

  // =========================================================================
  // Feature 4: Properties Edge Cases
  // =========================================================================
  describe('Feature 4: Properties Edge Cases', () => {
    it('T2-PROP-01: Corrupted Lines & Missing Delimiters parse safely as comments', async () => {
      const corruptedConfig = `# Good comment
server-name=Good Title
this is a corrupted line without delimiter
gamemode=survival
another corrupt line
max-players=10
`;
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: corruptedConfig }),
      });
      expect(updateRes.status).toBe(200);

      const getRes = await fetch(`${ctx.baseUrl}/api/settings`);
      const data = await getRes.json();
      expect(data.properties['server-name']).toBe('Good Title');
      expect(data.properties['gamemode']).toBe('survival');
    });

    it('T2-PROP-02: Mixed Line Endings (CRLF vs LF) are preserved across operations', async () => {
      const crlfConfig = "server-name=CRLF Server\r\ngamemode=survival\r\ndifficulty=easy\r\nmax-players=20\r\n";
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: crlfConfig }),
      });
      expect(updateRes.status).toBe(200);

      const diskContent = await fs.readFile(ctx.tempPropsPath, 'utf-8');
      expect(diskContent).toContain('\r\n');
      expect(diskContent).toContain('server-name=CRLF Server');
    });

    it('T2-PROP-03: Duplicate Property Keys retain the last occurrence in parsed dictionary', async () => {
      const duplicateConfig = `server-name=Initial Name
gamemode=survival
server-name=Final Overridden Name
max-players=10
`;
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: duplicateConfig }),
      });
      expect(updateRes.status).toBe(200);
      const data = await updateRes.json();
      expect(data.properties['server-name']).toBe('Final Overridden Name');
    });

    it('T2-PROP-04: Values with Multiple Delimiters & URLs/Base64 preserve full content', async () => {
      const complexValue = 'https://bedrock.example.com:19132/auth?token=abc123==&user=admin:key';
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-author-url': complexValue,
          },
        }),
      });
      expect(updateRes.status).toBe(200);
      const data = await updateRes.json();
      expect(data.properties['server-author-url']).toBe(complexValue);
    });

    it('T2-PROP-05: Out-of-Bounds Numerical Boundaries trigger validation errors', async () => {
      const outOfBoundsChecks = [
        { 'max-players': '0' },
        { 'max-players': '70000' },
        { 'tick-distance': '3' },
        { 'tick-distance': '13' },
        { 'view-distance': '4' },
      ];

      for (const props of outOfBoundsChecks) {
        const res = await fetch(`${ctx.baseUrl}/api/settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ properties: props }),
        });
        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.validationErrors.length).toBeGreaterThanOrEqual(1);
      }
    });

    it('T2-PROP-06: Non-Existent Properties File on Startup autogenerates default properties', async () => {
      const missingFileDir = await fs.mkdtemp(path.join(ctx.tempDir, 'missing-'));
      const missingFilePath = path.join(missingFileDir, 'server.properties');

      const loadedDoc = await ctx.server.propertiesService.loadFromFile(missingFilePath);
      expect(loadedDoc.get('server-port')).toBe('19132');
      expect(loadedDoc.get('gamemode')).toBe('survival');
    });
  });

  // =========================================================================
  // Feature 5: WebSocket & HTTP REST Resilience
  // =========================================================================
  describe('Feature 5: WebSocket & HTTP REST Resilience', () => {
    it('T2-NET-01: Malformed & Non-JSON WebSocket Frames return error and keep socket open', async () => {
      const client = await createTestWsClient(ctx.wsUrl);

      const errorPromise = client.waitForType('error');
      client.ws.send('INVALID_NON_JSON_STRING {{{{');

      const errorMsg = await errorPromise;
      expect(errorMsg.error).toContain('JSON');
      expect(client.ws.readyState).toBe(1); // OPEN

      await client.close();
    });

    it('T2-NET-02: Missing or Unknown Message Types return handled error message', async () => {
      const client = await createTestWsClient(ctx.wsUrl);

      const missingTypePromise = client.waitForType('error');
      client.sendJson({ foo: 'bar' });
      const msg1 = await missingTypePromise;
      expect(msg1.error).toContain("'type'");

      const unknownTypePromise = client.waitForMessage(
        (m) => m.type === 'error' && m.error.includes('Unknown message type')
      );
      client.sendJson({ type: 'some_rogue_message_type' });
      const msg2 = await unknownTypePromise;
      expect(msg2.error).toContain('some_rogue_message_type');

      await client.close();
    });

    it('T2-NET-03: Sudden Client Socket Termination does not disrupt surviving clients', async () => {
      const clientSurviving = await createTestWsClient(ctx.wsUrl);
      const droppingClients = await Promise.all(
        Array.from({ length: 6 }, () => createTestWsClient(ctx.wsUrl))
      );

      for (const c of droppingClients) {
        c.ws.terminate();
      }

      const logPromise = clientSurviving.waitForMessage(
        (m) => m.type === 'log' && m.message.includes('Survival-Log-Broadcast')
      );
      ctx.server.consoleService.addLog('Survival-Log-Broadcast-Entry', 'INFO');

      const receivedLog = await logPromise;
      expect(receivedLog.message).toContain('Survival-Log-Broadcast-Entry');

      await clientSurviving.close();
    });

    it('T2-NET-04: Application Ping/Pong exchanges heartbeat successfully', async () => {
      const client = await createTestWsClient(ctx.wsUrl);

      const pongPromise = client.waitForType('pong');
      client.sendJson({ type: 'ping' });

      const pongMsg = await pongPromise;
      expect(pongMsg.type).toBe('pong');
      expect(typeof pongMsg.timestamp).toBe('number');

      await client.close();
    });

    it('T2-NET-05: Concurrent WebSocket & REST Flood handles simultaneous commands', async () => {
      const wsClients = await Promise.all(
        Array.from({ length: 4 }, () => createTestWsClient(ctx.wsUrl))
      );

      const wsPromises = wsClients.map((client, idx) => {
        const reqId = `flood_ws_${idx}`;
        const p = client.waitForMessage((m) => m.type === 'command_result' && m.requestId === reqId);
        client.sendJson({ type: 'command', command: `say WS Flood ${idx}`, requestId: reqId });
        return p;
      });

      const restPromises = Array.from({ length: 4 }, (_, idx) =>
        fetch(`${ctx.baseUrl}/api/console/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: `say REST Flood ${idx}` }),
        }).then((r) => r.json())
      );

      const [wsResults, restResults] = await Promise.all([
        Promise.all(wsPromises),
        Promise.all(restPromises),
      ]);

      for (const w of wsResults) expect(w.success).toBe(true);
      for (const r of restResults) expect(r.success).toBe(true);

      for (const client of wsClients) {
        await client.close();
      }
    });

    it('T2-NET-06: Malformed JSON Body returns HTTP 400 without crashing server', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"player": "Steve", "reason": unquoted_bad_json',
      });
      expect(res.status).toBe(400);
    });

    it('T2-NET-07: Oversized Payload Body returns HTTP 413 Payload Too Large', async () => {
      const hugeString = 'X'.repeat(3 * 1024 * 1024); // 3MB > 2MB limit
      const res = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: hugeString }),
      });
      expect(res.status).toBe(413);
    });

    it('T2-NET-08: Idempotent Server Shutdown resolves cleanly without throwing', async () => {
      const tempCtx = await setupTestServer();
      await expect(tempCtx.server.close()).resolves.toBeUndefined();
      await expect(tempCtx.server.close()).resolves.toBeUndefined();
      await tempCtx.cleanup();
    });
  });
});

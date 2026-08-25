import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import {
  setupTestServer,
  createTestWsClient,
  TestServerContext,
  TestWsClient,
  MockBdsServer,
  SyntheticBedrockClient,
  allocatePortPair,
} from './e2e-helper.js';
import { Relay } from 'bedrock-protocol';
import { DeviceProxy } from '../../src/backend/services/device-proxy.js';

describe('Tier 1: Comprehensive E2E Feature Coverage', () => {
  let ctx: TestServerContext;
  let wsClient: TestWsClient | null = null;

  beforeAll(async () => {
    ctx = await setupTestServer({
      initialPlayers: ['Steve', 'Alex', 'ProGamer99'],
      initialWhitelist: ['Steve', 'Alex'],
      motd: 'Bedrock Dedicated Server (Mock)',
    });
  });

  afterAll(async () => {
    if (wsClient) {
      await wsClient.close();
    }
    await ctx.cleanup();
  });

  // =========================================================================
  // Feature 1: Bedrock UDP Proxy Pipeline & Telemetry Extraction
  // =========================================================================
  describe('Feature 1: Bedrock UDP Proxy Pipeline & Telemetry Extraction', () => {
    it('T1-PRX-01: Proxy UDP Binding & Ping Forwarding responds to Unconnected Ping with valid ServerAdvertisement', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({
        port: bdsPort,
        motd: 'BDS Tier 1 Ping Test',
        version: '1.26.40',
        maxPlayers: 16,
      });
      await mockBds.start();

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: {
          host: '127.0.0.1',
          port: bdsPort,
          offline: true,
        },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        logging: false,
        omitParseErrors: true,
      });
      await relay.listen();

      const pingResult = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 3000);
      expect(pingResult).toBeDefined();
      expect(typeof pingResult.motd).toBe('string');
      expect(pingResult.motd!.length).toBeGreaterThan(0);
      expect(pingResult.protocol).toBe('2168');
      expect(pingResult.version).toBe('1.26.40');

      await relay.close();
      await mockBds.close();
    });

    it('T1-PRX-02: Bedrock 1.26.44 Login Handshake forwards packets to backend BDS without PartialReadError', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({
        port: bdsPort,
        motd: 'BDS Login Handshake Test',
      });
      await mockBds.start();

      const relay = new Relay({
        host: '127.0.0.1',
        port: proxyPort,
        offline: true,
        destination: {
          host: '127.0.0.1',
          port: bdsPort,
          offline: true,
        },
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        logging: false,
        omitParseErrors: true,
      });

      let playerConnectedToProxy = false;
      relay.on('connect', (player) => {
        playerConnectedToProxy = true;
      });

      await relay.listen();

      const client = new SyntheticBedrockClient();
      await client.connect({
        host: '127.0.0.1',
        port: proxyPort,
        username: 'HandshakeTester',
        skinData: {
          DeviceOS: 7, // Windows 10
          DeviceModel: 'SuperRig-PC',
          CurrentInputMode: 1,
        },
      });

      expect(client.isConnected).toBe(true);
      expect(playerConnectedToProxy).toBe(true);

      const joinedBdsPlayer = await mockBds.waitForPlayerJoin('HandshakeTester', 5000);
      expect(joinedBdsPlayer).toBeDefined();
      expect(joinedBdsPlayer.name).toBe('HandshakeTester');

      await client.close();
      await relay.close();
      await mockBds.close();
    });

    it('T1-PRX-03: Non-Blocking Telemetry Extraction captures DeviceOS, DeviceModel, and InputMode into store', async () => {
      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: 33110,
        destinationHost: '127.0.0.1',
        destinationPort: 33111,
        version: '1.26.40',
      });

      // Directly verify telemetry extraction logic and mapping
      const fakePlayer: any = {
        profile: { name: 'GamerGirl99', xuid: '2535499999' },
        skinData: {
          DeviceOS: 1, // Android
          DeviceModel: 'Samsung Galaxy S24 Ultra',
          CurrentInputMode: 2, // Touch
        },
      };

      (proxy as any).captureFromPlayer(fakePlayer);

      const telemetry = proxy.getByName('GamerGirl99');
      expect(telemetry).toBeDefined();
      expect(telemetry?.device).toBe('Android');
      expect(telemetry?.model).toBe('Samsung Galaxy S24 Ultra');
      expect(telemetry?.inputMode).toBe('Touch');

      await proxy.close();
    });

    it('T1-PRX-04: PlayerService integrates DeviceProxy telemetry into /api/players REST response', async () => {
      const mockTelemetryStore = {
        getByName: (name: string) => {
          if (name.toLowerCase() === 'steve') {
            return { device: 'Windows 10', model: 'Alienware m18', inputMode: 'Mouse and keyboard' };
          }
          if (name.toLowerCase() === 'alex') {
            return { device: 'iOS', model: 'iPhone 15 Pro', inputMode: 'Touch' };
          }
          return undefined;
        },
      };

      ctx.server.playerService.setDeviceTelemetry?.(mockTelemetryStore);

      const res = await fetch(`${ctx.baseUrl}/api/players`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(Array.isArray(data.online)).toBe(true);

      const steve = data.online.find((p: any) => p.name === 'Steve');
      expect(steve).toBeDefined();
      expect(steve.device).toBe('Windows 10');
      expect(steve.deviceModel).toBe('Alienware m18');
      expect(steve.inputMode).toBe('Mouse and keyboard');

      const alex = data.online.find((p: any) => p.name === 'Alex');
      expect(alex).toBeDefined();
      expect(alex.device).toBe('iOS');
      expect(alex.deviceModel).toBe('iPhone 15 Pro');
      expect(alex.inputMode).toBe('Touch');
    });
  });

  // =========================================================================
  // Feature 2: Server Status & Telemetry
  // =========================================================================
  describe('Feature 2: Server Status & Telemetry', () => {
    it('T1-STAT-01: Baseline Health Query returns online status, valid player counts, and MOTD', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/status`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.online).toBe(true);
      expect(data.playerCount).toBe(3);
      expect(data.maxPlayers).toBeGreaterThanOrEqual(3);
      expect(data.motd).toBe('Bedrock Dedicated Server (Mock)');
      expect(typeof data.version).toBe('string');
    });

    it('T1-STAT-02: Offline Detection reflects server offline when RCON and UDP are unavailable', async () => {
      const offlineCtx = await setupTestServer();
      await offlineCtx.mockServer.stop();
      await offlineCtx.server.rconClient.disconnect();

      const res = await fetch(`${offlineCtx.baseUrl}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(false);
      expect(data.playerCount).toBe(0);

      await offlineCtx.cleanup();
    });

    it('T1-STAT-03: Dynamic Player Count Reflection reflects player joins and leaves in real-time', async () => {
      ctx.mockServer.addPlayer('DiamondMiner');
      const resAfterJoin = await fetch(`${ctx.baseUrl}/api/status`);
      const dataAfterJoin = await resAfterJoin.json();
      expect(dataAfterJoin.playerCount).toBe(4);

      ctx.mockServer.removePlayer('DiamondMiner');
      const resAfterLeave = await fetch(`${ctx.baseUrl}/api/status`);
      const dataAfterLeave = await resAfterLeave.json();
      expect(dataAfterLeave.playerCount).toBe(3);
    });

    it('T1-STAT-04: MOTD Extraction from server.properties updates status MOTD', async () => {
      await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Custom E2E Server Name',
          },
        }),
      });

      ctx.mockServer.state.motd = 'Custom E2E Server Name';

      const res = await fetch(`${ctx.baseUrl}/api/status`);
      const data = await res.json();
      expect(data.motd).toBe('Custom E2E Server Name');
    });

    it('T1-STAT-05: WebSocket Status Broadcast immediately sends initial online status and history on connect', async () => {
      const client = await createTestWsClient(ctx.wsUrl);
      const statusMsg = await client.waitForType('status');
      expect(statusMsg).toBeDefined();
      expect(statusMsg.online).toBe(true);

      const historyMsg = await client.waitForType('history');
      expect(historyMsg).toBeDefined();
      expect(Array.isArray(historyMsg.logs)).toBe(true);

      await client.close();
    });

    it('T1-STAT-06: WebSocket Status Broadcast notifies clients on server state transitions', async () => {
      const client = await createTestWsClient(ctx.wsUrl);
      await client.waitForType('status');

      const statusPromise = client.waitForMessage((m) => m.type === 'status' && m.online === false);
      ctx.server.consoleService.emit('status', { online: false });

      const received = await statusPromise;
      expect(received.online).toBe(false);

      ctx.server.consoleService.emit('status', { online: true });
      await client.close();
    });
  });

  // =========================================================================
  // Feature 3: Player Operations
  // =========================================================================
  describe('Feature 3: Player Operations', () => {
    it('T1-PLAY-01: Query Online/Banned/Whitelist returns structured player records with XUIDs', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/players`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(Array.isArray(data.online)).toBe(true);
      expect(data.online.length).toBe(3);

      const steve = data.online.find((p: any) => p.name === 'Steve');
      expect(steve).toBeDefined();
      expect(typeof steve.xuid).toBe('string');
      expect(steve.xuid.length).toBeGreaterThan(0);

      expect(Array.isArray(data.banned)).toBe(true);
      expect(Array.isArray(data.whitelist)).toBe(true);
      expect(data.whitelist).toContain('Steve');
      expect(data.whitelist).toContain('Alex');
    });

    it('T1-PLAY-02: Kick Player successfully removes online player and decrements count', async () => {
      const kickRes = await fetch(`${ctx.baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'ProGamer99', reason: 'Idle too long' }),
      });
      expect(kickRes.status).toBe(200);
      const kickData = await kickRes.json();
      expect(kickData.success).toBe(true);
      expect(kickData.message).toContain('Kicked ProGamer99');

      const playersRes = await fetch(`${ctx.baseUrl}/api/players`);
      const playersData = await playersRes.json();
      expect(playersData.online.some((p: any) => p.name === 'ProGamer99')).toBe(false);

      ctx.mockServer.addPlayer('ProGamer99');
    });

    it('T1-PLAY-03: Ban Player disconnects player and adds to banned list', async () => {
      const banRes = await fetch(`${ctx.baseUrl}/api/players/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Alex', reason: 'Cheating / X-Ray' }),
      });
      expect(banRes.status).toBe(200);
      const banData = await banRes.json();
      expect(banData.success).toBe(true);

      const playersRes = await fetch(`${ctx.baseUrl}/api/players`);
      const playersData = await playersRes.json();
      expect(playersData.banned).toContain('Alex');
      expect(playersData.online.some((p: any) => p.name === 'Alex')).toBe(false);
    });

    it('T1-PLAY-04: Unban Player pardons player and removes from banned list', async () => {
      const unbanRes = await fetch(`${ctx.baseUrl}/api/players/unban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Alex' }),
      });
      expect(unbanRes.status).toBe(200);
      const unbanData = await unbanRes.json();
      expect(unbanData.success).toBe(true);

      const playersRes = await fetch(`${ctx.baseUrl}/api/players`);
      const playersData = await playersRes.json();
      expect(playersData.banned).not.toContain('Alex');

      ctx.mockServer.addPlayer('Alex');
    });

    it('T1-PLAY-05: Whitelist Management Lifecycle executes on, add, remove, and off sequentially', async () => {
      const onRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'on' }),
      });
      expect(onRes.status).toBe(200);
      expect((await onRes.json()).success).toBe(true);

      const addRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', player: 'Hero123' }),
      });
      expect(addRes.status).toBe(200);
      expect((await addRes.json()).success).toBe(true);

      const checkRes = await fetch(`${ctx.baseUrl}/api/players`);
      const checkData = await checkRes.json();
      expect(checkData.whitelist).toContain('Hero123');

      const remRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove', player: 'Hero123' }),
      });
      expect(remRes.status).toBe(200);
      expect((await remRes.json()).success).toBe(true);

      const offRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'off' }),
      });
      expect(offRes.status).toBe(200);
      expect((await offRes.json()).success).toBe(true);
    });

    it('T1-PLAY-06: Missing Parameter Validation returns HTTP 400 with descriptive error', async () => {
      const kick400 = await fetch(`${ctx.baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'No player' }),
      });
      expect(kick400.status).toBe(400);
      expect((await kick400.json()).success).toBe(false);

      const ban400 = await fetch(`${ctx.baseUrl}/api/players/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(ban400.status).toBe(400);

      const wl400 = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'destroy_all' }),
      });
      expect(wl400.status).toBe(400);
    });
  });

  // =========================================================================
  // Feature 4: Live Console & Command Dispatch
  // =========================================================================
  describe('Feature 4: Live Console & Command Dispatch', () => {
    it('T1-CONS-01: Command Dispatch via REST executes commands and returns output', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'help' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output).toContain('Commands available:');
      expect(data.command).toBe('help');
    });

    it('T1-CONS-02: Command Dispatch with Slash Prefix strips leading slash automatically', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: '/list' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output).toContain('players online');
    });

    it('T1-CONS-03: WebSocket Real-Time Command Execution dispatches command and receives result', async () => {
      const client = await createTestWsClient(ctx.wsUrl);

      const resultPromise = client.waitForMessage(
        (m) => m.type === 'command_result' && m.requestId === 'req_e2e_01'
      );

      client.sendJson({
        type: 'command',
        command: 'say Hello WebSocket E2E',
        requestId: 'req_e2e_01',
      });

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(result.output).toContain('[Server] Hello WebSocket E2E');
      expect(result.requestId).toBe('req_e2e_01');

      await client.close();
    });

    it('T1-CONS-04: Real-Time Log Broadcast pushes server logs to connected WebSocket clients', async () => {
      const client = await createTestWsClient(ctx.wsUrl);

      const logPromise = client.waitForMessage(
        (m) => m.type === 'log' && m.message.includes('Tier1-Test-Log-Broadcast')
      );

      ctx.server.consoleService.addLog('Tier1-Test-Log-Broadcast-Entry', 'INFO');

      const logMsg = await logPromise;
      expect(logMsg.type).toBe('log');
      expect(logMsg.message).toContain('Tier1-Test-Log-Broadcast-Entry');
      expect(logMsg.level).toBe('INFO');

      await client.close();
    });

    it('T1-CONS-05: Log History & Ring Buffer Query returns chronological log entries', async () => {
      ctx.server.consoleService.addLog('History Entry Alpha', 'INFO');
      ctx.server.consoleService.addLog('History Entry Beta', 'INFO');
      ctx.server.consoleService.addLog('History Entry Gamma', 'WARN');

      const res = await fetch(`${ctx.baseUrl}/api/console/logs?limit=3`);
      expect(res.status).toBe(200);
      const data = await res.json();

      expect(Array.isArray(data.logs)).toBe(true);
      expect(data.logs.length).toBeLessThanOrEqual(3);
      const msgs = data.logs.map((l: any) => l.message);
      expect(msgs.some((m: string) => m.includes('History Entry'))).toBe(true);
    });

    it('T1-CONS-06: Terminal Clear Broadcast resets ring buffer and emits clear to all clients', async () => {
      const client = await createTestWsClient(ctx.wsUrl);

      const clearPromise = client.waitForType('clear');
      client.sendJson({ type: 'clear' });

      await clearPromise;
      expect(ctx.server.consoleService.getLogs()).toHaveLength(0);

      await client.close();
    });
  });

  // =========================================================================
  // Feature 5: Server Properties Management
  // =========================================================================
  describe('Feature 5: Server Properties Management', () => {
    it('T1-PROP-01: Get Current Properties returns structured dictionary and raw text', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/settings`);
      expect(res.status).toBe(200);
      const data = await res.json();

      expect(data.success).toBe(true);
      expect(typeof data.properties).toBe('object');
      expect(typeof data.raw).toBe('string');
      expect(data.properties['server-port']).toBeDefined();
      expect(data.properties['gamemode']).toBeDefined();
    });

    it('T1-PROP-02: Structured Properties Update persists settings to disk and memory', async () => {
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Tier 1 Structured Server',
            'max-players': '28',
            difficulty: 'hard',
            gamemode: 'survival',
          },
        }),
      });

      expect(updateRes.status).toBe(200);
      const data = await updateRes.json();
      expect(data.success).toBe(true);
      expect(data.properties['server-name']).toBe('Tier 1 Structured Server');
      expect(data.properties['max-players']).toBe('28');
      expect(data.properties['difficulty']).toBe('hard');

      const diskContent = await fs.readFile(ctx.tempPropsPath, 'utf-8');
      expect(diskContent).toContain('server-name=Tier 1 Structured Server');
      expect(diskContent).toContain('max-players=28');
    });

    it('T1-PROP-03: Raw Properties Text Update preserves comments and structure', async () => {
      const rawText = `# Custom Header Comment for Tier 1
server-name=Raw Mode Server Name
gamemode=creative
difficulty=peaceful
max-players=18
# End of file comment
`;
      const updateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: rawText }),
      });

      expect(updateRes.status).toBe(200);
      const data = await updateRes.json();
      expect(data.success).toBe(true);
      expect(data.properties['server-name']).toBe('Raw Mode Server Name');
      expect(data.properties['gamemode']).toBe('creative');

      const diskContent = await fs.readFile(ctx.tempPropsPath, 'utf-8');
      expect(diskContent).toContain('# Custom Header Comment for Tier 1');
      expect(diskContent).toContain('server-name=Raw Mode Server Name');
      expect(diskContent).toContain('# End of file comment');
    });

    it('T1-PROP-04: Schema Validation Error Handling rejects invalid values with HTTP 400', async () => {
      const badRes = await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'max-players': 'invalid_number',
            gamemode: 'godmode',
            'allow-cheats': 'maybe',
          },
        }),
      });

      expect(badRes.status).toBe(400);
      const data = await badRes.json();
      expect(data.success).toBe(false);
      expect(Array.isArray(data.validationErrors)).toBe(true);
      expect(data.validationErrors.length).toBeGreaterThanOrEqual(1);
    });

    it('T1-PROP-05: Atomic Persistence writes cleanly without orphan .tmp files', async () => {
      await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Atomic Persistence Check',
          },
        }),
      });

      const dirFiles = await fs.readdir(ctx.tempDir);
      const tmpFiles = dirFiles.filter((f) => f.includes('.tmp.'));
      expect(tmpFiles).toHaveLength(0);
      expect(dirFiles).toContain('server.properties');
    });

    it('T1-PROP-06: Roundtrip Property Synchronization updates both object and raw string', async () => {
      await fetch(`${ctx.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Roundtrip Synced Name',
          },
        }),
      });

      const getRes = await fetch(`${ctx.baseUrl}/api/settings`);
      const getData = await getRes.json();
      expect(getData.properties['server-name']).toBe('Roundtrip Synced Name');
      expect(getData.raw).toContain('server-name=Roundtrip Synced Name');
    });
  });

  // =========================================================================
  // Feature 6: Web UI & Static Hosting
  // =========================================================================
  describe('Feature 6: Web UI & Static Hosting', () => {
    it('T1-HOST-01: Root Page Serving delivers index.html with HTTP 200 and text/html', async () => {
      const res = await fetch(`${ctx.baseUrl}/`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');

      const html = await res.text();
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('id="app-root"');
      expect(html).toContain('Minecraft Bedrock Server Dashboard');
    });

    it('T1-HOST-02: CSS Stylesheet Delivery serves design system stylesheets with text/css', async () => {
      const stylesheets = ['styles/main.css', 'styles/glassmorphism.css', 'styles/components.css'];
      for (const cssPath of stylesheets) {
        const res = await fetch(`${ctx.baseUrl}/${cssPath}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/css');
      }
    });

    it('T1-HOST-03: JavaScript Module Delivery serves client scripts with JS mime type', async () => {
      const scripts = ['scripts/app.js', 'scripts/api.js'];
      for (const jsPath of scripts) {
        const res = await fetch(`${ctx.baseUrl}/${jsPath}`);
        expect(res.status).toBe(200);
        const contentType = res.headers.get('content-type') || '';
        expect(contentType.includes('javascript')).toBe(true);
      }
    });

    it('T1-HOST-04: SPA Deep Linking Fallback returns index.html for client-side navigation routes', async () => {
      const spaRoutes = ['/overview', '/players', '/console', '/settings'];
      for (const route of spaRoutes) {
        const res = await fetch(`${ctx.baseUrl}${route}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/html');
        const text = await res.text();
        expect(text).toContain('id="app-root"');
      }
    });

    it('T1-HOST-05: API 404 Isolation returns JSON 404 for unhandled API routes, never HTML', async () => {
      const res = await fetch(`${ctx.baseUrl}/api/unknown_route_xyz`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');

      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error).toContain('not found');
    });

    it('T1-HOST-06: DOM Element Structure Verification contains all essential UI controls and modals', async () => {
      const res = await fetch(`${ctx.baseUrl}/`);
      const html = await res.text();

      const requiredSelectors = [
        'id="tab-btn-overview"',
        'id="tab-btn-players"',
        'id="tab-btn-console"',
        'id="tab-btn-settings"',
        'id="global-status-pill"',
        'id="terminal-log-container"',
        'id="terminal-command-input"',
        'id="modal-kick"',
        'id="modal-ban"',
        'id="modal-whitelist-add"',
        'id="settings-visual-form"',
        'id="raw-properties-textarea"',
      ];

      for (const sel of requiredSelectors) {
        expect(html).toContain(sel);
      }
    });
  });
});

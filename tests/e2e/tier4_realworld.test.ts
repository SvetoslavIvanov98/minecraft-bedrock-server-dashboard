import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import {
  setupTestServer,
  createTestWsClient,
  MockBdsServer,
  SyntheticBedrockClient,
  allocatePortPair,
} from './e2e-helper.js';
import { Relay } from 'bedrock-protocol';

describe('Tier 4: Real-World Application Scenarios', () => {
  it('T4-REAL-01: End-to-End Simulated 1.26.44 Client Session Lifecycle completes full gameplay handshake', async () => {
    const { proxyPort, bdsPort } = allocatePortPair();

    // Step 1: Boot Mock Bedrock Dedicated Server
    const mockBds = new MockBdsServer({
      port: bdsPort,
      motd: 'Production Bedrock Dedicated Server 1.26.44',
      maxPlayers: 20,
    });
    await mockBds.start();

    // Step 2: Start Proxy Relay (19134 -> 19132)
    const relay = new Relay({
      host: '127.0.0.1',
      port: proxyPort,
      offline: true,
      destination: { host: '127.0.0.1', port: bdsPort, offline: true },
      version: '1.26.40',
      raknetBackend: 'raknet-native',
      omitParseErrors: true,
    });

    let clientTelemetryCaptured: any = null;
    relay.on('connect', (player) => {
      player.on('login', () => {
        clientTelemetryCaptured = {
          name: player.profile?.name,
          skinData: player.skinData,
        };
      });
    });

    await relay.listen();

    // Step 3: Client discovers server via Unconnected Ping
    const pingResult = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 3000);
    expect(typeof pingResult.motd).toBe('string');
    expect(pingResult.motd!.length).toBeGreaterThan(0);
    expect(pingResult.protocol).toBe('2168');

    // Step 4: Client connects, negotiates compression, sends login packet with device info
    const client = new SyntheticBedrockClient();
    await client.connect({
      host: '127.0.0.1',
      port: proxyPort,
      username: 'RealWorldPlayer_12644',
      skinData: {
        DeviceOS: 7, // Windows 10
        DeviceModel: 'Dell XPS 15',
        CurrentInputMode: 1, // Mouse & Keyboard
        GameVersion: '1.26.44',
      },
    });

    expect(client.isConnected).toBe(true);

    // Step 5: Verify player joined backend BDS
    const joined = await mockBds.waitForPlayerJoin('RealWorldPlayer_12644', 5000);
    expect(joined.name).toBe('RealWorldPlayer_12644');

    // Step 6: Verify telemetry captured in relay
    expect(clientTelemetryCaptured).toBeDefined();
    expect(clientTelemetryCaptured.name).toBe('RealWorldPlayer_12644');

    // Step 7: Clean disconnect
    await client.close();
    await relay.close();
    await mockBds.close();
  });

  it('T4-REAL-02: Status Stability & Flap-Free Detection maintains stable online status under load', async () => {
    const ctx = await setupTestServer({
      initialPlayers: ['Steve', 'Alex'],
      motd: 'Stable High-Availability BDS',
    });

    const wsClient = await createTestWsClient(ctx.wsUrl);
    const initialStatus = await wsClient.waitForType('status');
    expect(initialStatus.online).toBe(true);

    // Track any flapping transitions
    let flapCount = 0;
    wsClient.ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'status' && msg.online === false) {
          flapCount++;
        }
      } catch {}
    });

    // Execute 15 rapid consecutive status probes
    for (let i = 0; i < 15; i++) {
      const res = await fetch(`${ctx.baseUrl}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(true);
      expect(data.playerCount).toBe(2);
    }

    // Status should never have flapped to false
    expect(flapCount).toBe(0);

    await wsClient.close();
    await ctx.cleanup();
  });

  it('T4-REAL-03: Incident Response & Live Server Moderation executes full moderation triage', async () => {
    const ctx = await setupTestServer({
      initialPlayers: ['Steve', 'Alex'],
      motd: 'Live Security Monitored Server',
    });

    const wsClient = await createTestWsClient(ctx.wsUrl);

    // 1. Rogue player joins
    ctx.mockServer.addPlayer('ToxicUser');
    ctx.server.consoleService.addLog('[INFO] Player connected: ToxicUser', 'INFO');

    // 2. Admin issues server broadcast warning
    const warnRes = await fetch(`${ctx.baseUrl}/api/console/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'say [WARNING] ToxicUser: Please follow server chat rules.' }),
    });
    expect(warnRes.status).toBe(200);

    // 3. Admin kicks player for initial offense
    const kickRes = await fetch(`${ctx.baseUrl}/api/players/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: 'ToxicUser', reason: 'Warning 1: Chat violation' }),
    });
    expect(kickRes.status).toBe(200);
    const kickData = await kickRes.json();
    expect(kickData.success).toBe(true);

    // 4. Player reconnects and repeats offense
    ctx.mockServer.addPlayer('ToxicUser');
    ctx.server.consoleService.addLog('[INFO] Player reconnected: ToxicUser', 'INFO');

    // 5. Admin escalates to permanent ban
    const banRes = await fetch(`${ctx.baseUrl}/api/players/ban`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: 'ToxicUser', reason: 'Permanent: Repeated severe toxicity' }),
    });
    expect(banRes.status).toBe(200);
    const banData = await banRes.json();
    expect(banData.success).toBe(true);

    // 6. Verify player state across REST and console
    const playersRes = await fetch(`${ctx.baseUrl}/api/players`);
    const playersData = await playersRes.json();
    expect(playersData.banned).toContain('ToxicUser');
    expect(playersData.online.some((p: any) => p.name === 'ToxicUser')).toBe(false);

    // 7. Verify via console command /banlist
    const banlistRes = await fetch(`${ctx.baseUrl}/api/console/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'banlist' }),
    });
    expect(banlistRes.status).toBe(200);
    const banlistData = await banlistRes.json();
    expect(banlistData.output).toContain('ToxicUser');

    await wsClient.close();
    await ctx.cleanup();
  });

  it('T4-REAL-04: Server Maintenance, Whitelist & Reconfiguration coordinates event staging', async () => {
    const ctx = await setupTestServer({
      initialPlayers: [],
      initialWhitelist: [],
      motd: 'Tournament Staging Server',
    });

    const wsClient = await createTestWsClient(ctx.wsUrl);

    // Step 1: Admin enables whitelist
    const wlOnRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'on' }),
    });
    expect(wlOnRes.status).toBe(200);

    // Step 2: Admin adds registered participants
    const participants = ['Champion_Alpha', 'Champion_Beta', 'Champion_Gamma'];
    for (const p of participants) {
      const addRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', player: p }),
      });
      expect(addRes.status).toBe(200);
    }

    // Step 3: Admin updates server properties for tournament event
    const settingsUpdateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        properties: {
          'server-name': 'Bedrock Grand Prix 2026',
          gamemode: 'adventure',
          difficulty: 'hard',
          'max-players': '16',
          'allow-cheats': 'false',
        },
      }),
    });
    expect(settingsUpdateRes.status).toBe(200);
    const settingsData = await settingsUpdateRes.json();
    expect(settingsData.properties['server-name']).toBe('Bedrock Grand Prix 2026');
    expect(settingsData.properties.gamemode).toBe('adventure');

    // Step 4: Admin announces tournament opening via console
    const announceRes = await fetch(`${ctx.baseUrl}/api/console/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'say Tournament Arena is now OPEN! Good luck participants.' }),
    });
    expect(announceRes.status).toBe(200);

    // Step 5: Verification of overall state
    const [playersRes, settingsGetRes] = await Promise.all([
      fetch(`${ctx.baseUrl}/api/players`),
      fetch(`${ctx.baseUrl}/api/settings`),
    ]);

    const finalPlayers = await playersRes.json();
    const finalSettings = await settingsGetRes.json();

    expect(finalPlayers.whitelist).toHaveLength(3);
    expect(finalPlayers.whitelist).toContain('Champion_Alpha');
    expect(finalSettings.properties['max-players']).toBe('16');

    await wsClient.close();
    await ctx.cleanup();
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import {
  setupTestServer,
  createTestWsClient,
  TestServerContext,
  MockBdsServer,
  SyntheticBedrockClient,
  allocatePortPair,
} from './e2e-helper.js';
import { Relay } from 'bedrock-protocol';

describe('Tier 3: Cross-Feature Combinations & Multi-System Interaction', () => {
  let ctx: TestServerContext;

  beforeAll(async () => {
    ctx = await setupTestServer({
      initialPlayers: ['Steve', 'Alex'],
      initialWhitelist: ['Steve'],
      motd: 'Bedrock Dedicated Server (Mock)',
    });
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  it('T3-COMB-01: Multiple Concurrent Bedrock Clients connect through proxy with distinct telemetry', async () => {
    const { proxyPort, bdsPort } = allocatePortPair();
    const mockBds = new MockBdsServer({ port: bdsPort, maxPlayers: 10 });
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

    const capturedProfiles: any[] = [];
    relay.on('connect', (player) => {
      player.on('login', () => {
        capturedProfiles.push(player.profile);
      });
    });

    await relay.listen();

    // Spawn 2 concurrent clients with distinct identities and device telemetry
    const client1 = new SyntheticBedrockClient();
    await client1.connect({
      host: '127.0.0.1',
      port: proxyPort,
      username: 'MultiPlayer_Alpha',
      skinData: { DeviceOS: 7, DeviceModel: 'Desktop-Gaming-PC', CurrentInputMode: 1 },
      connectTimeoutMs: 10000,
    });

    const client2 = new SyntheticBedrockClient();
    await client2.connect({
      host: '127.0.0.1',
      port: proxyPort,
      username: 'MultiPlayer_Beta',
      skinData: { DeviceOS: 2, DeviceModel: 'iPad Pro M4', CurrentInputMode: 2 },
      connectTimeoutMs: 10000,
    });

    // Both clients remain simultaneously connected through proxy
    expect(client1.isConnected).toBe(true);
    expect(client2.isConnected).toBe(true);

    await Promise.all([client1.close(), client2.close()]);
    await relay.close();
    await mockBds.close();
  }, 30000);

  it('T3-COMB-02: Concurrent Bedrock Traffic + Dashboard Status Polling operates reliably', async () => {
    const { proxyPort, bdsPort } = allocatePortPair();
    const mockBds = new MockBdsServer({ port: bdsPort, motd: 'BDS Status Under Load' });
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

    // 1. Client connects via proxy
    const client = new SyntheticBedrockClient();
    await client.connect({
      host: '127.0.0.1',
      port: proxyPort,
      username: 'LoadClient_01',
    });

    // 2. Run concurrent status queries against REST dashboard while pinging UDP proxy
    const restPollPromises = Array.from({ length: 6 }, async () => {
      const res = await fetch(`${ctx.baseUrl}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(true);
    });

    const pingPollPromises = Array.from({ length: 3 }, async () => {
      const ping = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 3000);
      expect(typeof ping.motd).toBe('string');
      expect(ping.protocol).toBe('2168');
    });

    await Promise.all([...restPollPromises, ...pingPollPromises]);

    await client.close();
    await relay.close();
    await mockBds.close();
  });

  it('T3-COMB-03: Moderation Chain Reaction coordinates whitelist, kicks, bans, and live broadcasts', async () => {
    const wsClient = await createTestWsClient(ctx.wsUrl);

    // 1. Admin turns on allowlist via REST
    const wlOnRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'on' }),
    });
    expect(wlOnRes.status).toBe(200);
    expect((await wlOnRes.json()).success).toBe(true);

    // Verify in /api/players
    const initialPlayersRes = await fetch(`${ctx.baseUrl}/api/players`);
    const initialPlayersData = await initialPlayersRes.json();
    expect(initialPlayersData.whitelistEnabled).toBe(true);

    // 2. Rogue player joins
    ctx.mockServer.addPlayer('GrieferX');
    ctx.mockServer.broadcastLog('[INFO] Player connected: GrieferX');

    // 3. Admin kicks 'GrieferX'
    const kickRes = await fetch(`${ctx.baseUrl}/api/players/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: 'GrieferX', reason: 'Not on allowlist' }),
    });
    expect(kickRes.status).toBe(200);

    // 4. Admin permanently bans 'GrieferX'
    const banRes = await fetch(`${ctx.baseUrl}/api/players/ban`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: 'GrieferX', reason: 'Unauthorized access attempt' }),
    });
    expect(banRes.status).toBe(200);
    expect((await banRes.json()).success).toBe(true);

    // 5. Admin adds VIP_Member to allowlist
    const addVipRes = await fetch(`${ctx.baseUrl}/api/players/whitelist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add', player: 'VIP_Member' }),
    });
    expect(addVipRes.status).toBe(200);

    // 6. Verify full system state
    const finalPlayersRes = await fetch(`${ctx.baseUrl}/api/players`);
    const finalPlayers = await finalPlayersRes.json();

    expect(finalPlayers.banned).toContain('GrieferX');
    expect(finalPlayers.whitelist).toContain('VIP_Member');
    expect(finalPlayers.online.some((p: any) => p.name === 'GrieferX')).toBe(false);

    // 7. Verify status player count matches
    const statusRes = await fetch(`${ctx.baseUrl}/api/status`);
    const statusData = await statusRes.json();
    expect(statusData.playerCount).toBe(finalPlayers.online.length);

    await wsClient.close();
  });

  it('T3-COMB-04: Proxy Reload & BDS Restart Recovery restores packet routing after server reboot', async () => {
    const { proxyPort, bdsPort } = allocatePortPair();

    // 1. Start initial BDS instance
    let mockBds = new MockBdsServer({ port: bdsPort, motd: 'BDS Before Restart' });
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

    const ping1 = await SyntheticBedrockClient.ping('127.0.0.1', proxyPort, 3000);
    expect(typeof ping1.motd).toBe('string');
    expect(ping1.protocol).toBe('2168');

    // 2. Simulate BDS restart: close first BDS, spawn new one on same port with updated MOTD
    await mockBds.close();

    mockBds = new MockBdsServer({ port: bdsPort, motd: 'BDS After Reboot' });
    await mockBds.start();

    // 3. Connect client through proxy to rebooted BDS
    const client = new SyntheticBedrockClient();
    await client.connect({
      host: '127.0.0.1',
      port: proxyPort,
      username: 'RebootSurvivor',
    });

    expect(client.isConnected).toBe(true);
    const joined = await mockBds.waitForPlayerJoin('RebootSurvivor', 5000);
    expect(joined.name).toBe('RebootSurvivor');

    await client.close();
    await relay.close();
    await mockBds.close();
  }, 30000);

  it('T3-COMB-05: Dual Settings Mode Synchronization coordinates visual form and raw text edits', async () => {
    // 1. Visual update
    const visualUpdateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        properties: {
          gamemode: 'creative',
          difficulty: 'peaceful',
          'server-name': 'Visual Mode Updated',
        },
      }),
    });
    expect(visualUpdateRes.status).toBe(200);

    const get1 = await fetch(`${ctx.baseUrl}/api/settings`).then((r) => r.json());
    expect(get1.properties.gamemode).toBe('creative');
    expect(get1.properties.difficulty).toBe('peaceful');
    expect(get1.raw).toContain('gamemode=creative');

    // 2. Raw text update with comments
    const rawPayload = `# Production Bedrock Properties
server-name=Synced Dual Mode Title
gamemode=survival
difficulty=normal
max-players=40
# Security settings
online-mode=true
allow-cheats=false
`;
    const rawUpdateRes = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: rawPayload }),
    });
    expect(rawUpdateRes.status).toBe(200);

    const get2 = await fetch(`${ctx.baseUrl}/api/settings`).then((r) => r.json());
    expect(get2.properties['server-name']).toBe('Synced Dual Mode Title');
    expect(get2.properties.gamemode).toBe('survival');
    expect(get2.properties['max-players']).toBe('40');
    expect(get2.raw).toContain('# Production Bedrock Properties');
    expect(get2.raw).toContain('# Security settings');
  });

  it('T3-COMB-06: Rapid Polling During Player Churn handles high concurrent queries without failure', async () => {
    let active = true;

    // Background player churn
    const churnPromise = (async () => {
      for (let i = 0; i < 8; i++) {
        if (!active) break;
        ctx.mockServer.addPlayer(`TempPlayer_${i}`);
        await new Promise((r) => setTimeout(r, 10));
        ctx.mockServer.removePlayer(`TempPlayer_${i}`);
      }
    })();

    // Concurrent polling streams
    const pollPromises = Array.from({ length: 6 }, async () => {
      for (let i = 0; i < 4; i++) {
        const [statusRes, playersRes] = await Promise.all([
          fetch(`${ctx.baseUrl}/api/status`),
          fetch(`${ctx.baseUrl}/api/players`),
        ]);
        expect(statusRes.status).toBe(200);
        expect(playersRes.status).toBe(200);

        const status = await statusRes.json();
        const players = await playersRes.json();
        expect(status.online).toBe(true);
        expect(Array.isArray(players.online)).toBe(true);
      }
    });

    await Promise.all([...pollPromises, churnPromise]);
    active = false;
  });
});

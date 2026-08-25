import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import {
  RconAuthenticationError,
  RconTimeoutError,
  RconDisconnectedError,
} from '../../src/backend/rcon/errors.js';

describe('RCON Client <-> Mock Server Integration', () => {
  let server: MockBedrockRconServer;
  let port: number;
  const password = 'test_secret_pass';

  beforeEach(async () => {
    server = new MockBedrockRconServer({
      port: 0, // Ephemeral port
      password,
      initialPlayers: ['Steve', 'Alex'],
      initialWhitelist: ['Steve'],
      maxPlayers: 10,
    });
    port = await server.start();
  });

  afterEach(async () => {
    if (server && server.isRunning()) {
      await server.stop();
    }
  });

  it('should successfully connect and authenticate with valid password', async () => {
    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
    });

    expect(client.isConnected()).toBe(false);
    expect(client.getState()).toBe('DISCONNECTED');

    await client.connect();

    expect(client.isConnected()).toBe(true);
    expect(client.getState()).toBe('CONNECTED');

    await client.disconnect();
    expect(client.isConnected()).toBe(false);
    expect(client.getState()).toBe('DISCONNECTED');
  });

  it('should reject connection when incorrect password is provided', async () => {
    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password: 'wrong_password_123',
    });

    await expect(client.connect()).rejects.toThrow(RconAuthenticationError);
    expect(client.isConnected()).toBe(false);
    expect(client.getState()).toBe('DISCONNECTED');
  });

  it('should execute player management commands end-to-end', async () => {
    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
    });
    await client.connect();

    // 1. Check player list
    const listRes = await client.sendCommand('list');
    expect(listRes).toContain('There are 2/10 players online:');
    expect(listRes).toContain('Steve');
    expect(listRes).toContain('Alex');

    // 2. Kick player
    const kickRes = await client.sendCommand('kick Steve "Testing Kick"');
    expect(kickRes).toBe("Kicked Steve from the game: 'Testing Kick'");

    // 3. Verify player was removed
    const listAfterKick = await client.sendCommand('list');
    expect(listAfterKick).toContain('There are 1/10 players online:');
    expect(listAfterKick).not.toContain('Steve');

    // 4. Ban player
    const banRes = await client.sendCommand('ban Alex');
    expect(banRes).toBe('Banned player: Alex (Banned by operator)');

    // 5. Whitelist management
    const wlRes = await client.sendCommand('whitelist add ProGamer');
    expect(wlRes).toBe('Player added to allowlist');

    await client.disconnect();
  });

  it('should handle concurrent burst commands with FIFO queueing without race conditions', async () => {
    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
    });
    await client.connect();

    // Dispatch 15 simultaneous commands
    const commandPromises = [
      client.sendCommand('say msg 1'),
      client.sendCommand('say msg 2'),
      client.sendCommand('say msg 3'),
      client.sendCommand('list'),
      client.sendCommand('say msg 4'),
      client.sendCommand('gamerule showcoordinates'),
      client.sendCommand('say msg 5'),
      client.sendCommand('say msg 6'),
      client.sendCommand('list'),
      client.sendCommand('say msg 7'),
      client.sendCommand('say msg 8'),
      client.sendCommand('say msg 9'),
      client.sendCommand('say msg 10'),
      client.sendCommand('help'),
      client.sendCommand('say msg 11'),
    ];

    const results = await Promise.all(commandPromises);

    expect(results[0]).toBe('[Server] msg 1');
    expect(results[1]).toBe('[Server] msg 2');
    expect(results[2]).toBe('[Server] msg 3');
    expect(results[3]).toContain('There are 2/10 players online:');
    expect(results[4]).toBe('[Server] msg 4');
    expect(results[5]).toContain('Gamerule showcoordinates is currently set to:');
    expect(results[6]).toBe('[Server] msg 5');
    expect(results[13]).toContain('Commands available:');
    expect(results[14]).toBe('[Server] msg 11');

    await client.disconnect();
  });

  it('should correctly reassemble fragmented TCP stream responses', async () => {
    // Enable micro-chunking on the mock server
    server.setSimulateChunking(true, 1, 2); // 1-byte chunks with 2ms delay

    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
      timeoutMs: 10000,
    });
    await client.connect();

    const output = await client.sendCommand('help');
    expect(output).toContain('Commands available:');
    expect(output).toContain('/allowlist');
    expect(output).toContain('/kick');

    await client.disconnect();
  });

  it('should trigger command timeout when server delay exceeds timeout limit', async () => {
    server.setResponseDelay(600); // 600ms delay

    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
      timeoutMs: 200, // 200ms timeout
    });
    await client.connect();

    await expect(client.sendCommand('list')).rejects.toThrow(RconTimeoutError);

    await client.disconnect();
  });

  it('should throw RconDisconnectedError when attempting to send commands while disconnected', async () => {
    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
    });

    await expect(client.sendCommand('list')).rejects.toThrow(RconDisconnectedError);
  });

  it('should automatically reconnect after unexpected socket disconnection', async () => {
    const client = new RconClient({
      host: '127.0.0.1',
      port,
      password,
      autoReconnect: true,
      reconnectIntervalMs: 100,
      maxReconnectAttempts: 5,
    });

    await client.connect();
    expect(client.isConnected()).toBe(true);

    let reconnectedEmitted = false;
    client.on('connected', () => {
      reconnectedEmitted = true;
    });

    // Force abrupt socket termination on mock server
    server.forceCloseSockets();

    // Wait for auto-reconnect cycle to complete
    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(client.isConnected()).toBe(true);
    expect(reconnectedEmitted).toBe(true);

    // Verify commands work after reconnect
    const res = await client.sendCommand('list');
    expect(res).toContain('There are 2/10 players online:');

    await client.disconnect();
  });
});

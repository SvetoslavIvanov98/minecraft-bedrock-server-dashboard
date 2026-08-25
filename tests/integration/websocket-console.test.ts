import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import { WebSocket } from 'ws';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { ConsoleService } from '../../src/backend/services/console-service.js';
import { PlayerService } from '../../src/backend/services/player-service.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { createApp } from '../../src/backend/app.js';
import { setupConsoleWebSocket } from '../../src/backend/routes/websocket.js';

describe('WebSocket Real-Time Console Integration', () => {
  let mockServer: MockBedrockRconServer;
  let rconClient: RconClient;
  let consoleService: ConsoleService;
  let playerService: PlayerService;
  let httpServer: http.Server;
  let wsUrl: string;
  let closeWsHandler: () => Promise<void>;

  beforeAll(async () => {
    // 1. Mock RCON Server
    mockServer = new MockBedrockRconServer({
      port: 0,
      password: 'wspassword',
      initialPlayers: ['Steve', 'Alex'],
    });
    const rconPort = await mockServer.start();

    // 2. RCON Client
    rconClient = new RconClient({
      host: '127.0.0.1',
      port: rconPort,
      password: 'wspassword',
    });
    await rconClient.connect();

    // 3. Services
    consoleService = new ConsoleService(rconClient);
    playerService = new PlayerService(rconClient);
    const propertiesService = new PropertiesService();

    // 4. Express App
    const app = createApp({
      rconClient,
      playerService,
      consoleService,
      propertiesService,
    });

    // 5. Unified HTTP + WebSocket Server
    httpServer = http.createServer(app);
    const wsSetup = setupConsoleWebSocket(httpServer, consoleService, rconClient);
    closeWsHandler = wsSetup.close;

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = httpServer.address() as any;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws/console`;
  });

  afterAll(async () => {
    if (closeWsHandler) {
      await closeWsHandler();
    }
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    if (rconClient) {
      await rconClient.disconnect();
    }
    if (mockServer) {
      await mockServer.stop();
    }
  });

  it('receives initial status and history messages upon connection', async () => {
    const ws = new WebSocket(wsUrl);
    const receivedMessages: any[] = [];

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => {});
      ws.on('message', (data) => {
        receivedMessages.push(JSON.parse(data.toString()));
        if (receivedMessages.length >= 2) {
          resolve();
        }
      });
      ws.on('error', reject);
    });

    expect(receivedMessages[0].type).toBe('status');
    expect(receivedMessages[0].online).toBe(true);

    expect(receivedMessages[1].type).toBe('history');
    expect(Array.isArray(receivedMessages[1].logs)).toBe(true);

    ws.close();
  });

  it('executes commands and returns command_result and broadcasted logs', async () => {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const receivedMessages: any[] = [];
    ws.on('message', (data) => {
      receivedMessages.push(JSON.parse(data.toString()));
    });

    // Wait for initial handshake messages
    await new Promise((r) => setTimeout(r, 100));

    // Send command
    ws.send(
      JSON.stringify({
        type: 'command',
        command: 'list',
        requestId: 'req_123',
      })
    );

    // Wait for command_result and log broadcast
    await new Promise((r) => setTimeout(r, 200));

    const resultMsg = receivedMessages.find((m) => m.type === 'command_result');
    expect(resultMsg).toBeDefined();
    expect(resultMsg.requestId).toBe('req_123');
    expect(resultMsg.success).toBe(true);
    expect(resultMsg.output).toContain('Steve');

    // Should also have received 'log' messages
    const logMsgs = receivedMessages.filter((m) => m.type === 'log');
    expect(logMsgs.length).toBeGreaterThanOrEqual(1);

    ws.close();
  });

  it('broadcasts logs to multiple concurrent connected clients', async () => {
    const ws1 = new WebSocket(wsUrl);
    const ws2 = new WebSocket(wsUrl);

    await Promise.all([
      new Promise<void>((resolve) => ws1.on('open', () => resolve())),
      new Promise<void>((resolve) => ws2.on('open', () => resolve())),
    ]);

    const ws1Logs: any[] = [];
    const ws2Logs: any[] = [];

    ws1.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'log') ws1Logs.push(msg);
    });

    ws2.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'log') ws2Logs.push(msg);
    });

    await new Promise((r) => setTimeout(r, 100));

    // Emit a log from backend service
    consoleService.addLog('Multi-client broadcast verification entry', 'INFO');

    await new Promise((r) => setTimeout(r, 150));

    expect(ws1Logs.some((l) => l.message.includes('Multi-client broadcast verification entry'))).toBe(true);
    expect(ws2Logs.some((l) => l.message.includes('Multi-client broadcast verification entry'))).toBe(true);

    ws1.close();
    ws2.close();
  });

  it('handles clear message and broadcasts clear to all clients', async () => {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const clearPromise = new Promise<void>((resolve) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'clear') {
          resolve();
        }
      });
    });

    ws.send(JSON.stringify({ type: 'clear' }));
    await clearPromise;

    expect(consoleService.getLogs()).toHaveLength(0);
    ws.close();
  });

  it('replies with pong on ping message', async () => {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const pongPromise = new Promise<void>((resolve) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'pong') {
          resolve();
        }
      });
    });

    ws.send(JSON.stringify({ type: 'ping' }));
    await pongPromise;

    ws.close();
  });

  it('handles invalid JSON gracefully without closing socket', async () => {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const errorPromise = new Promise<any>((resolve) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'error') {
          resolve(msg);
        }
      });
    });

    ws.send('invalid json payload {[');
    const errorMsg = await errorPromise;

    expect(errorMsg.type).toBe('error');
    expect(errorMsg.error).toContain('JSON');
    expect(ws.readyState).toBe(WebSocket.OPEN);

    ws.close();
  });
});

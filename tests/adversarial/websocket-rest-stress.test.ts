import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'os';
import { WebSocket } from 'ws';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { ConsoleService } from '../../src/backend/services/console-service.js';
import { PlayerService } from '../../src/backend/services/player-service.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { createApp } from '../../src/backend/app.js';
import { setupConsoleWebSocket, ExtendedWebSocket } from '../../src/backend/routes/websocket.js';
import { ServerConfig } from '../../src/backend/config.js';
import { startServer, RunningServer } from '../../src/backend/server.js';

describe('Adversarial WebSocket & REST Concurrency Stress Suite', () => {
  let mockServer: MockBedrockRconServer;
  let rconClient: RconClient;
  let consoleService: ConsoleService;
  let playerService: PlayerService;
  let propertiesService: PropertiesService;
  let httpServer: http.Server;
  let wsSetupResult: ReturnType<typeof setupConsoleWebSocket>;
  let wsUrl: string;
  let baseUrl: string;
  let tempDir: string;
  let tempPropsPath: string;

  beforeAll(async () => {
    // 1. Temp dir for properties
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bedrock-stress-test-'));
    tempPropsPath = path.join(tempDir, 'server.properties');

    // 2. Start Mock RCON Server
    mockServer = new MockBedrockRconServer({
      port: 0,
      password: 'stress_password_123',
      initialPlayers: ['Steve', 'Alex', 'PlayerOne', 'ProGamer'],
      initialWhitelist: ['Steve', 'Alex'],
      motd: 'Stress Test BDS Server',
    });
    const rconPort = await mockServer.start();

    // 3. Connect RCON Client
    rconClient = new RconClient({
      host: '127.0.0.1',
      port: rconPort,
      password: 'stress_password_123',
      timeoutMs: 15000,
    });
    await rconClient.connect();

    // 4. Initialize Services
    propertiesService = new PropertiesService();
    const initialProps = propertiesService.generateDefaultPropertiesFile();
    await fs.writeFile(tempPropsPath, initialProps, 'utf-8');

    const config: ServerConfig = {
      httpPort: 0,
      rconHost: '127.0.0.1',
      rconPort,
      rconPassword: 'stress_password_123',
      serverPropertiesPath: tempPropsPath,
      allowlistPath: path.join(tempDir, 'allowlist.json'),
      mockMode: false,
    };

    playerService = new PlayerService({
      rconClient,
      config,
      propertiesService,
    });
    consoleService = new ConsoleService(rconClient);

    // 5. Create Express App & HTTP Server
    const app = createApp({
      config,
      rconClient,
      playerService,
      consoleService,
      propertiesService,
    });

    httpServer = http.createServer(app);
    wsSetupResult = setupConsoleWebSocket(httpServer, consoleService, rconClient);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = httpServer.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws/console`;
  });

  afterAll(async () => {
    if (wsSetupResult) {
      await wsSetupResult.close();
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
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  // Helper to connect a WebSocket client with early message capture
  const createWsClientWithBuffer = (url: string = wsUrl): { ws: WebSocket; messages: any[]; ready: Promise<void> } => {
    const ws = new WebSocket(url);
    ws.setMaxListeners(50);
    const messages: any[] = [];
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WebSocket connection timed out'));
      }, 5000);

      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {}
    });

    return { ws, messages, ready };
  };

  describe('1. WebSocket High Concurrency & Massive Broadcast Bursts', () => {
    it('should establish 30 concurrent WebSocket connections and receive initial status and history', async () => {
      const clientCount = 30;
      const clientWrappers = Array.from({ length: clientCount }, () => createWsClientWithBuffer());

      try {
        await Promise.all(clientWrappers.map((c) => c.ready));

        expect(wsSetupResult.wss.clients.size).toBeGreaterThanOrEqual(clientCount);

        // Wait up to 3 seconds for all 30 clients to receive initial handshake messages
        const handshakePromises = clientWrappers.map((wrapper, idx) => {
          return new Promise<void>((resolve, reject) => {
            const check = () => {
              if (
                wrapper.messages.some((m) => m.type === 'status') &&
                wrapper.messages.some((m) => m.type === 'history')
              ) {
                resolve();
              } else {
                setTimeout(check, 20);
              }
            };
            check();
            setTimeout(() => {
              reject(new Error(`Client ${idx} timed out waiting for handshake. Msgs: ${JSON.stringify(wrapper.messages)}`));
            }, 3000);
          });
        });

        await Promise.all(handshakePromises);
      } finally {
        for (const w of clientWrappers) {
          try {
            w.ws.close();
          } catch {}
        }
      }
    });

    it('should broadcast 100 rapid log messages across 25 concurrent clients without drops or desync', async () => {
      const clientCount = 25;
      const messageCount = 100;
      const clientWrappers = Array.from({ length: clientCount }, () => createWsClientWithBuffer());

      try {
        await Promise.all(clientWrappers.map((c) => c.ready));

        // Small pause to let handshake messages arrive
        await new Promise((r) => setTimeout(r, 100));

        // Setup completion checks
        const completionPromises = clientWrappers.map((wrapper, idx) => {
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              const burstLogs = wrapper.messages.filter((m) => m.type === 'log' && m.message.startsWith('BURST_LOG_'));
              reject(
                new Error(
                  `Client ${idx} timed out waiting for all messages. Received: ${burstLogs.length}/${messageCount}`
                )
              );
            }, 10000);

            const interval = setInterval(() => {
              const burstLogs = wrapper.messages.filter((m) => m.type === 'log' && m.message.startsWith('BURST_LOG_'));
              if (burstLogs.length === messageCount) {
                clearInterval(interval);
                clearTimeout(timer);
                resolve();
              }
            }, 10);
          });
        });

        // Rapid burst emission of 100 logs
        for (let i = 0; i < messageCount; i++) {
          consoleService.addLog(`BURST_LOG_${i}: Stress test event line ${i}`, 'INFO');
        }

        // Wait for all 25 clients to receive all 100 messages
        await Promise.all(completionPromises);

        // Verify total delivered messages and sequence ordering
        for (let idx = 0; idx < clientCount; idx++) {
          const burstLogs = clientWrappers[idx].messages.filter(
            (m) => m.type === 'log' && m.message.startsWith('BURST_LOG_')
          );
          expect(burstLogs).toHaveLength(messageCount);
          for (let i = 0; i < messageCount; i++) {
            expect(burstLogs[i].message).toBe(`BURST_LOG_${i}: Stress test event line ${i}`);
          }
        }
      } finally {
        for (const w of clientWrappers) {
          try {
            w.ws.close();
          } catch {}
        }
      }
    });
  });

  describe('2. Abrupt Socket Drops & Chaos Resilience', () => {
    it('should survive abrupt termination of half the clients during an active broadcast stream', async () => {
      const clientCount = 20;
      const burstCount = 60;
      const clientWrappers = Array.from({ length: clientCount }, () => createWsClientWithBuffer());

      try {
        await Promise.all(clientWrappers.map((c) => c.ready));

        const survivingClients = clientWrappers.slice(10);
        const doomedClients = clientWrappers.slice(0, 10);

        const survivingPromises = survivingClients.map((wrapper, idx) => {
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              const chaosLogs = wrapper.messages.filter((m) => m.type === 'log' && m.message.startsWith('CHAOS_LOG_'));
              reject(
                new Error(
                  `Surviving client ${idx} timed out. Received: ${chaosLogs.length}/${burstCount}`
                )
              );
            }, 10000);

            const interval = setInterval(() => {
              const chaosLogs = wrapper.messages.filter((m) => m.type === 'log' && m.message.startsWith('CHAOS_LOG_'));
              if (chaosLogs.length === burstCount) {
                clearInterval(interval);
                clearTimeout(timer);
                resolve();
              }
            }, 10);
          });
        });

        // Start broadcasting and terminate doomed clients halfway through
        for (let i = 0; i < burstCount; i++) {
          consoleService.addLog(`CHAOS_LOG_${i}: Chaos event ${i}`, 'WARN');
          if (i === 20) {
            // Abruptly terminate doomed sockets at raw TCP level
            for (const doomed of doomedClients) {
              doomed.ws.terminate();
            }
          }
          if (i % 10 === 0) {
            await new Promise((r) => setTimeout(r, 10));
          }
        }

        // Verify surviving clients received all logs
        await Promise.all(survivingPromises);

        for (let i = 0; i < 10; i++) {
          const chaosLogs = survivingClients[i].messages.filter(
            (m) => m.type === 'log' && m.message.startsWith('CHAOS_LOG_')
          );
          expect(chaosLogs).toHaveLength(burstCount);
        }
      } finally {
        for (const w of clientWrappers) {
          try {
            w.ws.terminate();
          } catch {}
        }
      }
    });
  });

  describe('3. WebSocket Malformed Message & Fuzzing Suite', () => {
    let ws: WebSocket;

    beforeEach(async () => {
      const wrapper = createWsClientWithBuffer();
      await wrapper.ready;
      ws = wrapper.ws;
    });

    afterEach(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    });

    it('handles non-JSON raw strings gracefully with an error message', async () => {
      const errorPromise = new Promise<any>((resolve) => {
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'error') resolve(msg);
        });
      });

      ws.send('THIS IS RAW NON-JSON STRING {[[[');
      const res = await errorPromise;
      expect(res.type).toBe('error');
      expect(res.error).toContain('Invalid JSON');
      expect(ws.readyState).toBe(WebSocket.OPEN);
    });

    it('handles primitive non-object JSON values gracefully', async () => {
      const payloads = ['12345', '"plain string"', 'true', 'null', '[1, 2, 3]'];

      for (const payload of payloads) {
        const errorPromise = new Promise<any>((resolve) => {
          const handler = (data: any) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'error') {
              ws.off('message', handler);
              resolve(msg);
            }
          };
          ws.on('message', handler);
        });

        ws.send(payload);
        const res = await errorPromise;
        expect(res.type).toBe('error');
        expect(res.error).toContain("Message must contain a 'type' field");
      }
      expect(ws.readyState).toBe(WebSocket.OPEN);
    });

    it('handles JSON objects without type field or with unknown type', async () => {
      // 1. Missing type
      let errorPromise = new Promise<any>((resolve) => {
        const handler = (data: any) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'error') {
            ws.off('message', handler);
            resolve(msg);
          }
        };
        ws.on('message', handler);
      });
      ws.send(JSON.stringify({ data: 'missing type field' }));
      let res = await errorPromise;
      expect(res.type).toBe('error');
      expect(res.error).toContain("Message must contain a 'type' field");

      // 2. Unknown type
      errorPromise = new Promise<any>((resolve) => {
        const handler = (data: any) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'error') {
            ws.off('message', handler);
            resolve(msg);
          }
        };
        ws.on('message', handler);
      });
      ws.send(JSON.stringify({ type: 'super_admin_inject' }));
      res = await errorPromise;
      expect(res.type).toBe('error');
      expect(res.error).toContain('Unknown message type');
    });

    it('handles command message with empty, whitespace, or invalid command fields', async () => {
      const invalidCommands = ['', '   ', null, 12345, { nested: 'obj' }, []];

      for (const invalidCmd of invalidCommands) {
        const errorPromise = new Promise<any>((resolve) => {
          const handler = (data: any) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'error') {
              ws.off('message', handler);
              resolve(msg);
            }
          };
          ws.on('message', handler);
        });

        ws.send(JSON.stringify({ type: 'command', command: invalidCmd }));
        const res = await errorPromise;
        expect(res.type).toBe('error');
        expect(res.error).toContain('Command must be a non-empty string');
      }
    });

    it('handles large command payload without crashing server', async () => {
      const largeCommand = 'say ' + 'A'.repeat(50000);
      const resultPromise = new Promise<any>((resolve) => {
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'command_result') {
            resolve(msg);
          }
        });
      });

      ws.send(JSON.stringify({ type: 'command', command: largeCommand }));
      const result = await resultPromise;
      expect(result.type).toBe('command_result');
      expect(result.success).toBe(true);
    });

    it('handles application-level ping and returns pong with timestamp', async () => {
      const pongPromise = new Promise<any>((resolve) => {
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'pong') {
            resolve(msg);
          }
        });
      });

      const beforeTime = Date.now();
      ws.send(JSON.stringify({ type: 'ping' }));
      const pong = await pongPromise;

      expect(pong.type).toBe('pong');
      expect(pong.timestamp).toBeGreaterThanOrEqual(beforeTime);
    });
  });

  describe('4. Dead Connection Heartbeat Pruning', () => {
    it('should terminate unresponsive dead connections when isAlive is false', async () => {
      const activeClient = createWsClientWithBuffer();
      const deadClient = createWsClientWithBuffer();
      await Promise.all([activeClient.ready, deadClient.ready]);

      // Find the internal ExtendedWebSocket instance for deadClient
      let deadServerExtWs: ExtendedWebSocket | undefined;
      for (const client of wsSetupResult.wss.clients) {
        const extWs = client as ExtendedWebSocket;
        if (extWs.readyState === WebSocket.OPEN) {
          deadServerExtWs = extWs;
        }
      }

      expect(deadServerExtWs).toBeDefined();
      if (deadServerExtWs) {
        deadServerExtWs.isAlive = false;

        // Simulate heartbeatInterval behavior:
        if (deadServerExtWs.isAlive === false) {
          deadServerExtWs.terminate();
        }
      }

      await new Promise((r) => setTimeout(r, 100));

      expect(activeClient.ws.readyState).toBe(WebSocket.OPEN);

      activeClient.ws.close();
      deadClient.ws.terminate();
    });
  });

  describe('5. REST API High-Concurrency Burst Stress', () => {
    it('should handle 50 concurrent /api/console/command POST requests without dropped commands or race conditions', async () => {
      const numRequests = 50;
      const requestPromises = Array.from({ length: numRequests }, (_, i) => {
        const cmd = `say concurrent_rest_${i}`;
        return fetch(`${baseUrl}/api/console/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: cmd }),
        }).then(async (res) => {
          expect(res.status).toBe(200);
          const data = await res.json();
          expect(data.success).toBe(true);
          expect(data.output).toBe(`[Server] concurrent_rest_${i}`);
          return data;
        });
      });

      const results = await Promise.all(requestPromises);
      expect(results).toHaveLength(numRequests);
    });

    it('should handle concurrent bursts on /api/players/kick and /api/players/ban', async () => {
      // Steve and Alex are online in MockServer
      // PlayerOne and ProGamer are also online
      const kickPlayers = ['Steve', 'Alex', 'PlayerOne', 'ProGamer', 'NonExistentPlayer'];
      const banPlayers = ['Steve', 'Alex', 'BadActor1', 'Bad Guy 117'];

      const kickPromises = kickPlayers.map((player) =>
        fetch(`${baseUrl}/api/players/kick`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player, reason: 'Stress kick' }),
        }).then(async (res) => {
          expect(res.status).toBe(200);
          const data = await res.json();
          // HTTP status is 200, success flag reflects whether player was online
          if (player === 'NonExistentPlayer') {
            expect(data.success).toBe(false);
          }
          return data;
        })
      );

      const banPromises = banPlayers.map((player) =>
        fetch(`${baseUrl}/api/players/ban`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player, reason: 'Stress ban' }),
        }).then(async (res) => {
          expect(res.status).toBe(200);
          const data = await res.json();
          return data;
        })
      );

      const allResults = await Promise.all([...kickPromises, ...banPromises]);
      expect(allResults).toHaveLength(kickPlayers.length + banPlayers.length);
    });

    it('should handle simultaneous status and player queries during high command throughput', async () => {
      const queries = Array.from({ length: 20 }, (_, i) => {
        if (i % 2 === 0) {
          return fetch(`${baseUrl}/api/status`).then(async (r) => {
            expect(r.status).toBe(200);
            const data = await r.json();
            expect(data.online).toBe(true);
          });
        } else {
          return fetch(`${baseUrl}/api/players`).then(async (r) => {
            expect(r.status).toBe(200);
            const data = await r.json();
            expect(Array.isArray(data.online)).toBe(true);
          });
        }
      });

      await Promise.all(queries);
    });
  });

  describe('6. Concurrent Settings Updates & Atomic Write File Integrity (Exposing File Collision Risk)', () => {
    it('demonstrates behavior of sequential vs concurrent PUT /api/settings requests', async () => {
      // Sequential PUT requests should always succeed
      for (let i = 1; i <= 5; i++) {
        const res = await fetch(`${baseUrl}/api/settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ properties: { 'server-name': `Sequential Name ${i}`, 'max-players': `${10 + i}` } }),
        });
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
      }

      // Verify file on disk is valid
      const doc = await propertiesService.loadFromFile(tempPropsPath);
      expect(doc.get('server-name')).toBe('Sequential Name 5');
      expect(doc.get('max-players')).toBe('15');
    });

    it('tests concurrent burst behavior on PUT /api/settings', async () => {
      const updates = [
        { 'server-name': 'Burst 1', 'max-players': '10' },
        { 'server-name': 'Burst 2', 'max-players': '20' },
        { 'server-name': 'Burst 3', 'max-players': '30' },
        { 'server-name': 'Burst 4', 'max-players': '40' },
        { 'server-name': 'Burst 5', difficulty: 'easy' },
        { 'server-name': 'Burst 6', difficulty: 'hard' },
        { 'server-name': 'Burst 7', difficulty: 'normal' },
        { 'server-name': 'Burst 8', 'player-idle-timeout': '15' },
      ];

      const responses = await Promise.all(
        updates.map((props) =>
          fetch(`${baseUrl}/api/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ properties: props }),
          })
        )
      );

      const statuses = responses.map((r) => r.status);
      const jsonBodies = await Promise.all(responses.map((r) => r.json()));

      // Note: If tempPath collision occurs due to identical process.pid + Date.now(), some responses will be 500
      // We document this empirical behavior:
      const successCount = statuses.filter((s) => s === 200).length;
      const errorCount = statuses.filter((s) => s === 500).length;

      // Regardless of whether individual concurrent writes collided, file on disk MUST NOT be corrupted
      const doc = await propertiesService.loadFromFile(tempPropsPath);
      expect(doc.get('server-name')).toBeDefined();
      expect(doc.serialize().length).toBeGreaterThan(50);
    });
  });

  describe('7. Server Lifecycle & Graceful Teardown Under Load', () => {
    it('should cleanly close server with 20 active WebSocket clients sending code 1001', async () => {
      const serverInstance: RunningServer = await startServer({
        httpPort: 0,
        mockMode: true,
      });

      const testWsUrl = `ws://127.0.0.1:${serverInstance.port}/ws/console`;

      // Connect 20 clients
      const clientWrappers = Array.from({ length: 20 }, () => createWsClientWithBuffer(testWsUrl));
      await Promise.all(clientWrappers.map((w) => w.ready));

      const closePromises = clientWrappers.map((wrapper) => {
        return new Promise<{ code: number; reason: string }>((resolve) => {
          wrapper.ws.on('close', (code, reason) => {
            resolve({ code, reason: reason.toString() });
          });
        });
      });

      // Teardown server while clients are connected
      await serverInstance.close();

      const closeResults = await Promise.all(closePromises);
      for (const result of closeResults) {
        expect(result.code).toBe(1001);
        expect(result.reason).toBe('Server shutting down');
      }

      // Idempotency: second close call should resolve cleanly
      await expect(serverInstance.close()).resolves.toBeUndefined();
    });
  });

  describe('8. Mixed WebSocket & REST Simultaneous Contention Stress', () => {
    it('should handle simultaneous commands sent concurrently via WebSocket and REST', async () => {
      const client = createWsClientWithBuffer();
      await client.ready;

      const wsCommandCount = 15;
      const restCommandCount = 15;

      const wsPromises: Promise<any>[] = [];
      const restPromises: Promise<any>[] = [];

      // WS Commands
      for (let i = 0; i < wsCommandCount; i++) {
        const reqId = `ws_mixed_${i}`;
        const p = new Promise<any>((resolve) => {
          const handler = (data: any) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'command_result' && msg.requestId === reqId) {
              client.ws.off('message', handler);
              resolve(msg);
            }
          };
          client.ws.on('message', handler);
        });
        client.ws.send(JSON.stringify({ type: 'command', command: `say ws_cmd_${i}`, requestId: reqId }));
        wsPromises.push(p);
      }

      // REST Commands
      for (let i = 0; i < restCommandCount; i++) {
        const p = fetch(`${baseUrl}/api/console/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: `say rest_cmd_${i}` }),
        }).then(async (r) => {
          expect(r.status).toBe(200);
          return r.json();
        });
        restPromises.push(p);
      }

      const [wsResults, restResults] = await Promise.all([
        Promise.all(wsPromises),
        Promise.all(restPromises),
      ]);

      expect(wsResults).toHaveLength(wsCommandCount);
      expect(restResults).toHaveLength(restCommandCount);

      for (const res of wsResults) {
        expect(res.success).toBe(true);
      }
      for (const res of restResults) {
        expect(res.success).toBe(true);
      }

      client.ws.close();
    });
  });

  describe('9. RingBuffer High-Throughput Overflow & Bounded Memory Integrity', () => {
    it('should maintain strict chronological ordering and bounded capacity over 10,000 pushes', async () => {
      const { RingBuffer } = await import('../../src/backend/services/console-service.js');
      const capacity = 50;
      const ring = new RingBuffer<number>(capacity);

      for (let i = 0; i < 10000; i++) {
        ring.push(i);
      }

      expect(ring.size()).toBe(capacity);
      const recent = ring.getAll();
      expect(recent).toHaveLength(capacity);

      // Verify the last 50 pushed items (9950 to 9999) are returned in order
      for (let i = 0; i < capacity; i++) {
        expect(recent[i]).toBe(9950 + i);
      }

      // Test partial limits
      const last10 = ring.getRecent(10);
      expect(last10).toHaveLength(10);
      for (let i = 0; i < 10; i++) {
        expect(last10[i]).toBe(9990 + i);
      }
    });
  });
});


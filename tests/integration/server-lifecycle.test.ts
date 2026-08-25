import { describe, it, expect } from 'vitest';
import { WebSocket } from 'ws';
import { startServer } from '../../src/backend/server.js';

describe('Server Bootstrap & Lifecycle Integration', () => {
  it('starts unified HTTP and WebSocket server in mockMode and shuts down gracefully', async () => {
    // 1. Start Server in mockMode with ephemeral port
    const server = await startServer({
      httpPort: 0,
      mockMode: true,
      rconPort: 0,
    });

    expect(server.port).toBeGreaterThan(0);
    expect(server.mockServer).toBeDefined();
    expect(server.mockServer?.isRunning()).toBe(true);
    expect(server.rconClient.isConnected()).toBe(true);

    // 2. Query REST API
    const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
    expect(res.status).toBe(200);
    const status = await res.json();
    expect(status.online).toBe(true);
    expect(status.playerCount).toBe(3);

    // 3. Connect WebSocket on unified port
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/console`);
    const initialMsgPromise = new Promise<any>((resolve) => {
      ws.on('message', (data) => resolve(JSON.parse(data.toString())));
    });

    const initialMsg = await initialMsgPromise;
    expect(initialMsg.type).toBe('status');
    expect(initialMsg.online).toBe(true);

    // 4. Graceful Shutdown
    const wsClosePromise = new Promise<number>((resolve) => {
      ws.on('close', (code) => resolve(code));
    });

    await server.close();

    const closeCode = await wsClosePromise;
    expect(closeCode).toBe(1001); // Clean 'Server shutting down' close code
    expect(server.mockServer?.isRunning()).toBe(false);
    expect(server.rconClient.isConnected()).toBe(false);

    // 5. Idempotent shutdown check
    await expect(server.close()).resolves.toBeUndefined();
  });
});

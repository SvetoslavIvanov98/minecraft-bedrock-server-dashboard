import { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { ConsoleService, ConsoleLogEntry, LogLevel } from '../services/console-service.js';
import { IRconClient } from '../rcon/types.js';

export interface ExtendedWebSocket extends WebSocket {
  isAlive: boolean;
}

export type InboundWsMessage =
  | { type: 'command'; command: string; requestId?: string }
  | { type: 'clear' }
  | { type: 'ping' };

export type OutboundWsMessage =
  | { type: 'history'; logs: ConsoleLogEntry[] }
  | { type: 'log'; id: string; timestamp: number; level: LogLevel; message: string; raw: string }
  | { type: 'status'; online: boolean; timestamp: number }
  | { type: 'command_result'; requestId?: string; command: string; output: string; success: boolean; timestamp: number }
  | { type: 'clear'; timestamp: number }
  | { type: 'pong'; timestamp: number }
  | { type: 'error'; error: string; timestamp: number };

export interface WebSocketSetupResult {
  wss: WebSocketServer;
  close: () => Promise<void>;
}

/**
 * Safely sends a JSON-serializable message to a WebSocket client.
 */
export function safeSend(ws: WebSocket, message: OutboundWsMessage): boolean {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Broadcasts a message to all connected clients on a WebSocketServer.
 */
export function broadcast(wss: WebSocketServer, message: OutboundWsMessage): void {
  const payload = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload);
      } catch {
        // Individual client send error suppressed
      }
    }
  }
}

/**
 * Configures and attaches the WebSocket server to the Node HTTP server.
 * Multiplexes on `/ws/console` and `/ws`.
 */
export function setupConsoleWebSocket(
  server: HttpServer,
  consoleService: ConsoleService,
  rconClient?: IRconClient
): WebSocketSetupResult {
  const wss = new WebSocketServer({ noServer: true });

  // Handle HTTP upgrade multiplexing
  const upgradeHandler = (request: IncomingMessage, socket: any, head: Buffer) => {
    const url = new URL(request.url || '', `http://${request.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/ws/console' || pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  };

  server.on('upgrade', upgradeHandler);

  // Heartbeat timer for dead socket termination
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((client) => {
      const extWs = client as ExtendedWebSocket;
      if (extWs.isAlive === false) {
        return extWs.terminate();
      }
      extWs.isAlive = false;
      try {
        extWs.ping();
      } catch {
        extWs.terminate();
      }
    });
  }, 30000);

  // Centralized ConsoleService event broadcast hooks
  const onLog = (entry: ConsoleLogEntry) => {
    broadcast(wss, {
      type: 'log',
      id: entry.id,
      timestamp: entry.timestamp,
      level: entry.level,
      message: entry.message,
      raw: entry.raw,
    });
  };

  const onClear = () => {
    broadcast(wss, {
      type: 'clear',
      timestamp: Date.now(),
    });
  };

  const onStatus = (status: { online: boolean }) => {
    broadcast(wss, {
      type: 'status',
      online: status.online,
      timestamp: Date.now(),
    });
  };

  consoleService.on('log', onLog);
  consoleService.on('clear', onClear);
  consoleService.on('status', onStatus);

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const extWs = ws as ExtendedWebSocket;
    extWs.isAlive = true;

    extWs.on('pong', () => {
      extWs.isAlive = true;
    });

    // 1. Send initial status
    safeSend(extWs, {
      type: 'status',
      online: consoleService.isServerOnline(),
      timestamp: Date.now(),
    });

    // 2. Send initial log history
    safeSend(extWs, {
      type: 'history',
      logs: consoleService.getRecentLogs(),
    });

    // 3. Handle incoming client messages
    extWs.on('message', async (data: Buffer | string) => {
      let msg: InboundWsMessage;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        safeSend(extWs, {
          type: 'error',
          error: 'Invalid JSON payload',
          timestamp: Date.now(),
        });
        return;
      }

      if (!msg || typeof msg !== 'object' || !('type' in msg)) {
        safeSend(extWs, {
          type: 'error',
          error: "Message must contain a 'type' field",
          timestamp: Date.now(),
        });
        return;
      }

      switch (msg.type) {
        case 'command': {
          if (!msg.command || typeof msg.command !== 'string' || !msg.command.trim()) {
            safeSend(extWs, {
              type: 'error',
              error: 'Command must be a non-empty string',
              timestamp: Date.now(),
            });
            return;
          }

          const result = await consoleService.executeCommand(msg.command);
          safeSend(extWs, {
            type: 'command_result',
            requestId: msg.requestId,
            command: msg.command,
            output: result.output,
            success: result.success,
            timestamp: result.timestamp,
          });
          break;
        }

        case 'clear': {
          consoleService.clearLogs();
          break;
        }

        case 'ping': {
          safeSend(extWs, {
            type: 'pong',
            timestamp: Date.now(),
          });
          break;
        }

        default: {
          safeSend(extWs, {
            type: 'error',
            error: `Unknown message type: ${(msg as any).type}`,
            timestamp: Date.now(),
          });
          break;
        }
      }
    });

    extWs.on('error', () => {
      // Suppress client socket error to prevent unhandled node exceptions
    });
  });

  const close = async (): Promise<void> => {
    clearInterval(heartbeatInterval);
    server.off('upgrade', upgradeHandler);
    consoleService.off('log', onLog);
    consoleService.off('clear', onClear);
    consoleService.off('status', onStatus);

    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        try {
          client.terminate();
        } catch {
          // Ignore
        }
      }
    }

    return new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  };

  return { wss, close };
}

/**
 * Alias for setupConsoleWebSocket
 */
export function setupWebSocketServer(
  server: HttpServer,
  consoleService: ConsoleService,
  rconClient?: IRconClient
): WebSocketServer {
  const { wss } = setupConsoleWebSocket(server, consoleService, rconClient);
  return wss;
}

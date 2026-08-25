import * as http from 'node:http';
import { WebSocketServer } from 'ws';
import { ServerConfig, defaultConfig } from './config.js';
import { RconClient } from './rcon/rcon-client.js';
import { MockBedrockRconServer } from './rcon/mock-rcon-server.js';
import { PlayerService } from './services/player-service.js';
import { ConsoleService } from './services/console-service.js';
import { PropertiesService } from './services/properties-service.js';
import { FsService } from './services/fs-service.js';
import { setupConsoleWebSocket } from './routes/websocket.js';
import { createApp } from './app.js';
import { DeviceProxy } from './services/device-proxy.js';

export interface RunningServer {
  httpServer: http.Server;
  wss: WebSocketServer;
  rconClient: RconClient;
  playerService: PlayerService;
  consoleService: ConsoleService;
  propertiesService: PropertiesService;
  fsService: FsService;
  deviceProxy?: DeviceProxy;
  mockServer?: MockBedrockRconServer;
  port: number;
  close(): Promise<void>;
}

/**
 * Starts the Minecraft Bedrock Server Dashboard backend,
 * unifying REST API, static files, and real-time WebSocket services on a single port.
 */
export async function startServer(customConfig?: Partial<ServerConfig>): Promise<RunningServer> {
  const config: ServerConfig = { ...defaultConfig, ...customConfig };
  let mockServer: MockBedrockRconServer | undefined;

  // 1. In mock mode, spin up internal Mock RCON Server
  if (config.mockMode) {
    if (!customConfig?.rconHost || config.rconHost === 'host.docker.internal') {
      config.rconHost = '127.0.0.1';
    }
    mockServer = new MockBedrockRconServer({
      port: config.rconPort === 19132 ? 0 : config.rconPort,
      password: config.rconPassword,
      initialPlayers: ['Steve', 'Alex', 'ProGamer99'],
      initialWhitelist: ['Steve', 'Alex'],
      motd: 'Bedrock Dedicated Server (Mock)',
    });
    const boundRconPort = await mockServer.start();
    config.rconPort = boundRconPort;
  }

  // 2. Instantiate backend services
  const propertiesService = new PropertiesService();
  const fsService = new FsService();
  const rconClient = new RconClient({
    host: config.rconHost,
    port: config.rconPort,
    password: config.rconPassword,
    autoReconnect: true,
    reconnectIntervalMs: config.reconnectIntervalMs ?? (config.mockMode ? 200 : 2000),
  });

  // Attempt initial RCON connection (non-fatal if server is temporarily offline at startup)
  try {
    await rconClient.connect();
  } catch (err) {
    console.warn(`[RCON] Initial connection attempt failed: ${(err as Error).message}. Will reconnect on demand.`);
  }

  const playerService = new PlayerService({
    rconClient,
    config,
    propertiesService,
  });
  const deviceProxy = config.proxyEnabled
    ? new DeviceProxy({
      host: config.proxyHost,
      port: config.proxyPort,
      destinationHost: config.proxyDestinationHost,
      destinationPort: config.proxyDestinationPort,
      version: config.proxyVersion,
    })
    : undefined;
  if (deviceProxy) {
    await deviceProxy.start();
  }
  if (deviceProxy) {
    (playerService as PlayerService).setDeviceTelemetry?.(deviceProxy);
  }
  const consoleService = new ConsoleService(rconClient);

  // If mock server exists, pipe its logs directly to console service
  if (mockServer) {
    mockServer.on('log', (msg) => consoleService.addLog(msg, 'INFO'));
  }

  // 3. Create Express app
  const app = createApp({
    config,
    rconClient,
    playerService,
    consoleService,
    propertiesService,
    fsService,
  });

  // 4. Create Node HTTP server wrapping Express app
  const httpServer = http.createServer(app);

  // 5. Multiplex WebSocket server on the same HTTP server
  const { wss, close: closeWs } = setupConsoleWebSocket(httpServer, consoleService, rconClient);

  // 6. Bind to HTTP port
  const host = config.httpHost || '0.0.0.0';
  const boundPort = await new Promise<number>((resolve, reject) => {
    httpServer.on('error', reject);
    httpServer.listen(config.httpPort, host, () => {
      const addr = httpServer.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.httpPort;
      resolve(port);
    });
  });

  // 7. Idempotent Graceful Shutdown Controller
  let shutdownPromise: Promise<void> | null = null;

  const close = async (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = (async () => {
      // Close WebSocket server and clients
      try {
        await closeWs();
      } catch {
        // Ignore WS close errors
      }

      // Disconnect RCON client
      try {
        if (rconClient.isConnected()) {
          await rconClient.disconnect();
        }
      } catch {
        // Ignore disconnect errors
      }

      try {
        await deviceProxy?.close();
      } catch {
        // Ignore proxy shutdown errors
      }

      // Stop Mock server if running
      try {
        if (mockServer && mockServer.isRunning()) {
          await mockServer.stop();
        }
      } catch {
        // Ignore mock server stop errors
      }

      // Close HTTP server
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    })();

    return shutdownPromise;
  };

  return {
    httpServer,
    wss,
    rconClient,
    playerService,
    consoleService,
    propertiesService,
    fsService,
    mockServer,
    port: boundPort,
    close,
  };
}

// Direct CLI Execution
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') ||
    process.argv[1].endsWith('server.js') ||
    import.meta.url === `file://${process.argv[1]}`);

if (isMain) {
  startServer()
    .then((server) => {
      console.log(`[Dashboard] Minecraft Bedrock Dashboard running at http://localhost:${server.port}`);
      const shutdown = async () => {
        console.log('\n[Dashboard] Shutting down server...');
        await server.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[Dashboard] Fatal error starting dashboard server:', err);
      process.exit(1);
    });
}

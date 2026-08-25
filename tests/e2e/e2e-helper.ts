import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'os';
import { WebSocket } from 'ws';
import { startServer, RunningServer } from '../../src/backend/server.js';
import { ServerConfig } from '../../src/backend/config.js';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { DeviceProxy } from '../../src/backend/services/device-proxy.js';
import { MockBdsServer, MockBdsOptions } from './harness/mock-bds-server.js';
import { SyntheticBedrockClient } from './harness/synthetic-bedrock-client.js';

export { MockBdsServer, SyntheticBedrockClient };

export interface TestServerContext {
  server: RunningServer;
  baseUrl: string;
  wsUrl: string;
  tempDir: string;
  tempPropsPath: string;
  tempAllowlistPath: string;
  mockServer: MockBedrockRconServer;
  cleanup: () => Promise<void>;
}

export interface SetupTestServerOptions {
  customConfig?: Partial<ServerConfig>;
  initialProperties?: string;
  initialPlayers?: string[];
  initialWhitelist?: string[];
  motd?: string;
}

export interface BedrockProxyTestContext {
  server: RunningServer;
  mockBds: MockBdsServer;
  proxy: DeviceProxy | undefined;
  baseUrl: string;
  wsUrl: string;
  proxyPort: number;
  bdsPort: number;
  tempDir: string;
  cleanup: () => Promise<void>;
}

export interface SetupBedrockProxyOptions {
  customConfig?: Partial<ServerConfig>;
  mockBdsOptions?: MockBdsOptions;
  proxyPort?: number;
  bdsPort?: number;
  initialProperties?: string;
  motd?: string;
}

let basePortCounter = 20000 + ((process.pid * 137) % 25000) + Math.floor(Math.random() * 500);

export function allocatePortPair(): { proxyPort: number; bdsPort: number } {
  basePortCounter += 4;
  return { proxyPort: basePortCounter, bdsPort: basePortCounter + 1 };
}


/**
 * Boots a complete, isolated Minecraft Bedrock Dashboard server instance on an ephemeral port
 * with an attached MockBedrockRconServer and temporary directory.
 */
export async function setupTestServer(options: SetupTestServerOptions = {}): Promise<TestServerContext> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bedrock-e2e-'));
  const tempPropsPath = path.join(tempDir, 'server.properties');
  const tempAllowlistPath = path.join(tempDir, 'allowlist.json');

  const propertiesService = new PropertiesService();
  let initialPropertiesContent = options.initialProperties ?? propertiesService.generateDefaultPropertiesFile();

  // If a custom MOTD is provided, inject it into the properties file so getStatus() reads it
  if (options.motd && !options.initialProperties) {
    initialPropertiesContent = initialPropertiesContent.replace(
      /^server-name=.*/m,
      `server-name=${options.motd}`
    );
  }

  await fs.writeFile(tempPropsPath, initialPropertiesContent, 'utf-8');

  const server = await startServer({
    httpPort: 0,
    rconPort: 0,
    mockMode: true,
    serverPropertiesPath: tempPropsPath,
    allowlistPath: tempAllowlistPath,
    ...options.customConfig,
  });

  if (options.initialPlayers && server.mockServer) {
    server.mockServer.setOnlinePlayers(options.initialPlayers);
  }

  if (options.initialWhitelist && server.mockServer) {
    for (const p of options.initialWhitelist) {
      server.mockServer.addWhitelist(p);
    }
  }

  if (options.motd && server.mockServer) {
    server.mockServer.state.motd = options.motd;
  }

  const baseUrl = `http://127.0.0.1:${server.port}`;
  const wsUrl = `ws://127.0.0.1:${server.port}/ws/console`;

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await server.close();
    } catch {}
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  };

  return {
    server,
    baseUrl,
    wsUrl,
    tempDir,
    tempPropsPath,
    tempAllowlistPath,
    mockServer: server.mockServer!,
    cleanup,
  };
}

/**
 * Sets up a complete Bedrock UDP Proxy E2E test harness containing:
 * 1. Mock BDS Server (receiving UDP packets)
 * 2. Dashboard Server with active DeviceProxy (listening on proxyPort forwarding to bdsPort)
 * 3. Connected REST API & WebSocket interfaces
 */
export async function setupBedrockProxyTestContext(
  options: SetupBedrockProxyOptions = {}
): Promise<BedrockProxyTestContext> {
  const { proxyPort: defProxyPort, bdsPort: defBdsPort } = allocatePortPair();
  const proxyPort = options.proxyPort ?? defProxyPort;
  const bdsPort = options.bdsPort ?? defBdsPort;

  // 1. Boot Mock BDS Server
  const mockBds = new MockBdsServer({
    port: bdsPort,
    motd: options.motd ?? 'Mock Bedrock Dedicated Server 1.26.44',
    ...options.mockBdsOptions,
  });
  await mockBds.start();

  // 2. Setup Dashboard and DeviceProxy
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bedrock-proxy-e2e-'));
  const tempPropsPath = path.join(tempDir, 'server.properties');
  const tempAllowlistPath = path.join(tempDir, 'allowlist.json');

  const propertiesService = new PropertiesService();
  const initialPropertiesContent =
    options.initialProperties ??
    propertiesService.generateDefaultPropertiesFile().replace(/^server-port=.*/m, `server-port=${bdsPort}`);

  await fs.writeFile(tempPropsPath, initialPropertiesContent, 'utf-8');

  const server = await startServer({
    httpPort: 0,
    rconPort: 0,
    mockMode: true,
    serverPropertiesPath: tempPropsPath,
    allowlistPath: tempAllowlistPath,
    proxyEnabled: true,
    proxyHost: '127.0.0.1',
    proxyPort: proxyPort,
    proxyDestinationHost: '127.0.0.1',
    proxyDestinationPort: bdsPort,
    proxyVersion: '1.26.40',
    ...options.customConfig,
  });

  const baseUrl = `http://127.0.0.1:${server.port}`;
  const wsUrl = `ws://127.0.0.1:${server.port}/ws/console`;

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await server.close();
    } catch {}
    try {
      await mockBds.close();
    } catch {}
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  };

  return {
    server,
    mockBds,
    proxy: server.deviceProxy,
    baseUrl,
    wsUrl,
    proxyPort,
    bdsPort,
    tempDir,
    cleanup,
  };
}

export interface TestWsClient {
  ws: WebSocket;
  messages: any[];
  waitForOpen(): Promise<void>;
  waitForMessage(predicate: (msg: any) => boolean, timeoutMs?: number): Promise<any>;
  waitForType(type: string, timeoutMs?: number): Promise<any>;
  sendJson(obj: any): void;
  close(): Promise<number>;
}

/**
 * Creates an instrumented WebSocket client connected to the dashboard server.
 */
export async function createTestWsClient(wsUrl: string): Promise<TestWsClient> {
  const ws = new WebSocket(wsUrl);
  const messages: any[] = [];
  const listeners: Array<(msg: any) => void> = [];

  ws.on('message', (data) => {
    try {
      const parsed = JSON.parse(data.toString());
      messages.push(parsed);
      for (const listener of [...listeners]) {
        listener(parsed);
      }
    } catch {
      // Non-JSON frames
      messages.push({ __raw: data.toString() });
    }
  });

  const waitForOpen = (): Promise<void> => {
    if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
  };

  const waitForMessage = (predicate: (msg: any) => boolean, timeoutMs: number = 5000): Promise<any> => {
    // Check already received messages
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = listeners.indexOf(listener);
        if (idx !== -1) listeners.splice(idx, 1);
        reject(new Error(`Timeout waiting for WebSocket message after ${timeoutMs}ms. Received: ${JSON.stringify(messages)}`));
      }, timeoutMs);

      const listener = (msg: any) => {
        if (predicate(msg)) {
          clearTimeout(timer);
          const idx = listeners.indexOf(listener);
          if (idx !== -1) listeners.splice(idx, 1);
          resolve(msg);
        }
      };

      listeners.push(listener);
    });
  };

  const waitForType = (type: string, timeoutMs: number = 5000): Promise<any> => {
    return waitForMessage((m) => m.type === type, timeoutMs);
  };

  const sendJson = (obj: any) => {
    ws.send(JSON.stringify(obj));
  };

  const close = (): Promise<number> => {
    if (ws.readyState === WebSocket.CLOSED) return Promise.resolve(1000);
    return new Promise((resolve) => {
      ws.once('close', (code) => resolve(code));
      ws.close();
    });
  };

  await waitForOpen();

  return {
    ws,
    messages,
    waitForOpen,
    waitForMessage,
    waitForType,
    sendJson,
    close,
  };
}

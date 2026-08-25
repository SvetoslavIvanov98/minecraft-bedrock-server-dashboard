import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'os';
import { createApp } from '../../src/backend/app.js';
import { ConsoleService } from '../../src/backend/services/console-service.js';
import { PlayerService } from '../../src/backend/services/player-service.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { ApiClient, ApiError } from '../../src/frontend/scripts/api.js';
import { WebSocketClient } from '../../src/frontend/scripts/websocket-client.js';
import { stateStore } from '../../src/frontend/scripts/state.js';

describe('Adversarial Suite M3: Static Hosting, SPA Fallback, API Client & WebSocket Client', () => {
  let tempPublicDir: string;
  let httpServer: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    // Create temporary mock public directory with standard assets
    tempPublicDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bedrock-m3-challenger-'));

    // 1. index.html
    await fs.writeFile(
      path.join(tempPublicDir, 'index.html'),
      '<!DOCTYPE html><html><head><title>Minecraft Bedrock Dashboard</title></head><body><div id="app">SPA Root</div></body></html>',
      'utf-8'
    );

    // 2. CSS assets
    const stylesDir = path.join(tempPublicDir, 'styles');
    await fs.mkdir(stylesDir, { recursive: true });
    await fs.writeFile(path.join(stylesDir, 'main.css'), ':root { --accent: #3b82f6; } body { margin: 0; }', 'utf-8');
    await fs.writeFile(path.join(stylesDir, 'components.css'), '.btn { padding: 8px 16px; }', 'utf-8');
    await fs.writeFile(path.join(stylesDir, 'glassmorphism.css'), '.glass { backdrop-filter: blur(12px); }', 'utf-8');
    await fs.writeFile(path.join(stylesDir, 'console.css'), '.terminal { font-family: monospace; }', 'utf-8');
    await fs.writeFile(path.join(stylesDir, 'players.css'), '.player-card { display: flex; }', 'utf-8');
    await fs.writeFile(path.join(stylesDir, 'settings.css'), '.settings-form { display: grid; }', 'utf-8');

    // 3. JS scripts
    const scriptsDir = path.join(tempPublicDir, 'scripts');
    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.writeFile(path.join(scriptsDir, 'app.js'), 'console.log("App init");', 'utf-8');
    await fs.writeFile(path.join(scriptsDir, 'api.js'), 'export const client = {};', 'utf-8');

    // Setup mock services
    const { EventEmitter } = await import('events');
    const mockRcon = new EventEmitter() as any;
    mockRcon.isConnected = () => false;
    mockRcon.execute = async () => '';
    const consoleService = new ConsoleService(mockRcon);
    const playerService = new PlayerService({ config: {} as any, propertiesService: new PropertiesService() });

    const app = createApp({
      playerService,
      consoleService,
      publicDir: tempPublicDir,
    });

    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = httpServer.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    try {
      await fs.rm(tempPublicDir, { recursive: true, force: true });
    } catch {}
  });

  // ==========================================================================
  // SECTION 1: Static Hosting Concurrency, MIME Types, CORS & Caching Headers
  // ==========================================================================
  describe('1. Static File Serving & Concurrency Stress', () => {
    it('serves 60 concurrent static requests across CSS, JS, and HTML without dropped connections or socket hangup', async () => {
      const assetPaths = [
        '/',
        '/index.html',
        '/styles/main.css',
        '/styles/components.css',
        '/styles/glassmorphism.css',
        '/styles/console.css',
        '/styles/players.css',
        '/styles/settings.css',
        '/scripts/app.js',
        '/scripts/api.js',
      ];

      const burstRequests = Array.from({ length: 60 }, (_, idx) => {
        const asset = assetPaths[idx % assetPaths.length];
        return fetch(`${baseUrl}${asset}`).then(async (res) => {
          expect(res.status).toBe(200);
          const body = await res.text();
          expect(body.length).toBeGreaterThan(0);
          return { asset, status: res.status, len: body.length };
        });
      });

      const results = await Promise.all(burstRequests);
      expect(results).toHaveLength(60);
    });

    it('verifies strict MIME Content-Type headers for HTML, CSS, and JS assets', async () => {
      // HTML
      const htmlRes = await fetch(`${baseUrl}/index.html`);
      expect(htmlRes.headers.get('Content-Type')).toContain('text/html');

      // CSS
      const cssRes = await fetch(`${baseUrl}/styles/main.css`);
      expect(cssRes.headers.get('Content-Type')).toContain('text/css');

      // JavaScript
      const jsRes = await fetch(`${baseUrl}/scripts/app.js`);
      const jsType = jsRes.headers.get('Content-Type') || '';
      expect(jsType.includes('javascript') || jsType.includes('text/javascript')).toBe(true);
    });

    it('verifies CORS headers on static and API responses', async () => {
      // CORS on static
      const staticRes = await fetch(`${baseUrl}/styles/main.css`, {
        headers: { Origin: 'http://localhost:3000' },
      });
      expect(staticRes.headers.get('access-control-allow-origin')).toBe('*');

      // CORS on API
      const apiRes = await fetch(`${baseUrl}/api/status`, {
        headers: { Origin: 'http://localhost:3000' },
      });
      expect(apiRes.headers.get('access-control-allow-origin')).toBe('*');

      // CORS OPTIONS Preflight
      const optionsRes = await fetch(`${baseUrl}/api/status`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:3000',
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'Content-Type',
        },
      });
      expect(optionsRes.status).toBe(204);
      expect(optionsRes.headers.get('access-control-allow-origin')).toBe('*');
    });

    it('verifies caching headers (ETag, Last-Modified) and handles 304 Not Modified conditional GET', async () => {
      const initialRes = await fetch(`${baseUrl}/styles/main.css`);
      expect(initialRes.status).toBe(200);
      const etag = initialRes.headers.get('ETag');
      const lastModified = initialRes.headers.get('Last-Modified');

      expect(etag).toBeTruthy();

      // Conditional GET with If-None-Match
      if (etag) {
        const cachedRes = await fetch(`${baseUrl}/styles/main.css`, {
          headers: { 'If-None-Match': etag, 'Cache-Control': 'max-age=0' },
        });
        expect(cachedRes.status).toBe(304);
        const text = await cachedRes.text();
        expect(text).toBe('');
      }

      // Conditional GET with If-Modified-Since
      if (lastModified) {
        const cachedModRes = await fetch(`${baseUrl}/styles/main.css`, {
          headers: { 'If-Modified-Since': lastModified, 'Cache-Control': 'max-age=0' },
        });
        expect(cachedModRes.status).toBe(304);
      }
    });

    it('handles non-existent static asset gracefully via SPA fallback or 404', async () => {
      // GET on non-existent static path hits SPA fallback index.html
      const missingCssRes = await fetch(`${baseUrl}/styles/non-existent-theme.css`);
      expect(missingCssRes.status).toBe(200);
      expect(missingCssRes.headers.get('Content-Type')).toContain('text/html');
      const htmlBody = await missingCssRes.text();
      expect(htmlBody).toContain('SPA Root');

      // POST on non-existent static path returns 404
      const postMissingRes = await fetch(`${baseUrl}/styles/non-existent-theme.css`, {
        method: 'POST',
      });
      expect(postMissingRes.status).toBe(404);
    });

    it('resists directory traversal attempts outside publicDir', async () => {
      const traversalRes = await fetch(`${baseUrl}/../../package.json`);
      // Express either normalizes and serves index.html or returns 404/403, but MUST NEVER leak package.json content
      const text = await traversalRes.text();
      expect(text).not.toContain('"name": "minecraft-bedrock-server-dashboard"');
    });
  });

  // ==========================================================================
  // SECTION 2: SPA Deep Link Routing vs API 404 Isolation
  // ==========================================================================
  describe('2. SPA Deep Linking & API Route Isolation', () => {
    it('serves index.html with 200 OK for all standard dashboard deep links', async () => {
      const deepLinks = [
        '/overview',
        '/players',
        '/console',
        '/settings',
        '/unknown/arbitrary/nested/route',
        '/overview?filter=active&sort=desc#metrics',
      ];

      for (const link of deepLinks) {
        const res = await fetch(`${baseUrl}${link}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('text/html');
        const text = await res.text();
        expect(text).toContain('<title>Minecraft Bedrock Dashboard</title>');
        expect(text).toContain('SPA Root');
      }
    });

    it('strictly returns JSON 404 for all unmatched /api routes across multiple HTTP methods', async () => {
      const testCases = [
        { path: '/api', method: 'GET' },
        { path: '/api/', method: 'GET' },
        { path: '/api/unknown', method: 'GET' },
        { path: '/api/v1/players', method: 'GET' },
        { path: '/api/players/nonexistent_action', method: 'POST' },
        { path: '/api/settings/sub_key', method: 'PUT' },
        { path: '/api/console/unknown_subroute', method: 'DELETE' },
        { path: '/api/deep/nested/path/error', method: 'PATCH' },
      ];

      for (const tc of testCases) {
        const res = await fetch(`${baseUrl}${tc.path}`, { method: tc.method });
        expect(res.status).toBe(404);
        expect(res.headers.get('Content-Type')).toContain('application/json');

        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toContain('not found');
        // Critical: MUST NOT contain HTML index.html
        expect(JSON.stringify(body)).not.toContain('<!DOCTYPE html>');
      }
    });
  });

  // ==========================================================================
  // SECTION 3: Frontend API Client (ApiClient) Adversarial Fault Testing
  // ==========================================================================
  describe('3. API Client Error Resilience & Edge Cases', () => {
    let client: ApiClient;
    const originalFetch = global.fetch;

    beforeEach(() => {
      client = new ApiClient('/api');
    });

    afterEach(() => {
      global.fetch = originalFetch;
      vi.restoreAllMocks();
    });

    it('correctly maps HTTP 500, 502, 503, 504 server errors to ApiError with status and message', async () => {
      const errorStatuses = [
        { status: 500, json: { success: false, error: 'Internal database failure' }, expectedMsg: 'Internal database failure' },
        { status: 502, json: { message: 'Bad Gateway upstream BDS unreachable' }, expectedMsg: 'Bad Gateway upstream BDS unreachable' },
        { status: 503, json: { success: false, error: 'RCON connection unavailable' }, expectedMsg: 'RCON connection unavailable' },
        { status: 504, json: { success: false, error: 'Gateway timeout waiting for RCON' }, expectedMsg: 'Gateway timeout waiting for RCON' },
      ];

      for (const tc of errorStatuses) {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: tc.status,
          statusText: 'Error',
          json: async () => tc.json,
        });

        try {
          await client.getStatus();
          expect.fail(`Should have thrown ApiError for HTTP ${tc.status}`);
        } catch (err: any) {
          expect(err).toBeInstanceOf(ApiError);
          expect(err.status).toBe(tc.status);
          expect(err.message).toBe(tc.expectedMsg);
        }
      }
    });

    it('gracefully handles non-JSON / HTML error pages from reverse proxies (e.g. Cloudflare / Nginx 502)', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        json: async () => {
          throw new Error('Unexpected token < in JSON at position 0');
        },
      });

      try {
        await client.getStatus();
        expect.fail('Should have thrown ApiError');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ApiError);
        expect(err.status).toBe(502);
        expect(err.message).toContain('HTTP 502: Bad Gateway');
      }
    });

    it('handles request timeout using timeoutMs option and throws 408 ApiError', async () => {
      // Mock fetch simulating AbortController abort
      global.fetch = vi.fn().mockImplementation((_url, options) => {
        return new Promise((_, reject) => {
          const signal = options?.signal;
          if (signal) {
            signal.addEventListener('abort', () => {
              const domErr = new DOMException('The operation was aborted.', 'AbortError');
              reject(domErr);
            });
          }
        });
      });

      try {
        await (client as any).request('/status', { timeoutMs: 50 });
        expect.fail('Should have thrown timeout ApiError');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ApiError);
        expect(err.status).toBe(408);
        expect(err.message).toContain('timeout after 50ms');
      }
    });

    it('handles raw network errors (connection refused / offline) and wraps in ApiError with status 0', async () => {
      global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

      try {
        await client.getStatus();
        expect.fail('Should have thrown ApiError');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ApiError);
        expect(err.status).toBe(0);
        expect(err.message).toContain('Failed to fetch');
      }
    });

    it('automatically attaches Content-Type: application/json for mutation endpoints', async () => {
      let capturedHeaders: any;
      let capturedBody: any;

      global.fetch = vi.fn().mockImplementation((_url, options) => {
        capturedHeaders = options.headers;
        capturedBody = options.body;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        });
      });

      // 1. kickPlayer
      await client.kickPlayer('Griefer', 'Spamming');
      expect(capturedHeaders['Content-Type']).toBe('application/json');
      expect(JSON.parse(capturedBody)).toEqual({ player: 'Griefer', reason: 'Spamming' });

      // 2. saveSettings
      await client.saveSettings({ properties: { 'server-name': 'NewName' } });
      expect(capturedHeaders['Content-Type']).toBe('application/json');
      expect(JSON.parse(capturedBody)).toEqual({ properties: { 'server-name': 'NewName' } });

      // 3. executeConsoleCommand
      await client.executeConsoleCommand('list');
      expect(capturedHeaders['Content-Type']).toBe('application/json');
      expect(JSON.parse(capturedBody)).toEqual({ command: 'list' });
    });

    it('validates query parameter encoding in getConsoleLogs(limit)', async () => {
      let capturedUrl = '';
      global.fetch = vi.fn().mockImplementation((url) => {
        capturedUrl = url;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ logs: [] }),
        });
      });

      await client.getConsoleLogs(50);
      expect(capturedUrl).toBe('/api/console/logs?limit=50');

      await client.getConsoleLogs();
      expect(capturedUrl).toBe('/api/console/logs');
    });
  });

  // ==========================================================================
  // SECTION 4: Frontend WebSocket Client (WebSocketClient) Adversarial Suite
  // ==========================================================================
  describe('4. WebSocket Client Reconnection, Backoff, Ping/Pong & Jitter', () => {
    let wsClient: WebSocketClient;
    let mockWsInstances: any[];

    class MockWebSocket {
      public static OPEN = 1;
      public static CLOSED = 3;
      public static CONNECTING = 0;

      public readyState: number = MockWebSocket.CONNECTING;
      public url: string;
      public onopen: (() => void) | null = null;
      public onmessage: ((event: { data: string }) => void) | null = null;
      public onclose: ((event: { code: number; reason: string }) => void) | null = null;
      public onerror: ((error: any) => void) | null = null;
      public sentData: string[] = [];

      constructor(url: string) {
        this.url = url;
        mockWsInstances.push(this);
      }

      public open() {
        this.readyState = MockWebSocket.OPEN;
        if (this.onopen) this.onopen();
      }

      public send(data: string) {
        this.sentData.push(data);
      }

      public triggerMessage(data: any) {
        if (this.onmessage) {
          this.onmessage({ data: typeof data === 'string' ? data : JSON.stringify(data) });
        }
      }

      public close(code: number = 1000, reason: string = 'Normal closure') {
        this.readyState = MockWebSocket.CLOSED;
        if (this.onclose) {
          this.onclose({ code, reason });
        }
      }
    }

    beforeEach(() => {
      mockWsInstances = [];
      // Setup browser-like globals
      (global as any).window = {
        location: { protocol: 'http:', host: 'localhost:8080' },
        setInterval: (fn: Function, ms: number) => setInterval(fn, ms) as any,
        clearInterval: (id: any) => clearInterval(id),
        setTimeout: (fn: Function, ms: number) => setTimeout(fn, ms) as any,
        clearTimeout: (id: any) => clearTimeout(id),
      };
      (global as any).WebSocket = MockWebSocket;
      wsClient = new WebSocketClient();
    });

    afterEach(() => {
      wsClient.disconnect();
      delete (global as any).window;
      delete (global as any).WebSocket;
      vi.restoreAllMocks();
    });

    it('connects to ws://localhost:8080/ws/console and updates stateStore to connected', () => {
      wsClient.connect();
      expect(mockWsInstances).toHaveLength(1);
      const mockWs = mockWsInstances[0];
      expect(mockWs.url).toBe('ws://localhost:8080/ws/console');
      expect(stateStore.getState().wsStatus).toBe('connecting');

      mockWs.open();
      expect(stateStore.getState().wsStatus).toBe('connected');
      expect(wsClient.isConnected()).toBe(true);
    });

    it('handles rapid server disconnect and schedules exponential backoff with jitter', () => {
      vi.useFakeTimers();

      wsClient.connect();
      const ws1 = mockWsInstances[0];
      ws1.open();
      expect(stateStore.getState().wsStatus).toBe('connected');

      // Server closes socket abruptly
      ws1.close(1006, 'Abrupt drop');
      expect(stateStore.getState().wsStatus).toBe('disconnected');

      // Trigger backoff timer (1st reconnect attempt ~ 800ms - 1200ms)
      vi.advanceTimersByTime(1500);

      expect(mockWsInstances).toHaveLength(2);
      expect(stateStore.getState().wsStatus).toBe('reconnecting');

      const ws2 = mockWsInstances[1];
      // 2nd disconnect
      ws2.close(1006, 'Drop 2');

      // 2nd reconnect attempt backoff ~ 1200ms - 1800ms
      vi.advanceTimersByTime(2500);
      expect(mockWsInstances).toHaveLength(3);

      // Reconnection succeeds
      mockWsInstances[2].open();
      expect(stateStore.getState().wsStatus).toBe('connected');

      vi.useRealTimers();
    });

    it('cancels reconnection and cleans up timers on intentional disconnect()', () => {
      vi.useFakeTimers();

      wsClient.connect();
      const ws = mockWsInstances[0];
      ws.open();

      // Drop connection
      ws.close(1006, 'Drop');
      expect(stateStore.getState().wsStatus).toBe('disconnected');

      // Call intentional disconnect
      wsClient.disconnect();
      expect(stateStore.getState().wsStatus).toBe('disconnected');

      // Advance timers past reconnect interval
      vi.advanceTimersByTime(10000);

      // No new WebSocket instances should have been created
      expect(mockWsInstances).toHaveLength(1);

      vi.useRealTimers();
    });

    it('sends periodic ping messages on heartbeat interval', () => {
      vi.useFakeTimers();

      wsClient.connect();
      const ws = mockWsInstances[0];
      ws.open();

      // Advance 25 seconds (heartbeat interval)
      vi.advanceTimersByTime(25000);

      expect(ws.sentData).toContain(JSON.stringify({ type: 'ping' }));

      // Advance another 25 seconds
      vi.advanceTimersByTime(25000);
      const pingCount = ws.sentData.filter((d: string) => d === JSON.stringify({ type: 'ping' })).length;
      expect(pingCount).toBe(2);

      vi.useRealTimers();
    });

    it('sendCommand tracks in-flight request by requestId and resolves upon matching command_result', async () => {
      wsClient.connect();
      const ws = mockWsInstances[0];
      ws.open();

      const cmdPromise = wsClient.sendCommand('time set day');

      expect(ws.sentData).toHaveLength(1);
      const sentPayload = JSON.parse(ws.sentData[0]);
      expect(sentPayload.type).toBe('command');
      expect(sentPayload.command).toBe('time set day');
      expect(sentPayload.requestId).toMatch(/^req_\d+_\d+$/);

      // Simulate server returning matching result
      ws.triggerMessage({
        type: 'command_result',
        requestId: sentPayload.requestId,
        command: 'time set day',
        output: 'Set the time to 1000',
        success: true,
        timestamp: Date.now(),
      });

      const result = await cmdPromise;
      expect(result.success).toBe(true);
      expect(result.output).toBe('Set the time to 1000');
    });

    it('sendCommand rejects with timeout error when server does not respond within timeoutMs', async () => {
      wsClient.connect();
      const ws = mockWsInstances[0];
      ws.open();

      const cmdPromise = wsClient.sendCommand('laggy_command', 100);

      await expect(cmdPromise).rejects.toThrow("Command 'laggy_command' timed out after 100ms");
    });

    it('sendCommand rejects immediately when WebSocket is not connected', async () => {
      await expect(wsClient.sendCommand('help')).rejects.toThrow('WebSocket is not connected');
    });

    it('dispatches incoming status, log, history, and clear messages to stateStore correctly', () => {
      wsClient.connect();
      const ws = mockWsInstances[0];
      ws.open();

      // 1. status message
      ws.triggerMessage({
        type: 'status',
        online: true,
        timestamp: Date.now(),
      });
      expect(stateStore.getState().serverStatus.online).toBe(true);

      // 2. history message
      const mockLogs = [
        { id: '1', timestamp: Date.now(), level: 'INFO' as const, message: 'Server started', raw: 'Server started' },
      ];
      ws.triggerMessage({
        type: 'history',
        logs: mockLogs,
      });
      expect(stateStore.getState().consoleLogs).toHaveLength(1);

      // 3. log message
      ws.triggerMessage({
        type: 'log',
        id: '2',
        timestamp: Date.now(),
        level: 'WARN',
        message: 'High latency detected',
        raw: 'High latency detected',
      });
      expect(stateStore.getState().consoleLogs).toHaveLength(2);
      expect(stateStore.getState().consoleLogs[1].message).toBe('High latency detected');

      // 4. clear message
      ws.triggerMessage({
        type: 'clear',
        timestamp: Date.now(),
      });
      expect(stateStore.getState().consoleLogs).toHaveLength(0);
    });

    it('safely ignores malformed JSON messages without crashing or corrupting stateStore', () => {
      wsClient.connect();
      const ws = mockWsInstances[0];
      ws.open();

      // Suppress console.error for expected test output
      const originalConsoleError = console.error;
      console.error = vi.fn();

      ws.triggerMessage('INVALID_NON_JSON_CORRUPTED_PAYLOAD {{[[');
      expect(stateStore.getState().wsStatus).toBe('connected');

      console.error = originalConsoleError;
    });
  });
});

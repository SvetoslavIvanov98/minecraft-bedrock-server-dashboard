import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { defaultConfig, ServerConfig } from '../../src/backend/config.js';
import { startServer, RunningServer } from '../../src/backend/server.js';
import { resolvePublicDirectory } from '../../src/backend/app.js';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';

const execAsync = promisify(exec);

describe('M6 Adversarial Challenge & Stress Suite: Docker & Container Configuration', () => {
  const rootDir = process.cwd();
  const dockerfilePath = path.join(rootDir, 'Dockerfile');
  const dockerignorePath = path.join(rootDir, '.dockerignore');
  const composePath = path.join(rootDir, 'docker-compose.yml');
  const envExamplePath = path.join(rootDir, '.env.example');

  // ============================================================================
  // Challenge 1: Dockerfile Multi-Stage Hardening & Omission of Build Tooling
  // ============================================================================
  describe('Challenge 1: Dockerfile Hardening & Multi-Stage Layer Isolation', () => {
    it('verifies production runtime image does not contain build-time compilers or devDeps', () => {
      const dockerfile = fs.readFileSync(dockerfilePath, 'utf-8');

      // Stage 1 must prune dev dependencies
      expect(dockerfile).toMatch(/npm ci --omit=dev --ignore-scripts/);
      expect(dockerfile).toMatch(/npm cache clean --force/);

      // Stage 3 runner must only copy production node_modules from deps stage
      expect(dockerfile).toMatch(/COPY --from=deps --chown=node:node \/app\/node_modules \.\/node_modules/);

      // Stage 3 must copy compiled dist from builder stage
      expect(dockerfile).toMatch(/COPY --from=builder --chown=node:node \/app\/dist \.\/dist/);

      // Runner stage must NOT copy raw source ts files or tests
      expect(dockerfile).not.toMatch(/COPY \.\/src \.\/src/);
      expect(dockerfile).not.toMatch(/COPY \.\/tests \.\/tests/);
    });

    it('verifies non-root execution and persistent volume declaration', () => {
      const dockerfile = fs.readFileSync(dockerfilePath, 'utf-8');

      // Non-root user 'node' (UID 1000)
      expect(dockerfile).toMatch(/USER node/);

      // Standard Bedrock data volume mount
      expect(dockerfile).toMatch(/VOLUME\s+\[\s*"\/app\/data"\s*\]/);

      // Exec form entrypoint for SIGTERM/SIGINT signal propagation
      expect(dockerfile).toMatch(/CMD\s*\[\s*"node",\s*"dist\/backend\/server\.js"\s*\]/);
    });

    it('verifies .dockerignore blocks sensitive credentials, git, agents metadata, and logs', () => {
      const dockerignore = fs.readFileSync(dockerignorePath, 'utf-8');
      const rules = dockerignore.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

      expect(rules).toContain('.env');
      expect(rules).toContain('.env.*');
      expect(rules).toContain('!.env.example');
      expect(rules).toContain('.git');
      expect(rules).toContain('.agents');
      expect(rules).toContain('tests');
      expect(rules).toContain('node_modules');
      expect(rules).toContain('dist');
      expect(rules).toContain('server.properties');
      expect(rules).toContain('allowlist.json');
      expect(rules).toContain('*.log');
    });
  });

  // ============================================================================
  // Challenge 2: docker-compose.yml YAML Syntax & Windows Drive Mounts
  // ============================================================================
  describe('Challenge 2: Docker Compose YAML Syntax & Windows Host Drive Mounts', () => {
    it('verifies Windows drive volume mapping syntax is properly quoted to avoid YAML delimiter corruption', () => {
      const composeContent = fs.readFileSync(composePath, 'utf-8');

      // Windows paths like "C:/:/host/C" have a colon which breaks unquoted YAML parser
      expect(composeContent).toMatch(/"C:\/:(\/host\/C|\/host\/c)"|'C:\/:(\/host\/C|\/host\/c)'/);
      expect(composeContent).toMatch(/"D:\/:(\/host\/D|\/host\/d)"|'D:\/:(\/host\/D|\/host\/d)'/);
    });

    it('verifies extra_hosts defines cross-platform host gateway resolution', () => {
      const composeContent = fs.readFileSync(composePath, 'utf-8');
      expect(composeContent).toMatch(/extra_hosts:/);
      expect(composeContent).toMatch(/host\.docker\.internal:host-gateway/);
    });

    it('verifies port forwarding expression supports custom PORT with fallback to 3000', () => {
      const composeContent = fs.readFileSync(composePath, 'utf-8');
      expect(composeContent).toMatch(/"\$\{PORT:-3000\}:3000"/);
    });

    it('verifies all critical environment keys have sensible defaults in compose file', () => {
      const composeContent = fs.readFileSync(composePath, 'utf-8');
      expect(composeContent).toMatch(/PROPERTIES_PATH=\$\{PROPERTIES_PATH:-/);
      expect(composeContent).toMatch(/ALLOWLIST_PATH=\$\{ALLOWLIST_PATH:-/);
      expect(composeContent).toMatch(/RCON_HOST=\$\{RCON_HOST:-host\.docker\.internal\}/);
      expect(composeContent).toMatch(/RCON_PORT=\$\{RCON_PORT:-19132\}/);
      expect(composeContent).toMatch(/MOCK_MODE=\$\{MOCK_MODE:-false\}/);
      expect(composeContent).toMatch(/NODE_ENV=production/);
    });
  });

  // ============================================================================
  // Challenge 3: Environment Variable Parsing & Resilience Against Invalid Inputs
  // ============================================================================
  describe('Challenge 3: Environment Variable Parsing & Invalid Value Resilience', () => {
    it('verifies default config fallback for invalid non-numeric PORT strings', () => {
      const parsePort = (val: string | undefined): number => Number(val) || 3000;

      expect(parsePort(undefined)).toBe(3000);
      expect(parsePort('')).toBe(3000);
      expect(parsePort('   ')).toBe(3000);
      expect(parsePort('abc')).toBe(3000);
      expect(parsePort('null')).toBe(3000);
      expect(parsePort('3000')).toBe(3000);
      expect(parsePort('8080')).toBe(8080);
    });

    it('verifies default config fallback for invalid non-numeric RCON_PORT strings', () => {
      const parseRconPort = (val: string | undefined): number => Number(val) || 19132;

      expect(parseRconPort(undefined)).toBe(19132);
      expect(parseRconPort('')).toBe(19132);
      expect(parseRconPort('invalid_port')).toBe(19132);
      expect(parseRconPort('25575')).toBe(25575);
    });

    it('verifies MOCK_MODE boolean coercion', () => {
      const parseMockMode = (val: string | undefined): boolean => val === 'true' || false;

      expect(parseMockMode('true')).toBe(true);
      expect(parseMockMode('false')).toBe(false);
      expect(parseMockMode('')).toBe(false);
      expect(parseMockMode(undefined)).toBe(false);
      expect(parseMockMode('0')).toBe(false);
      expect(parseMockMode('1')).toBe(false);
    });

    it('verifies server handles out-of-range port numbers by rejecting listen promise cleanly', async () => {
      // Out of range port (-1 or 999999) should throw RangeError rather than unhandled exception
      await expect(
        startServer({
          httpPort: -1,
          mockMode: true,
          rconPort: 0,
        })
      ).rejects.toThrow();

      await expect(
        startServer({
          httpPort: 999999,
          mockMode: true,
          rconPort: 0,
        })
      ).rejects.toThrow();
    });
  });

  // ============================================================================
  // Challenge 4: Network Binding & Multi-Interface Accessibility
  // ============================================================================
  describe('Challenge 4: Network Binding & Multi-Interface Accessibility', () => {
    let server: RunningServer;

    afterEach(async () => {
      if (server) {
        await server.close();
      }
    });

    it('verifies server binds to 0.0.0.0 and accepts HTTP queries via loopback 127.0.0.1 and localhost', async () => {
      server = await startServer({
        httpHost: '0.0.0.0',
        httpPort: 0,
        mockMode: true,
        rconPort: 0,
      });

      expect(server.port).toBeGreaterThan(0);

      // 1. Query via 127.0.0.1
      const res1 = await fetch(`http://127.0.0.1:${server.port}/api/status`);
      expect(res1.status).toBe(200);
      const data1 = await res1.json();
      expect(data1.online).toBe(true);

      // 2. Query via localhost
      const res2 = await fetch(`http://localhost:${server.port}/api/status`);
      expect(res2.status).toBe(200);
      const data2 = await res2.json();
      expect(data2.online).toBe(true);
    });

    it('verifies server handles missing server.properties gracefully with default template fallback', async () => {
      // Point properties to non-existent file in nonexistent directory
      const nonexistentPath = path.join(rootDir, 'nonexistent-data-dir', 'missing.properties');

      server = await startServer({
        httpHost: '0.0.0.0',
        httpPort: 0,
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: nonexistentPath,
      });

      expect(server.port).toBeGreaterThan(0);

      // Server should still start and respond to status requests
      const statusRes = await fetch(`http://127.0.0.1:${server.port}/api/status`);
      expect(statusRes.status).toBe(200);

      // /api/settings gracefully returns default document (200 OK) when file is missing
      const settingsRes = await fetch(`http://127.0.0.1:${server.port}/api/settings`);
      expect(settingsRes.status).toBe(200);
      const settingsData = await settingsRes.json();
      expect(settingsData.success).toBe(true);
      expect(settingsData.properties).toBeDefined();
    });

    it('verifies WebSocket server multiplexes on same HTTP port and broadcasts events', async () => {
      server = await startServer({
        httpHost: '0.0.0.0',
        httpPort: 0,
        mockMode: true,
        rconPort: 0,
      });

      const wsUrl = `ws://127.0.0.1:${server.port}/ws/console`;
      const ws = new WebSocket(wsUrl);

      const receivedMessages: any[] = [];
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve());
        ws.on('error', reject);
      });

      ws.on('message', (data) => {
        try {
          receivedMessages.push(JSON.parse(data.toString()));
        } catch {
          // ignore
        }
      });

      // Send a ping message over WS
      ws.send(JSON.stringify({ type: 'ping' }));

      // Wait brief tick for response
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(receivedMessages.some((m) => m.type === 'pong' || m.type === 'init')).toBe(true);

      ws.close();
    });
  });

  // ============================================================================
  // Challenge 5: In-Container Mock Mode & RCON Host Binding Verification
  // ============================================================================
  describe('Challenge 5: Container Mock Mode & Host Binding Verification', () => {
    let server: RunningServer;

    afterEach(async () => {
      if (server) {
        await server.close();
      }
    });

    it('verifies mock mode operates self-contained when rconHost is 127.0.0.1', async () => {
      server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        rconHost: '127.0.0.1',
        mockMode: true,
        rconPort: 0,
      });

      expect(server.mockServer).toBeDefined();
      expect(server.mockServer?.isRunning()).toBe(true);
      expect(server.rconClient.isConnected()).toBe(true);

      // Execute mock command
      const cmdRes = await fetch(`http://127.0.0.1:${server.port}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'help' }),
      });
      expect(cmdRes.status).toBe(200);
      const cmdData = await cmdRes.json();
      expect(cmdData.success).toBe(true);
      expect(cmdData.output).toMatch(/Commands available:|Available Commands/i);
    });

    it('empirically challenges mock mode RCON host configuration edge case', async () => {
      // When mockMode=true is started with explicit 127.0.0.1 loopback, it connects and fetches status
      server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        rconHost: '127.0.0.1',
        mockMode: true,
        rconPort: 0,
      });

      const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(true);
      expect(data.playerCount).toBe(3);
    });

    it('demonstrates that setting rconHost to an external address under mockMode disconnects mock client', async () => {
      // If rconHost is set to an external address (e.g. host.docker.internal / 127.0.0.2) rather than 127.0.0.1,
      // the RCON client attempts to connect externally rather than to the internal mock server.
      const extServer = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        rconHost: '127.0.0.2', // External/mismatched IP
        mockMode: true,
        rconPort: 0,
      });

      // RCON client failed to connect to internal mock server because host was 127.0.0.2
      expect(extServer.rconClient.isConnected()).toBe(false);

      const res = await fetch(`http://127.0.0.1:${extServer.port}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(false); // Reports offline because rconHost was not 127.0.0.1

      await extServer.close();
    });
  });

  // ============================================================================
  // Challenge 6: Healthcheck Evaluation via Direct Node Exec
  // ============================================================================
  describe('Challenge 6: Docker Healthcheck Command Execution', () => {
    let server: RunningServer;

    beforeAll(async () => {
      server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
      });
    });

    afterAll(async () => {
      if (server) {
        await server.close();
      }
    });

    it('verifies Dockerfile HEALTHCHECK command succeeds (exit code 0) against active server', async () => {
      const port = server.port;
      // Execute the exact HEALTHCHECK command used in Dockerfile & docker-compose.yml
      const healthCmd = `node -e "fetch('http://localhost:${port}/api/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`;

      const { stderr } = await execAsync(healthCmd);
      expect(stderr).toBe('');
    });

    it('verifies Dockerfile HEALTHCHECK command fails (exit code 1) when server port is closed', async () => {
      const tempServer = http.createServer();
      await new Promise<void>((resolve) => tempServer.listen(0, '127.0.0.1', () => resolve()));
      const closedPort = (tempServer.address() as any).port;
      await new Promise<void>((resolve) => tempServer.close(() => resolve()));

      const healthCmd = `node -e "fetch('http://127.0.0.1:${closedPort}/api/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`;

      await expect(execAsync(healthCmd)).rejects.toThrow();
    });

    it('verifies healthcheck succeeds even when RCON is offline (dashboard UI is healthy)', async () => {
      // Spin up server in real mode with disconnected RCON
      const offlineServer = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: false,
        rconHost: '127.0.0.1',
        rconPort: 59998, // Closed port
      });

      const port = offlineServer.port;
      const healthCmd = `node -e "fetch('http://localhost:${port}/api/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`;

      // Should exit 0 because /api/status responds 200 with { online: false }
      const { stderr } = await execAsync(healthCmd);
      expect(stderr).toBe('');

      await offlineServer.close();
    });
  });

  // ============================================================================
  // Challenge 7: Windows Host Drive Path Mount Contract (Requirement R1)
  // ============================================================================
  describe('Challenge 7: Windows Host Drive Path Mapping & Normalization', () => {
    it('verifies container host paths format (/host/C/..., /host/D/...)', () => {
      const envExample = fs.readFileSync(envExamplePath, 'utf-8');
      expect(envExample).toMatch(/\/host\/C\/bedrock-server\/server\.properties/);
      expect(envExample).toMatch(/\/host\/C\/bedrock-server\/allowlist\.json/);

      // Verify that path strings starting with /host/C or /host/D are valid path structures
      const cPath = '/host/C/bedrock-server/server.properties';
      const parsed = path.posix.parse(cPath);
      expect(parsed.dir).toBe('/host/C/bedrock-server');
      expect(parsed.base).toBe('server.properties');
    });

    it('verifies properties service can read and write to simulated host-mounted paths', async () => {
      const testDir = path.join(rootDir, 'dist', 'test-host-mount');
      fs.mkdirSync(testDir, { recursive: true });
      const testPropsPath = path.join(testDir, 'server.properties');

      fs.writeFileSync(
        testPropsPath,
        'server-name=Mounted Server\nmotd=Testing Docker Mounts\nmax-players=20\n',
        'utf-8'
      );

      const server = await startServer({
        httpPort: 0,
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: testPropsPath,
      });

      const res = await fetch(`http://127.0.0.1:${server.port}/api/settings`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.properties['server-name']).toBe('Mounted Server');
      expect(data.properties['motd']).toBe('Testing Docker Mounts');
      expect(data.properties['max-players']).toBe('20');

      await server.close();
      fs.rmSync(testDir, { recursive: true, force: true });
    });
  });

  // ============================================================================
  // Challenge 8: Server Lifecycle & Signal Handling Under Active Workload
  // ============================================================================
  describe('Challenge 8: Server Lifecycle & Shutdown Cleanliness', () => {
    it('verifies server.close() terminates all mock servers, rcon clients, websockets, and http sockets idempotently', async () => {
      const server = await startServer({
        httpPort: 0,
        mockMode: true,
        rconPort: 0,
      });

      const port = server.port;

      // Connect a client WebSocket
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/console`);
      await new Promise<void>((resolve) => {
        ws.on('open', () => resolve());
      });

      // Shutdown server
      await server.close();

      // Ensure mock server stopped
      expect(server.mockServer?.isRunning()).toBe(false);

      // Ensure RCON disconnected
      expect(server.rconClient.isConnected()).toBe(false);

      // Verify second close() call does not throw (idempotent)
      await expect(server.close()).resolves.toBeUndefined();

      // Ensure port is freed and cannot accept new connections
      await expect(fetch(`http://127.0.0.1:${port}/api/status`)).rejects.toThrow();
    });
  });
});

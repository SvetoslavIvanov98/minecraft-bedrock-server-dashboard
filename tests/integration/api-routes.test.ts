import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'os';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { PlayerService } from '../../src/backend/services/player-service.js';
import { ConsoleService } from '../../src/backend/services/console-service.js';
import { createApp } from '../../src/backend/app.js';
import { ServerConfig } from '../../src/backend/config.js';

describe('Backend REST API Routes Integration', () => {
  let mockServer: MockBedrockRconServer;
  let rconClient: RconClient;
  let propertiesService: PropertiesService;
  let playerService: PlayerService;
  let consoleService: ConsoleService;
  let httpServer: http.Server;
  let baseUrl: string;
  let tempDir: string;
  let tempPropsPath: string;

  beforeAll(async () => {
    // 1. Setup temporary directory for server.properties
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bedrock-api-test-'));
    tempPropsPath = path.join(tempDir, 'server.properties');

    // 2. Start Mock Bedrock RCON Server
    mockServer = new MockBedrockRconServer({
      port: 0,
      password: 'testpassword',
      initialPlayers: ['Steve', 'Alex', 'ProGamer99'],
      initialWhitelist: ['Steve', 'Alex'],
      motd: 'Integration Test Bedrock Server',
    });
    const rconPort = await mockServer.start();

    // 3. Connect RCON Client
    rconClient = new RconClient({
      host: '127.0.0.1',
      port: rconPort,
      password: 'testpassword',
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
      rconPassword: 'testpassword',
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

    // 5. Create Express App and bind HTTP Server
    const app = createApp({
      config,
      rconClient,
      playerService,
      consoleService,
      propertiesService,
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

  describe('GET /api/status', () => {
    it('returns server online status and player counts', async () => {
      const res = await fetch(`${baseUrl}/api/status`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.online).toBe(true);
      expect(data.playerCount).toBe(3);
      expect(data.maxPlayers).toBeGreaterThanOrEqual(3);
      expect(typeof data.motd).toBe('string');
    });
  });

  describe('GET /api/players', () => {
    it('returns list of online, banned, and whitelisted players', async () => {
      const res = await fetch(`${baseUrl}/api/players`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(Array.isArray(data.online)).toBe(true);
      expect(data.online.some((p: any) => p.name === 'Steve')).toBe(true);
      expect(data.online.some((p: any) => p.name === 'Alex')).toBe(true);
      expect(Array.isArray(data.banned)).toBe(true);
      expect(Array.isArray(data.whitelist)).toBe(true);
      expect(data.whitelist).toContain('Steve');
    });
  });

  describe('POST /api/players/kick', () => {
    it('rejects request with 400 when player field is missing', async () => {
      const res = await fetch(`${baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
    });

    it('kicks an online player successfully', async () => {
      const res = await fetch(`${baseUrl}/api/players/kick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'ProGamer99', reason: 'Rule violation' }),
      });
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.message).toContain('Kicked ProGamer99');
    });
  });

  describe('POST /api/players/ban and /api/players/unban', () => {
    it('bans and unbans a player with 200 response', async () => {
      // 1. Ban Steve
      const banRes = await fetch(`${baseUrl}/api/players/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve', reason: 'Cheating' }),
      });
      expect(banRes.status).toBe(200);
      const banData = await banRes.json();
      expect(banData.success).toBe(true);

      // 2. Unban Steve
      const unbanRes = await fetch(`${baseUrl}/api/players/unban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve' }),
      });
      expect(unbanRes.status).toBe(200);
      const unbanData = await unbanRes.json();
      expect(unbanData.success).toBe(true);
    });

    it('rejects ban request with 400 when player is empty', async () => {
      const res = await fetch(`${baseUrl}/api/players/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: '   ' }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/players/whitelist', () => {
    it('rejects invalid action with 400', async () => {
      const res = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'invalid_action' }),
      });
      expect(res.status).toBe(400);
    });

    it('rejects add action without player name', async () => {
      const res = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add' }),
      });
      expect(res.status).toBe(400);
    });

    it('executes whitelist on, off, add, remove, reload successfully', async () => {
      // Whitelist on
      const onRes = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'on' }),
      });
      expect(onRes.status).toBe(200);
      expect((await onRes.json()).success).toBe(true);

      // Whitelist add
      const addRes = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', player: 'Notch' }),
      });
      expect(addRes.status).toBe(200);
      expect((await addRes.json()).success).toBe(true);

      // Whitelist remove
      const remRes = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove', player: 'Notch' }),
      });
      expect(remRes.status).toBe(200);
      expect((await remRes.json()).success).toBe(true);

      // Whitelist reload
      const relRes = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reload' }),
      });
      expect(relRes.status).toBe(200);
      expect((await relRes.json()).success).toBe(true);
    });
  });

  describe('GET and PUT /api/settings', () => {
    it('GET /api/settings returns properties dictionary and raw content', async () => {
      const res = await fetch(`${baseUrl}/api/settings`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);
      expect(typeof data.properties).toBe('object');
      expect(typeof data.raw).toBe('string');
      expect(data.properties['server-name']).toBeDefined();
    });

    it('PUT /api/settings rejects missing properties and raw with 400', async () => {
      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
    });

    it('PUT /api/settings rejects invalid schema values with 400', async () => {
      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'max-players': 'not-a-number',
            gamemode: 'invalid_mode',
          },
        }),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.validationErrors).toBeDefined();
      expect(data.validationErrors.length).toBeGreaterThanOrEqual(1);
    });

    it('PUT /api/settings updates structured properties and saves to disk', async () => {
      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Updated Bedrock Title',
            'max-players': '25',
            difficulty: 'hard',
          },
        }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.properties['server-name']).toBe('Updated Bedrock Title');
      expect(data.properties['max-players']).toBe('25');
      expect(data.properties['difficulty']).toBe('hard');

      // Verify persistence on disk
      const diskContent = await fs.readFile(tempPropsPath, 'utf-8');
      expect(diskContent).toContain('server-name=Updated Bedrock Title');
      expect(diskContent).toContain('max-players=25');
    });

    it('PUT /api/settings updates via raw text mode preserving comments', async () => {
      const rawConfig = `# Custom Header Comment
server-name=Raw Text Server
gamemode=survival
difficulty=normal
max-players=15
`;
      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: rawConfig }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.properties['server-name']).toBe('Raw Text Server');

      const diskContent = await fs.readFile(tempPropsPath, 'utf-8');
      expect(diskContent).toContain('# Custom Header Comment');
      expect(diskContent).toContain('server-name=Raw Text Server');
    });
  });

  describe('Console Endpoints', () => {
    it('POST /api/console/command executes commands and returns output', async () => {
      const res = await fetch(`${baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'help' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.output).toBeDefined();
    });

    it('POST /api/console/command rejects empty command with 400', async () => {
      const res = await fetch(`${baseUrl}/api/console/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: '  ' }),
      });
      expect(res.status).toBe(400);
    });

    it('GET /api/console/logs returns recent log list', async () => {
      const res = await fetch(`${baseUrl}/api/console/logs`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.logs)).toBe(true);
      expect(data.logs.length).toBeGreaterThan(0);
    });
  });

  describe('404 Handling', () => {
    it('returns 404 JSON for non-existent API routes', async () => {
      const res = await fetch(`${baseUrl}/api/non_existent_endpoint`);
      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.error).toContain('not found');
    });
  });
});

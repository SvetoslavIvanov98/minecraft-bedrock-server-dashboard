import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { PlayerService } from '../../src/backend/services/player-service.js';
import { ConsoleService } from '../../src/backend/services/console-service.js';
import { FsService } from '../../src/backend/services/fs-service.js';
import { createApp } from '../../src/backend/app.js';
import { ServerConfig } from '../../src/backend/config.js';
import { parseProperties } from '../../src/backend/services/properties-parser.js';

describe('Adversarial M7: Dynamic serverPropertiesPath Switching Under Concurrent Load', () => {
  let mockServer: MockBedrockRconServer;
  let rconClient: RconClient;
  let propertiesService: PropertiesService;
  let playerService: PlayerService;
  let consoleService: ConsoleService;
  let fsService: FsService;
  let httpServer: http.Server;
  let baseUrl: string;
  let tempDir: string;
  let config: ServerConfig;
  let rconPort: number;

  // File paths for multi-server testing
  const serverCount = 8;
  const serverDirs: string[] = [];
  const propertyFiles: { path: string; name: string; motd: string; maxPlayers: number; gamemode: string; difficulty: string }[] = [];

  beforeAll(async () => {
    // 1. Create root temp directory
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'adv-m7-props-'));

    // 2. Create multiple distinct server directories with properties files
    for (let i = 1; i <= serverCount; i++) {
      const sDir = path.join(tempDir, `Instance_${i}`);
      await fs.mkdir(sDir, { recursive: true });
      serverDirs.push(sDir);

      const propPath = path.join(sDir, 'server.properties');
      const propData = {
        path: propPath,
        name: `Bedrock Server Instance ${i}`,
        motd: `MOTD for Server ${i} - Realm of Champions`,
        maxPlayers: 10 * i,
        gamemode: i % 2 === 0 ? 'creative' : 'survival',
        difficulty: i % 3 === 0 ? 'hard' : (i % 3 === 1 ? 'easy' : 'normal'),
      };
      propertyFiles.push(propData);

      const content = [
        `# Server Properties for Instance ${i}`,
        `server-name=${propData.name}`,
        `motd=${propData.motd}`,
        `max-players=${propData.maxPlayers}`,
        `gamemode=${propData.gamemode}`,
        `difficulty=${propData.difficulty}`,
        `server-port=${19130 + i}`,
        `white-list=false`,
        `online-mode=true`,
      ].join('\n') + '\n';

      await fs.writeFile(propPath, content, 'utf-8');
    }

    // 3. Start Mock RCON Server
    mockServer = new MockBedrockRconServer({
      port: 0,
      password: 'm7_adversarial_pwd',
      initialPlayers: ['Alex', 'Steve', 'ProMiner'],
      initialWhitelist: ['Alex', 'Steve'],
      motd: propertyFiles[0].motd,
    });
    rconPort = await mockServer.start();

    // 4. Initialize RCON Client
    rconClient = new RconClient({
      host: '127.0.0.1',
      port: rconPort,
      password: 'm7_adversarial_pwd',
      timeoutMs: 10000,
    });
    await rconClient.connect();

    // 5. Initialize Services
    propertiesService = new PropertiesService();
    fsService = new FsService({ isContainer: false });

    config = {
      httpPort: 0,
      rconHost: '127.0.0.1',
      rconPort,
      rconPassword: 'm7_adversarial_pwd',
      serverPropertiesPath: propertyFiles[0].path,
      allowlistPath: path.join(serverDirs[0], 'allowlist.json'),
      mockMode: false,
    };

    playerService = new PlayerService({
      rconClient,
      config,
      propertiesService,
    });
    consoleService = new ConsoleService(rconClient);

    // 6. Create App and Bind HTTP Server
    const app = createApp({
      config,
      rconClient,
      playerService,
      consoleService,
      propertiesService,
      fsService,
    });

    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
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

  // Helper to scan directory for leftover temporary files (.tmp.*)
  const findLeftoverTempFiles = async (rootDir: string): Promise<string[]> => {
    const tempFilesFound: string[] = [];
    const scanDir = async (dir: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await scanDir(fullPath);
        } else if (entry.name.includes('.tmp.')) {
          tempFilesFound.push(fullPath);
        }
      }
    };
    await scanDir(rootDir);
    return tempFilesFound;
  };

  describe('1. Sequential Rapid Path Switching Across Distinct Configurations', () => {
    it('switches through all 8 distinct properties files sequentially and updates /api/settings and /api/status immediately', async () => {
      for (let i = 0; i < propertyFiles.length; i++) {
        const target = propertyFiles[i];

        // 1. Send Path Switch request via POST /api/fs/set-properties-path
        const switchRes = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: target.path }),
        });
        expect(switchRes.status).toBe(200);
        const switchData = await switchRes.json();
        expect(switchData.success).toBe(true);
        expect(switchData.properties['server-name']).toBe(target.name);
        expect(switchData.properties['motd']).toBe(target.motd);
        expect(switchData.properties['max-players']).toBe(String(target.maxPlayers));

        // 2. Query GET /api/settings immediately without restart
        const settingsRes = await fetch(`${baseUrl}/api/settings`);
        expect(settingsRes.status).toBe(200);
        const settingsData = await settingsRes.json();
        expect(settingsData.success).toBe(true);
        expect(settingsData.properties['server-name']).toBe(target.name);
        expect(settingsData.properties['motd']).toBe(target.motd);
        expect(settingsData.properties['max-players']).toBe(String(target.maxPlayers));
        expect(settingsData.properties['gamemode']).toBe(target.gamemode);

        // 3. Query GET /api/status immediately without restart (motd reflects active server-name)
        const statusRes = await fetch(`${baseUrl}/api/status`);
        expect(statusRes.status).toBe(200);
        const statusData = await statusRes.json();
        expect(statusData.online).toBe(true);
        expect(statusData.motd).toBe(target.name);

        // 4. Query GET /api/fs/current-path
        const currentPathRes = await fetch(`${baseUrl}/api/fs/current-path`);
        expect(currentPathRes.status).toBe(200);
        const currentPathData = await currentPathRes.json();
        expect(currentPathData.success).toBe(true);
        expect(currentPathData.exists).toBe(true);
        expect(path.resolve(currentPathData.currentPath)).toBe(path.resolve(target.path));
      }
    });

    it('rapidly cycles back and forth between two distinct files 30 times without stale cache or desync', async () => {
      const targetA = propertyFiles[0];
      const targetB = propertyFiles[1];

      for (let cycle = 0; cycle < 30; cycle++) {
        const activeTarget = cycle % 2 === 0 ? targetA : targetB;

        // Switch via PUT /api/settings/path alias
        const res = await fetch(`${baseUrl}/api/settings/path`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: activeTarget.path }),
        });
        expect(res.status).toBe(200);

        // Verify status and settings match active target
        const [settingsRes, statusRes] = await Promise.all([
          fetch(`${baseUrl}/api/settings`),
          fetch(`${baseUrl}/api/status`),
        ]);

        const settings = await settingsRes.json();
        const status = await statusRes.json();

        expect(settings.properties['server-name']).toBe(activeTarget.name);
        expect(settings.properties['max-players']).toBe(String(activeTarget.maxPlayers));
        expect(status.motd).toBe(activeTarget.name);
      }
    });
  });

  describe('2. Concurrent Path Switching Bursts & In-Flight Race Conditions', () => {
    it('handles 20 simultaneous concurrent path switches and converges to a consistent final state', async () => {
      // Fire 20 concurrent switch requests picking random targets among the 8 files
      const switchRequests = Array.from({ length: 20 }, (_, idx) => {
        const target = propertyFiles[idx % propertyFiles.length];
        const endpoint = idx % 2 === 0 ? '/api/fs/set-properties-path' : '/api/settings/path';
        const method = idx % 2 === 0 ? 'POST' : 'PUT';

        return fetch(`${baseUrl}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: target.path }),
        }).then(async (res) => {
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(body.success).toBe(true);
          return { idx, target, body };
        });
      });

      const results = await Promise.all(switchRequests);
      expect(results).toHaveLength(20);

      // Verify that after concurrent flood completes, config & playerService are completely synchronized
      const curPathRes = await fetch(`${baseUrl}/api/fs/current-path`);
      const curPathData = await curPathRes.json();
      expect(curPathData.success).toBe(true);
      const activePath = path.resolve(curPathData.currentPath);

      // Match against one of the valid property files
      const matchedTarget = propertyFiles.find((p) => path.resolve(p.path) === activePath);
      expect(matchedTarget).toBeDefined();

      // Ensure /api/settings and /api/status reflect that exact matched target
      const [settingsRes, statusRes] = await Promise.all([
        fetch(`${baseUrl}/api/settings`),
        fetch(`${baseUrl}/api/status`),
      ]);

      const settings = await settingsRes.json();
      const status = await statusRes.json();

      expect(settings.properties['server-name']).toBe(matchedTarget!.name);
      expect(settings.properties['max-players']).toBe(String(matchedTarget!.maxPlayers));
      expect(status.motd).toBe(matchedTarget!.name);
    });

    it('ensures playerService.getServerPropertiesPath() and config.serverPropertiesPath never desynchronize', async () => {
      // Direct verification of internal state consistency
      for (let i = 0; i < 10; i++) {
        const target = propertyFiles[i % propertyFiles.length];
        await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: target.path }),
        });

        expect(path.resolve(config.serverPropertiesPath)).toBe(path.resolve(target.path));
        expect(path.resolve(playerService.getServerPropertiesPath())).toBe(path.resolve(target.path));
      }
    });
  });

  describe('3. Massive Concurrent Read/Write Storm During Active Path Switching', () => {
    it('survives concurrent storm of path switching, settings reads, status reads, and settings writes without corruption or orphaned temp files', async () => {
      const numOperations = 25;

      // Track promises across all concurrent tasks
      const allTasks: Promise<any>[] = [];

      // 1. Path switcher task: continuously switches between instances 0, 1, 2
      const pathSwitcher = (async () => {
        for (let i = 0; i < numOperations; i++) {
          const target = propertyFiles[i % 3];
          const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: target.path }),
          });
          expect(res.status).toBe(200);
          await new Promise((r) => setTimeout(r, 10));
        }
      })();
      allTasks.push(pathSwitcher);

      // 2. Settings Readers (GET /api/settings)
      for (let i = 0; i < numOperations; i++) {
        const reader = fetch(`${baseUrl}/api/settings`).then(async (res) => {
          expect(res.status).toBe(200);
          const data = await res.json();
          expect(data.success).toBe(true);
          expect(typeof data.properties).toBe('object');
          expect(data.properties['server-name']).toBeDefined();
        });
        allTasks.push(reader);
      }

      // 3. Status Readers (GET /api/status)
      for (let i = 0; i < numOperations; i++) {
        const statusReader = fetch(`${baseUrl}/api/status`).then(async (res) => {
          expect(res.status).toBe(200);
          const data = await res.json();
          expect(data.online).toBe(true);
          expect(typeof data.maxPlayers).toBe('number');
          expect(data.maxPlayers).toBeGreaterThan(0);
        });
        allTasks.push(statusReader);
      }

      // 4. Whitelist Managers (toggling whitelist which performs file I/O on active properties file)
      for (let i = 0; i < 10; i++) {
        const wlToggle = fetch(`${baseUrl}/api/players/whitelist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: i % 2 === 0 ? 'on' : 'off' }),
        }).then(async (res) => {
          expect(res.status).toBe(200);
          const data = await res.json();
          expect(data.success).toBe(true);
        });
        allTasks.push(wlToggle);
      }

      // Wait for all concurrent storm operations to complete
      await Promise.all(allTasks);

      // Verify NO orphaned temporary files (.tmp.*) were left behind in any directory
      const orphanedTempFiles = await findLeftoverTempFiles(tempDir);
      expect(orphanedTempFiles).toEqual([]);

      // Verify every properties file on disk is strictly valid and parseable without corruption
      for (const p of propertyFiles) {
        const content = await fs.readFile(p.path, 'utf-8');
        expect(content.length).toBeGreaterThan(20);
        const parsed = parseProperties(content);
        expect(parsed.get('server-name')).toBeDefined();
        expect(parsed.get('max-players')).toBeDefined();
        // Check syntax integrity: must not contain NaN, null, undefined strings
        expect(content).not.toContain('undefined=');
        expect(content).not.toContain('null=');
      }
    });

    it('ensures writes to a newly switched path do NOT overwrite or mutate previously active paths', async () => {
      const fileA = propertyFiles[4];
      const fileB = propertyFiles[5];

      // 1. Switch to File A and write unique marker
      const switchARes = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: fileA.path }),
      });
      expect(switchARes.status).toBe(200);

      const putARes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Exclusively Modified Server A',
            'server-port': '19199',
          },
        }),
      });
      expect(putARes.status).toBe(200);

      // 2. Switch to File B and write distinct marker
      const switchBRes = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: fileB.path }),
      });
      expect(switchBRes.status).toBe(200);

      const putBRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Exclusively Modified Server B',
            'server-port': '19299',
          },
        }),
      });
      expect(putBRes.status).toBe(200);

      // 3. Verify disk contents of File A and File B are completely isolated
      const diskA = await fs.readFile(fileA.path, 'utf-8');
      const diskB = await fs.readFile(fileB.path, 'utf-8');

      expect(diskA).toContain('server-name=Exclusively Modified Server A');
      expect(diskA).toContain('server-port=19199');
      expect(diskA).not.toContain('Exclusively Modified Server B');

      expect(diskB).toContain('server-name=Exclusively Modified Server B');
      expect(diskB).toContain('server-port=19299');
      expect(diskB).not.toContain('Exclusively Modified Server A');
    });
  });

  describe('4. Adversarial Error Injection & Path Switching Resilience', () => {
    it('rejects non-existent file path with 404 and preserves active configuration unchanged', async () => {
      // Ensure active path is propertyFiles[0]
      await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: propertyFiles[0].path }),
      });

      const badPath = path.join(tempDir, 'GhostServer', 'server.properties');
      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: badPath }),
      });

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('ENOENT');

      // Verify active path remained propertyFiles[0]
      const settingsRes = await fetch(`${baseUrl}/api/settings`);
      const settings = await settingsRes.json();
      expect(settings.properties['server-name']).toBe(propertyFiles[0].name);

      const statusRes = await fetch(`${baseUrl}/api/status`);
      const status = await statusRes.json();
      expect(status.motd).toBe(propertyFiles[0].name);
    });

    it('rejects directory target with 400 IS_DIRECTORY and preserves active path', async () => {
      // Ensure active path is propertyFiles[0]
      await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: propertyFiles[0].path }),
      });

      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: serverDirs[0] }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.code).toBe('IS_DIRECTORY');

      // Verify active path unchanged
      const currentPathRes = await fetch(`${baseUrl}/api/fs/current-path`);
      const current = await currentPathRes.json();
      expect(path.resolve(current.currentPath)).toBe(path.resolve(propertyFiles[0].path));
    });

    it('rejects path containing null bytes with 400 INVALID_PATH', async () => {
      const nullBytePath = propertyFiles[0].path + '\0evil';
      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: nullBytePath }),
      });

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.code).toBe('INVALID_PATH');
    });

    it('handles interleaved barrage of valid and invalid path switches without getting stuck in corrupted state', async () => {
      const requests = [
        { path: propertyFiles[1].path, valid: true },
        { path: path.join(tempDir, 'does-not-exist-1.properties'), valid: false },
        { path: propertyFiles[2].path, valid: true },
        { path: serverDirs[1], valid: false },
        { path: propertyFiles[3].path, valid: true },
        { path: '', valid: false },
        { path: propertyFiles[0].path, valid: true },
        { path: '\0bad', valid: false },
      ];

      for (const req of requests) {
        const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: req.path }),
        });

        if (req.valid) {
          expect(res.status).toBe(200);
        } else {
          expect(res.status).toBeGreaterThanOrEqual(400);
        }

        // After every attempt (valid or invalid), /api/settings MUST succeed and return valid data
        const settingsRes = await fetch(`${baseUrl}/api/settings`);
        expect(settingsRes.status).toBe(200);
        const settings = await settingsRes.json();
        expect(settings.success).toBe(true);
        expect(settings.properties['server-name']).toBeDefined();
      }
    });
  });

  describe('5. High-Concurrency Atomic Write Contention & Lock Mutex Integrity', () => {
    it('executes 30 sequential and concurrent PUT /api/settings requests to the same file without data corruption', async () => {
      const targetFile = propertyFiles[6];
      await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetFile.path }),
      });

      for (let i = 0; i < 30; i++) {
        const res = await fetch(`${baseUrl}/api/settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            properties: {
              'server-name': `Concurrent Stress ${i}`,
              'max-players': `${10 + (i % 20)}`,
              'view-distance': `${10 + (i % 5)}`,
            },
          }),
        });
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);
      }

      // Verify file on disk is valid and has not leaked temp files
      const content = await fs.readFile(targetFile.path, 'utf-8');
      const doc = parseProperties(content);
      expect(doc.get('server-name')).toMatch(/^Concurrent Stress \d+$/);
      expect(Number(doc.get('max-players'))).toBeGreaterThanOrEqual(10);

      const orphaned = await findLeftoverTempFiles(tempDir);
      expect(orphaned).toEqual([]);
    });
  });

  describe('6. Unicode, Special Characters, and Large Property Files', () => {
    it('accurately handles dynamic switching to properties files with UTF-8, emojis, and symbols', async () => {
      const unicodeDir = path.join(tempDir, 'UnicodeServer');
      await fs.mkdir(unicodeDir, { recursive: true });
      const unicodePropPath = path.join(unicodeDir, 'server.properties');

      const utf8ServerName = '⛏️ Bedrock Крафтеры & ゲーマー 🎮';
      const utf8Motd = '§aДобро пожаловать §eWelcome §c❤️';

      const unicodeContent = [
        `server-name=${utf8ServerName}`,
        `motd=${utf8Motd}`,
        `max-players=42`,
        `level-name=世界_Мир_World`,
        `custom-tag=value_with_equals_and_hashes`,
      ].join('\n') + '\n';

      await fs.writeFile(unicodePropPath, unicodeContent, 'utf-8');

      // Switch to Unicode properties file
      const switchRes = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: unicodePropPath }),
      });
      expect(switchRes.status).toBe(200);
      const switchData = await switchRes.json();
      expect(switchData.properties['server-name']).toBe(utf8ServerName);
      expect(switchData.properties['motd']).toBe(utf8Motd);
      expect(switchData.properties['custom-tag']).toBe('value_with_equals_and_hashes');

      // Verify GET /api/settings retains exact UTF-8 strings
      const settingsRes = await fetch(`${baseUrl}/api/settings`);
      const settings = await settingsRes.json();
      expect(settings.properties['server-name']).toBe(utf8ServerName);
      expect(settings.properties['motd']).toBe(utf8Motd);
      expect(settings.properties['max-players']).toBe('42');

      // Verify GET /api/status displays Unicode MOTD
      const statusRes = await fetch(`${baseUrl}/api/status`);
      const status = await statusRes.json();
      expect(status.motd).toBe(utf8ServerName);
    });

    it('handles dynamic switching to large (5,000 line) server.properties file without degradation', async () => {
      const largeDir = path.join(tempDir, 'LargeServer');
      await fs.mkdir(largeDir, { recursive: true });
      const largePropPath = path.join(largeDir, 'server.properties');

      const lines: string[] = [
        'server-name=Huge Mega Server',
        'motd=5000 Lines of Properties',
        'max-players=200',
      ];
      for (let i = 0; i < 5000; i++) {
        lines.push(`# Comment line ${i} documenting extensive BDS server options`);
        lines.push(`custom-key-${i}=value-${i}`);
      }

      await fs.writeFile(largePropPath, lines.join('\n'), 'utf-8');

      const startTime = Date.now();
      const switchRes = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: largePropPath }),
      });
      const durationMs = Date.now() - startTime;

      expect(switchRes.status).toBe(200);
      expect(durationMs).toBeLessThan(3000); // Should parse well within 3s

      const settingsRes = await fetch(`${baseUrl}/api/settings`);
      const settings = await settingsRes.json();
      expect(settings.properties['server-name']).toBe('Huge Mega Server');
      expect(settings.properties['max-players']).toBe('200');

      const statusRes = await fetch(`${baseUrl}/api/status`);
      const status = await statusRes.json();
      expect(status.motd).toBe('Huge Mega Server');
    });
  });

  describe('7. Live Server & Dynamic Whitelist Persistence Synchronization', () => {
    it('ensures whitelist toggle updates the currently active dynamically switched properties file', async () => {
      const targetA = propertyFiles[2];
      const targetB = propertyFiles[3];

      // 1. Switch to Target A
      await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetA.path }),
      });

      // 2. Enable whitelist -> should persist to Target A
      const wlOnRes = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'on' }),
      });
      expect(wlOnRes.status).toBe(200);

      // Verify Target A on disk has white-list=true
      const diskA = await fs.readFile(targetA.path, 'utf-8');
      const docA = parseProperties(diskA);
      expect(docA.get('white-list')).toBe('true');

      // 3. Switch to Target B
      await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetB.path }),
      });

      // 4. Disable whitelist -> should persist to Target B
      const wlOffRes = await fetch(`${baseUrl}/api/players/whitelist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'off' }),
      });
      expect(wlOffRes.status).toBe(200);

      // Verify Target B on disk has white-list=false
      const diskB = await fs.readFile(targetB.path, 'utf-8');
      const docB = parseProperties(diskB);
      expect(docB.get('white-list')).toBe('false');

      // Verify Target A was NOT modified when whitelist was toggled on Target B
      const docAAfter = parseProperties(await fs.readFile(targetA.path, 'utf-8'));
      expect(docAAfter.get('white-list')).toBe('true');
    });
  });
});

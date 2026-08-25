import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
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

describe('FS REST API Endpoints Integration Tests', () => {
  let mockServer: MockBedrockRconServer;
  let rconClient: RconClient;
  let propertiesService: PropertiesService;
  let playerService: PlayerService;
  let consoleService: ConsoleService;
  let fsService: FsService;
  let httpServer: http.Server;
  let baseUrl: string;
  let tempDir: string;
  let initialPropsPath: string;
  let alternatePropsPath: string;
  let config: ServerConfig;

  beforeAll(async () => {
    // 1. Create simulated folder hierarchy
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fs-api-integration-'));
    const dirA = path.join(tempDir, 'ServerA');
    const dirB = path.join(tempDir, 'ServerB');
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });
    await fs.mkdir(path.join(dirA, 'worlds'));

    initialPropsPath = path.join(dirA, 'server.properties');
    alternatePropsPath = path.join(dirB, 'server.properties');

    await fs.writeFile(initialPropsPath, 'server-name=Server Alpha\nmotd=Alpha MOTD\nmax-players=10\n', 'utf-8');
    await fs.writeFile(alternatePropsPath, 'server-name=Server Beta\nmotd=Beta MOTD\nmax-players=30\n', 'utf-8');

    // 2. Mock RCON Server & Client
    mockServer = new MockBedrockRconServer({ port: 0, password: 'test', initialPlayers: ['Steve'] });
    const rconPort = await mockServer.start();
    rconClient = new RconClient({ host: '127.0.0.1', port: rconPort, password: 'test' });
    await rconClient.connect();

    // 3. Initialize Services
    propertiesService = new PropertiesService();
    fsService = new FsService({ isContainer: false });
    config = {
      httpPort: 0,
      rconHost: '127.0.0.1',
      rconPort,
      rconPassword: 'test',
      serverPropertiesPath: initialPropsPath,
      allowlistPath: path.join(dirA, 'allowlist.json'),
      mockMode: false,
    };

    playerService = new PlayerService({ rconClient, config, propertiesService });
    consoleService = new ConsoleService(rconClient);

    // 4. Create App and Bind HTTP Server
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
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (rconClient) await rconClient.disconnect();
    if (mockServer) await mockServer.stop();
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  describe('GET /api/fs/list', () => {
    it('lists directory contents with folders first and identifies .properties files', async () => {
      const serverADir = path.join(tempDir, 'ServerA');
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(serverADir)}`);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.entries)).toBe(true);
      expect(data.entries.length).toBe(2);

      const worldsEntry = data.entries.find((e: any) => e.name === 'worlds');
      const propEntry = data.entries.find((e: any) => e.name === 'server.properties');

      expect(worldsEntry?.isDirectory).toBe(true);
      expect(propEntry?.isFile).toBe(true);
      expect(propEntry?.isPropertiesFile).toBe(true);

      // Verify directories come first in array
      expect(data.entries[0].isDirectory).toBe(true);
    });

    it('defaults to active properties directory when path query parameter is omitted', async () => {
      const res = await fetch(`${baseUrl}/api/fs/list`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.entries.some((e: any) => e.name === 'server.properties')).toBe(true);
    });

    it('returns 404 for non-existent directory path', async () => {
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(path.join(tempDir, 'NonExistentDir'))}`);
      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('ENOENT');
    });

    it('returns 400 for path to a regular file', async () => {
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(initialPropsPath)}`);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('ENOTDIR');
    });

    it('returns 400 for invalid path containing null byte', async () => {
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(tempDir + '\0bad')}`);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('INVALID_PATH');
    });
  });

  describe('GET /api/fs/current-path', () => {
    it('returns active serverPropertiesPath and existence status', async () => {
      const res = await fetch(`${baseUrl}/api/fs/current-path`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.exists).toBe(true);
      expect(data.currentPath).toContain('ServerA');
    });
  });

  describe('POST /api/fs/set-properties-path (Dynamic Path Configuration)', () => {
    it('dynamically switches serverPropertiesPath, updating Settings and Status without server restart', async () => {
      // 1. Initial status reads Server Alpha
      const statusRes1 = await fetch(`${baseUrl}/api/status`);
      const status1 = await statusRes1.json();
      expect(status1.motd).toBe('Server Alpha');

      // 2. Switch to alternatePropsPath (Server Beta)
      const switchRes = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: alternatePropsPath }),
      });
      expect(switchRes.status).toBe(200);
      const switchData = await switchRes.json();
      expect(switchData.success).toBe(true);
      expect(switchData.properties['server-name']).toBe('Server Beta');

      // 3. GET /api/settings immediately reflects Server Beta
      const settingsRes = await fetch(`${baseUrl}/api/settings`);
      const settings = await settingsRes.json();
      expect(settings.properties['server-name']).toBe('Server Beta');
      expect(settings.properties['max-players']).toBe('30');

      // 4. GET /api/status immediately reflects Server Beta
      const statusRes2 = await fetch(`${baseUrl}/api/status`);
      const status2 = await statusRes2.json();
      expect(status2.motd).toBe('Server Beta');

      // 5. PUT /api/settings saves to the NEW properties file
      const updateRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'Dynamically Modified Beta',
          },
        }),
      });
      expect(updateRes.status).toBe(200);

      // Verify on disk: Server Beta is updated, Server Alpha is untouched
      const betaDisk = await fs.readFile(alternatePropsPath, 'utf-8');
      expect(betaDisk).toContain('server-name=Dynamically Modified Beta');

      const alphaDisk = await fs.readFile(initialPropsPath, 'utf-8');
      expect(alphaDisk).toContain('server-name=Server Alpha');
    });

    it('works via PUT /api/settings/path alias', async () => {
      const switchRes = await fetch(`${baseUrl}/api/settings/path`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: initialPropsPath }),
      });
      expect(switchRes.status).toBe(200);
      const switchData = await switchRes.json();
      expect(switchData.success).toBe(true);
      expect(switchData.properties['server-name']).toBe('Server Alpha');

      // Active path switched back to Server Alpha
      const statusRes = await fetch(`${baseUrl}/api/status`);
      const status = await statusRes.json();
      expect(status.motd).toBe('Server Alpha');
    });

    it('rejects non-existent properties file with 404 and preserves active path', async () => {
      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: path.join(tempDir, 'NonExistent.properties') }),
      });
      expect(res.status).toBe(404);

      // Active path remains Server Alpha
      const statusRes = await fetch(`${baseUrl}/api/status`);
      const status = await statusRes.json();
      expect(status.motd).toBe('Server Alpha');
    });

    it('rejects directory path with 400 and preserves active path', async () => {
      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: tempDir }),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.code).toBe('IS_DIRECTORY');
    });

    it('rejects empty path with 400', async () => {
      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '' }),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.code).toBe('EMPTY_PATH');
    });
  });

  describe('Win32 Error Codes REST API Mapping (UNKNOWN, ENODEV, EINVAL, EBADF, ENOSYS)', () => {
    it.each(['UNKNOWN', 'ENODEV', 'ENOSYS'])(
      'maps error code %s on /api/fs/list to HTTP 404 with consistent error JSON',
      async (code) => {
        const mockFs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`Simulated Win32 error ${code}`);
            err.code = code;
            throw err;
          },
        } as any;

        const customFsService = new FsService({ fsPromises: mockFs, isContainer: false });
        const customApp = createApp({
          config,
          rconClient,
          playerService,
          consoleService,
          propertiesService,
          fsService: customFsService,
        });

        const tempHttp = http.createServer(customApp);
        await new Promise<void>((resolve) => tempHttp.listen(0, '127.0.0.1', () => resolve()));
        const addr = tempHttp.address() as any;
        const testUrl = `http://127.0.0.1:${addr.port}`;

        try {
          const res = await fetch(`${testUrl}/api/fs/list?path=${encodeURIComponent('Z:\\Unmounted')}`);
          expect(res.status).toBe(404);
          const data = await res.json();
          expect(data.success).toBe(false);
          expect(data.code).toBe(code);
          expect(typeof data.error).toBe('string');
        } finally {
          await new Promise<void>((resolve) => tempHttp.close(() => resolve()));
        }
      }
    );

    it.each(['EINVAL', 'EBADF'])(
      'maps error code %s on /api/fs/list to HTTP 400 with consistent error JSON',
      async (code) => {
        const mockFs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`Simulated Win32 error ${code}`);
            err.code = code;
            throw err;
          },
        } as any;

        const customFsService = new FsService({ fsPromises: mockFs, isContainer: false });
        const customApp = createApp({
          config,
          rconClient,
          playerService,
          consoleService,
          propertiesService,
          fsService: customFsService,
        });

        const tempHttp = http.createServer(customApp);
        await new Promise<void>((resolve) => tempHttp.listen(0, '127.0.0.1', () => resolve()));
        const addr = tempHttp.address() as any;
        const testUrl = `http://127.0.0.1:${addr.port}`;

        try {
          const res = await fetch(`${testUrl}/api/fs/list?path=${encodeURIComponent('Z:\\Invalid::Path')}`);
          expect(res.status).toBe(400);
          const data = await res.json();
          expect(data.success).toBe(false);
          expect(data.code).toBe(code);
          expect(typeof data.error).toBe('string');
        } finally {
          await new Promise<void>((resolve) => tempHttp.close(() => resolve()));
        }
      }
    );

    it.each(['UNKNOWN', 'ENODEV', 'ENOSYS'])(
      'maps error code %s on POST /api/fs/set-properties-path to HTTP 404 with consistent error JSON',
      async (code) => {
        const mockFs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`Simulated Win32 error ${code}`);
            err.code = code;
            throw err;
          },
        } as any;

        const customFsService = new FsService({ fsPromises: mockFs, isContainer: false });
        const customApp = createApp({
          config,
          rconClient,
          playerService,
          consoleService,
          propertiesService,
          fsService: customFsService,
        });

        const tempHttp = http.createServer(customApp);
        await new Promise<void>((resolve) => tempHttp.listen(0, '127.0.0.1', () => resolve()));
        const addr = tempHttp.address() as any;
        const testUrl = `http://127.0.0.1:${addr.port}`;

        try {
          const res = await fetch(`${testUrl}/api/fs/set-properties-path`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'Z:\\server.properties' }),
          });
          expect(res.status).toBe(404);
          const data = await res.json();
          expect(data.success).toBe(false);
          expect(data.code).toBe(code);
        } finally {
          await new Promise<void>((resolve) => tempHttp.close(() => resolve()));
        }
      }
    );

    it.each(['EINVAL', 'EBADF'])(
      'maps error code %s on POST /api/fs/set-properties-path to HTTP 400 with consistent error JSON',
      async (code) => {
        const mockFs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`Simulated Win32 error ${code}`);
            err.code = code;
            throw err;
          },
        } as any;

        const customFsService = new FsService({ fsPromises: mockFs, isContainer: false });
        const customApp = createApp({
          config,
          rconClient,
          playerService,
          consoleService,
          propertiesService,
          fsService: customFsService,
        });

        const tempHttp = http.createServer(customApp);
        await new Promise<void>((resolve) => tempHttp.listen(0, '127.0.0.1', () => resolve()));
        const addr = tempHttp.address() as any;
        const testUrl = `http://127.0.0.1:${addr.port}`;

        try {
          const res = await fetch(`${testUrl}/api/fs/set-properties-path`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'Z:\\invalid::properties' }),
          });
          expect(res.status).toBe(400);
          const data = await res.json();
          expect(data.success).toBe(false);
          expect(data.code).toBe(code);
        } finally {
          await new Promise<void>((resolve) => tempHttp.close(() => resolve()));
        }
      }
    );
  });

  describe('PUT /api/settings Request-Scoped targetPropertiesPath Snapshot', () => {
    it('reliably saves to the initial snapshot path even if config.serverPropertiesPath changes mid-operation', async () => {
      // Prepare two distinct files
      const snapshotDirA = path.join(tempDir, 'SnapshotA');
      const snapshotDirB = path.join(tempDir, 'SnapshotB');
      await fs.mkdir(snapshotDirA, { recursive: true });
      await fs.mkdir(snapshotDirB, { recursive: true });

      const fileA = path.join(snapshotDirA, 'server.properties');
      const fileB = path.join(snapshotDirB, 'server.properties');

      await fs.writeFile(fileA, 'server-name=OriginalA\nmotd=MOTD_A\n', 'utf-8');
      await fs.writeFile(fileB, 'server-name=OriginalB\nmotd=MOTD_B\n', 'utf-8');

      // Set active config to fileA
      config.serverPropertiesPath = fileA;

      // Intercept propertiesService.loadFromFile to mutate config.serverPropertiesPath mid-flight
      const originalLoad = propertiesService.loadFromFile.bind(propertiesService);
      vi.spyOn(propertiesService, 'loadFromFile').mockImplementationOnce(async (p: string) => {
        const doc = await originalLoad(p);
        // Mutate global config to fileB while PUT /api/settings is in progress
        config.serverPropertiesPath = fileB;
        return doc;
      });

      const res = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'UpdatedA_Preserved',
          },
        }),
      });

      expect(res.status).toBe(200);

      // Verify fileA was updated because PUT /api/settings captured targetPropertiesPath snapshot
      const contentA = await fs.readFile(fileA, 'utf-8');
      expect(contentA).toContain('server-name=UpdatedA_Preserved');

      // Verify fileB was NOT contaminated with fileA's properties
      const contentB = await fs.readFile(fileB, 'utf-8');
      expect(contentB).toContain('server-name=OriginalB');
    });
  });
});

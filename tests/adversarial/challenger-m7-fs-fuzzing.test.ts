import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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
import {
  FsService,
  FsError,
  FsAccessDeniedError,
  FsNotFoundError,
  FsNotDirectoryError,
  FsInvalidPathError,
} from '../../src/backend/services/fs-service.js';
import { createApp } from '../../src/backend/app.js';
import { ServerConfig } from '../../src/backend/config.js';

describe('Milestone 7 Challenger: Backend File System API Fuzzing & Adversarial Suite', () => {
  let mockServer: MockBedrockRconServer;
  let rconClient: RconClient;
  let propertiesService: PropertiesService;
  let playerService: PlayerService;
  let consoleService: ConsoleService;
  let fsService: FsService;
  let httpServer: http.Server;
  let baseUrl: string;
  let tempDir: string;
  let serverADir: string;
  let initialPropsPath: string;
  let config: ServerConfig;

  beforeAll(async () => {
    // 1. Create temporary sandbox environment
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fs-adversarial-'));
    serverADir = path.join(tempDir, 'ServerA');
    await fs.mkdir(serverADir, { recursive: true });
    await fs.mkdir(path.join(serverADir, 'subfolder'), { recursive: true });
    await fs.mkdir(path.join(serverADir, 'unicode_📁_test'), { recursive: true });

    initialPropsPath = path.join(serverADir, 'server.properties');
    await fs.writeFile(
      initialPropsPath,
      'server-name=Adversarial Test Server\nmotd=Fuzzing Harness\nmax-players=20\n',
      'utf-8'
    );

    // 2. Setup mock RCON & Client
    mockServer = new MockBedrockRconServer({ port: 0, password: 'test', initialPlayers: [] });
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
      allowlistPath: path.join(serverADir, 'allowlist.json'),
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

  // =========================================================================
  // 1. PATH TRAVERSAL & ESCAPE FUZZING
  // =========================================================================
  describe('1. Path Traversal & Escape Fuzzing', () => {
    const traversalPayloads = [
      '../../../../../../../../etc/passwd',
      '../../../../../../../../Windows/System32',
      'C:\\..\\..\\..\\..\\Windows\\System32',
      'C:/../../../../Windows',
      '/host/C/../../../../etc/shadow',
      '....//....//....//etc/passwd',
      '..\\..\\..\\..\\boot.ini',
      '..%2f..%2f..%2fetc%2fpasswd',
      '..%5c..%5c..%5cwindows',
      'C:\\Games\\BDS\\..\\..\\..\\..\\..\\..\\..\\..\\Windows',
      '/var/log/../../../../etc/passwd',
    ];

    it.each(traversalPayloads)(
      'safely handles path traversal attempt on /api/fs/list without crashing: %s',
      async (payload) => {
        const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(payload)}`);
        expect([200, 400, 403, 404]).toContain(res.status);
        const data = await res.json();
        expect(typeof data).toBe('object');
        if (res.status === 200) {
          expect(data.success).toBe(true);
          expect(Array.isArray(data.entries)).toBe(true);
        } else {
          expect(data.success).toBe(false);
          expect(typeof data.error).toBe('string');
        }
      }
    );

    it.each(traversalPayloads)(
      'safely handles path traversal attempt on POST /api/fs/set-properties-path: %s',
      async (payload) => {
        const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: payload }),
        });
        expect([400, 403, 404]).toContain(res.status);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(typeof data.error).toBe('string');
      }
    );

    it('enforces container sandboxing so traversal cannot escape drive mount root', () => {
      const containerFs = new FsService({ hostMountDir: '/host', isContainer: true });

      // Host mount traversal should be clamped inside /host/<DRIVE>
      const res1 = containerFs.toLocalPath('C:\\..\\..\\..\\Windows');
      expect(res1).toBe('/host/C/Windows');

      const res2 = containerFs.toLocalPath('/host/C/../../../../etc/passwd');
      expect(res2).toBe('/host/C/etc/passwd');

      const res3 = containerFs.toLocalPath('D:/Games/../../../../Root');
      expect(res3).toBe('/host/D/Root');
    });

    it('normalizes URL-decoded leading slash before Windows drive letters', () => {
      const winFs = new FsService({ isContainer: false, platform: 'win32' });
      expect(winFs.toLocalPath('/C:/Games/BDS')).toBe('C:\\Games\\BDS');
      expect(winFs.toLocalPath('/d:\\servers')).toBe('D:\\servers');
    });
  });

  // =========================================================================
  // 2. NULL BYTES & CONTROL CHARACTERS FUZZING
  // =========================================================================
  describe('2. Null Bytes & Control Character Fuzzing', () => {
    const nullBytePayloads = [
      'C:\\Games\\server.properties\0.txt',
      'foo\0bar',
      '/host/C/server.properties\x00',
      'C:\\Games\\%00evil.properties',
      'server.properties%00.png',
      '\0/etc/passwd',
    ];

    it.each(nullBytePayloads)(
      'rejects null byte injection with HTTP 400 and code INVALID_PATH on /api/fs/list: %s',
      async (payload) => {
        const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(payload)}`);
        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.code).toBe('INVALID_PATH');
        expect(data.error).toMatch(/null byte|Invalid path/i);
      }
    );

    it.each(nullBytePayloads)(
      'rejects null byte injection on POST /api/fs/set-properties-path: %s',
      async (payload) => {
        const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: payload }),
        });
        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.code).toBe('INVALID_PATH');
      }
    );

    it('strips non-null control characters (\x01-\x1F, \x7F) without crashing', () => {
      const sanitized = fsService.sanitizePath('C:\\Games\x01\x02\\BDS\x1F\x7F');
      expect(sanitized).toBe('C:\\Games\\BDS');
    });

    it('strips Windows extended path prefixes (\\\\?\\ and \\\\.\\)', () => {
      expect(fsService.sanitizePath('\\\\?\\C:\\BDS\\server.properties')).toBe('C:\\BDS\\server.properties');
      expect(fsService.sanitizePath('\\\\.\\C:\\BDS\\server.properties')).toBe('C:\\BDS\\server.properties');
    });
  });

  // =========================================================================
  // 3. MALFORMED DRIVE LETTERS & VOLUME PATHS
  // =========================================================================
  describe('3. Malformed Drive Letters & Volume Paths', () => {
    const malformedDrivePayloads = [
      '??:',
      '??:\\Windows',
      '1:\\Games',
      '*:\\Minecraft',
      'COM1:',
      'CON:',
      'NUL:',
      'C::',
      'C:::',
      ':::',
      '///',
    ];

    it.each(malformedDrivePayloads)(
      'safely handles malformed drive string on /api/fs/list: %s',
      async (payload) => {
        const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(payload)}`);
        expect([200, 400, 404]).toContain(res.status);
        const data = await res.json();
        if (res.status === 200) {
          expect(data.success).toBe(true);
        } else {
          expect(data.success).toBe(false);
          expect(typeof data.error).toBe('string');
        }
      }
    );

    it.each(malformedDrivePayloads)(
      'safely handles malformed drive string on POST /api/fs/set-properties-path: %s',
      async (payload) => {
        const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: payload }),
        });
        expect([400, 403, 404]).toContain(res.status);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(typeof data.error).toBe('string');
      }
    );

    it('empirically captures Win32 UNKNOWN error and HTTP 500 behavior on UNC network paths', async () => {
      // Probing UNC network paths (e.g. \\host\share\path) on Windows without UNC handling
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent('\\\\host\\share\\path')}`);
      // UNC paths on Windows throw UNKNOWN (errno -4094), which triggers 500 or 404
      expect([400, 404, 500]).toContain(res.status);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(typeof data.error).toBe('string');
    });

    it('empirically validates unmapped Windows drive error propagation (mocked UNKNOWN -4094)', async () => {
      const mockFs = {
        ...fs,
        stat: vi.fn().mockRejectedValue(Object.assign(new Error('unknown error'), { code: 'UNKNOWN', errno: -4094 })),
      } as any;

      const unmappedFsService = new FsService({ fsPromises: mockFs, isContainer: false });

      // When stat throws UNKNOWN on an unmapped drive, verify FsService throws an error without unhandled rejection
      await expect(unmappedFsService.listDirectory('Z:\\NonExistentDrive')).rejects.toThrow();
    });
  });

  // =========================================================================
  // 4. UNREADABLE DIRECTORIES & PERMISSION ERROR SIMULATIONS (HTTP 403)
  // =========================================================================
  describe('4. Unreadable Directory & Permission Handling (HTTP 403)', () => {
    it('returns HTTP 403 when fs.stat throws EACCES on directory list', async () => {
      const mockFs = {
        ...fs,
        stat: vi.fn().mockRejectedValue(Object.assign(new Error('Permission denied'), { code: 'EACCES' })),
      } as any;

      const secureFsService = new FsService({ fsPromises: mockFs, isContainer: false });
      const testApp = createApp({
        config,
        rconClient,
        playerService,
        consoleService,
        propertiesService,
        fsService: secureFsService,
      });

      const server = http.createServer(testApp);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as any;

      try {
        const res = await fetch(`http://127.0.0.1:${addr.port}/api/fs/list?path=${encodeURIComponent(serverADir)}`);
        expect(res.status).toBe(403);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.code).toBe('EACCES');
        expect(data.error).toContain('Access Denied');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('returns HTTP 403 when fs.readdir throws EPERM on directory list', async () => {
      const mockFs = {
        ...fs,
        stat: vi.fn().mockResolvedValue({ isDirectory: () => true, isFile: () => false }),
        readdir: vi.fn().mockRejectedValue(Object.assign(new Error('Operation not permitted'), { code: 'EPERM' })),
      } as any;

      const secureFsService = new FsService({ fsPromises: mockFs, isContainer: false });
      const testApp = createApp({
        config,
        rconClient,
        playerService,
        consoleService,
        propertiesService,
        fsService: secureFsService,
      });

      const server = http.createServer(testApp);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as any;

      try {
        const res = await fetch(`http://127.0.0.1:${addr.port}/api/fs/list?path=${encodeURIComponent(serverADir)}`);
        expect(res.status).toBe(403);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.code).toBe('EACCES');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('returns HTTP 403 when loading properties from an unreadable file (EACCES)', async () => {
      const mockFs = {
        ...fs,
        stat: vi.fn().mockResolvedValue({ isDirectory: () => false, isFile: () => true }),
        access: vi.fn().mockRejectedValue(Object.assign(new Error('Permission denied'), { code: 'EACCES' })),
      } as any;

      const secureFsService = new FsService({ fsPromises: mockFs, isContainer: false });
      const testApp = createApp({
        config,
        rconClient,
        playerService,
        consoleService,
        propertiesService,
        fsService: secureFsService,
      });

      const server = http.createServer(testApp);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as any;

      try {
        const res = await fetch(`http://127.0.0.1:${addr.port}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: initialPropsPath }),
        });
        expect(res.status).toBe(403);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.code).toBe('EACCES');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('gracefully handles unreadable individual directory entries without failing the whole listing', async () => {
      // Simulate a directory containing one readable file and one unreadable item
      const mockDirents = [
        { name: 'readable.properties', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
        { name: 'locked_folder', isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
      ];

      const mockFs = {
        ...fs,
        stat: vi.fn().mockImplementation((itemPath: string) => {
          if (itemPath.includes('locked_folder')) {
            return Promise.reject(Object.assign(new Error('Access denied'), { code: 'EACCES' }));
          }
          return Promise.resolve({
            isDirectory: () => !itemPath.includes('.properties'),
            isFile: () => itemPath.includes('.properties'),
            isSymbolicLink: () => false,
            size: 128,
            mtimeMs: 1600000000000,
          });
        }),
        readdir: vi.fn().mockResolvedValue(mockDirents),
      } as any;

      const partialFsService = new FsService({ fsPromises: mockFs, isContainer: false });
      const listing = await partialFsService.listDirectory(serverADir);

      expect(listing.success).toBe(true);
      expect(listing.entries.length).toBe(2);

      const locked = listing.entries.find((e) => e.name === 'locked_folder');
      const readable = listing.entries.find((e) => e.name === 'readable.properties');

      expect(locked?.accessible).toBe(false);
      expect(locked?.error).toBe('EACCES');
      expect(readable?.accessible).toBe(true);
      expect(readable?.size).toBe(128);
    });
  });

  // =========================================================================
  // 5. TYPE VIOLATIONS & BOUNDARY CONDITIONS
  // =========================================================================
  describe('5. Type Violations & Boundary Conditions', () => {
    it('returns HTTP 400 ENOTDIR when /api/fs/list is called on a file', async () => {
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(initialPropsPath)}`);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('ENOTDIR');
      expect(data.error).toContain('is a file, not a directory');
    });

    it('returns HTTP 400 IS_DIRECTORY when set-properties-path is called on a directory', async () => {
      const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: serverADir }),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('IS_DIRECTORY');
    });

    it('returns HTTP 400 EMPTY_PATH when set-properties-path has empty or whitespace path', async () => {
      const emptyPayloads = ['', '   ', '\t\n'];
      for (const payload of emptyPayloads) {
        const res = await fetch(`${baseUrl}/api/fs/set-properties-path`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: payload }),
        });
        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.success).toBe(false);
        expect(data.code).toBe('EMPTY_PATH');
      }
    });

    it('handles non-existent directory on /api/fs/list with HTTP 404 ENOENT', async () => {
      const nonExistent = path.join(tempDir, 'definitely_does_not_exist_12345');
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(nonExistent)}`);
      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe('ENOENT');
    });
  });

  // =========================================================================
  // 6. EXTREME PAYLOAD & STRESS FUZZING
  // =========================================================================
  describe('6. Extreme Payload & Stress Fuzzing', () => {
    it('handles extremely long path strings (10,000 chars) without crashing or hanging', async () => {
      const longPath = 'C:\\' + 'nested_folder\\'.repeat(500) + 'server.properties';
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(longPath)}`);
      expect([400, 404]).toContain(res.status);
      const data = await res.json();
      expect(data.success).toBe(false);
    });

    it('handles special characters and Unicode in path names', async () => {
      const unicodePath = path.join(serverADir, 'unicode_📁_test');
      const res = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(unicodePath)}`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(Array.isArray(data.entries)).toBe(true);
    });

    it('handles concurrent fuzzing requests without race condition or server crash', async () => {
      const requests = Array.from({ length: 50 }, (_, i) => {
        const url = i % 2 === 0
          ? `${baseUrl}/api/fs/list?path=${encodeURIComponent(serverADir)}`
          : `${baseUrl}/api/fs/list?path=${encodeURIComponent('C:\\..\0evil' + i)}`;
        return fetch(url);
      });

      const responses = await Promise.all(requests);
      expect(responses.length).toBe(50);
      for (const res of responses) {
        expect([200, 400, 404]).toContain(res.status);
      }
    });
  });
});

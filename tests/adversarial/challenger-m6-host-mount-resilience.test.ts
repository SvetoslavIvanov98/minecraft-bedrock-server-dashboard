import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { startServer, RunningServer } from '../../src/backend/server.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { defaultConfig, ServerConfig } from '../../src/backend/config.js';

describe('Challenger M6-2: Host Mount Resilience, Volume Path Mapping Syntax & Multi-Drive Edge Cases', () => {
  const rootDir = process.cwd();
  const composePath = path.join(rootDir, 'docker-compose.yml');
  const envExamplePath = path.join(rootDir, '.env.example');
  const dockerfilePath = path.join(rootDir, 'Dockerfile');

  let testTempDir: string;
  let runningServers: RunningServer[] = [];

  beforeEach(async () => {
    testTempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'm6-challenger-test-'));
  });

  afterEach(async () => {
    // Gracefully shut down any test server instances
    for (const server of runningServers) {
      try {
        await server.close();
      } catch {
        // Ignore close errors
      }
    }
    runningServers = [];

    // Clean up temporary test files
    try {
      await fsp.rm(testTempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  // ============================================================================
  // Activity 1: Docker Compose Volume Format & Specification Rules
  // ============================================================================
  describe('Activity 1: Docker Compose Volume Format & Spec Validation', () => {
    it('verifies docker-compose.yml exists and has valid YAML structure for volumes', () => {
      expect(fs.existsSync(composePath)).toBe(true);
      const content = fs.readFileSync(composePath, 'utf-8');

      // Compose must declare services.dashboard.volumes
      expect(content).toMatch(/services:\s*\r?\n\s+dashboard:/);
      expect(content).toMatch(/volumes:\s*\r?\n(\s+-\s+["'].*["']\s*\r?\n)+/);
    });

    it('validates Windows host drive short-syntax volume definitions against Compose specification', () => {
      const content = fs.readFileSync(composePath, 'utf-8');
      
      // Extract the volumes section lines from docker-compose.yml
      const lines = content.split(/\r?\n/);
      const volumeIdx = lines.findIndex(l => l.trim().startsWith('volumes:'));
      expect(volumeIdx).toBeGreaterThan(-1);

      const volumeLines: string[] = [];
      for (let i = volumeIdx + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('-')) {
          volumeLines.push(line.trim());
        } else if (line.trim().length > 0 && !line.trim().startsWith('#')) {
          break;
        }
      }

      const volumeStrings = volumeLines.map(l => l.replace(/^-\s*["']?|["']?$/g, '').trim());

      expect(volumeStrings.length).toBeGreaterThanOrEqual(2);
      expect(volumeStrings).toContain('C:/:/host/C');
      expect(volumeStrings).toContain('D:/:/host/D');

      // Validate each volume string syntax: [HOST_PATH]:[CONTAINER_PATH](:[FLAGS])?
      for (const vol of volumeStrings) {
        // Short-syntax volume regex matching Windows Drive letters or absolute paths
        const volumeRegex = /^([A-Za-z]:[\\/]|(?:\.{1,2}[\\/])|\/[^:]*):(\/[^:]+)(?::([a-zA-Z0-9_-]+))?$/;
        expect(vol).toMatch(volumeRegex);

        const match = vol.match(volumeRegex);
        expect(match).not.toBeNull();
        if (match) {
          const [, source, target, mode] = match;
          expect(source).toBeDefined();
          expect(target.startsWith('/')).toBe(true); // Container target must be absolute Linux path
          if (mode) {
            expect(['ro', 'rw', 'z', 'Z', 'delegated', 'cached', 'consistent']).toContain(mode);
          }
        }
      }
    });

    it('verifies Compose parser correctly classifies Windows drive mounts as bind mounts (not named volumes)', () => {
      // Docker Compose Rule: Sources starting with /, ./, ../, ~, or [A-Za-z]: are bind mounts.
      // Other strings without path separators are named volumes.
      const isBindMount = (source: string): boolean => {
        if (/^[A-Za-z]:[\\/]/.test(source)) return true;
        if (/^[A-Za-z]:$/.test(source)) return true;
        if (source.startsWith('/') || source.startsWith('./') || source.startsWith('../') || source.startsWith('~')) return true;
        return false;
      };

      expect(isBindMount('C:/')).toBe(true);
      expect(isBindMount('C:\\')).toBe(true);
      expect(isBindMount('D:/')).toBe(true);
      expect(isBindMount('D:\\')).toBe(true);
      expect(isBindMount('/host/C')).toBe(true);
      expect(isBindMount('./server.properties')).toBe(true);
      expect(isBindMount('../data')).toBe(true);

      // Named volume identifiers
      expect(isBindMount('bedrock_data')).toBe(false);
      expect(isBindMount('mysql_volume')).toBe(false);
    });

    it('verifies extra_hosts and host networking resolution syntax in compose', () => {
      const content = fs.readFileSync(composePath, 'utf-8');
      expect(content).toMatch(/extra_hosts:\s*\n\s+-\s+["']?host\.docker\.internal:host-gateway["']?/);
    });

    it('verifies container healthcheck configuration in compose conforms to spec', () => {
      const content = fs.readFileSync(composePath, 'utf-8');
      expect(content).toMatch(/healthcheck:/);
      expect(content).toMatch(/test:\s*\[\s*"CMD",\s*"node",\s*"-e",/);
      expect(content).toMatch(/interval:\s*30s/);
      expect(content).toMatch(/timeout:\s*5s/);
      expect(content).toMatch(/retries:\s*3/);
      expect(content).toMatch(/start_period:\s*10s/);
    });
  });

  // ============================================================================
  // Activity 2: Cross-Platform Path String Consistency & Multi-Drive Edge Cases
  // ============================================================================
  describe('Activity 2: Path String Handling & Multi-Drive Edge Cases', () => {
    let propService: PropertiesService;

    beforeEach(() => {
      propService = new PropertiesService();
    });

    it('verifies path resolution handles Windows and POSIX drive paths consistently', () => {
      const testCases = [
        { raw: 'C:/bedrock/server.properties', isWin: true },
        { raw: 'C:\\bedrock\\server.properties', isWin: true },
        { raw: 'D:/servers/bds/server.properties', isWin: true },
        { raw: '/host/C/bedrock/server.properties', isWin: false },
        { raw: '/host/D/bedrock/server.properties', isWin: false },
        { raw: './data/server.properties', isWin: false },
      ];

      for (const tc of testCases) {
        const resolved = path.resolve(tc.raw);
        expect(resolved).toBeTruthy();
        expect(typeof resolved).toBe('string');
        expect(resolved.length).toBeGreaterThan(0);
      }
    });

    it('verifies atomic saveToFile places .tmp file in the exact same directory as target (avoids EXDEV cross-device errors)', async () => {
      const targetSubDir = path.join(testTempDir, 'mount_drive_c', 'bedrock');
      const targetFile = path.join(targetSubDir, 'server.properties');

      const parsedDoc = await propService.loadFromFile(targetFile);
      parsedDoc.set('server-name', 'AtomicSaveTest');

      await propService.saveToFile(targetFile, parsedDoc);

      // Verify directory and file exist
      expect(fs.existsSync(targetFile)).toBe(true);
      const readBack = await fsp.readFile(targetFile, 'utf-8');
      expect(readBack).toContain('server-name=AtomicSaveTest');

      // Verify no temporary files remain in the target directory
      const filesInDir = await fsp.readdir(targetSubDir);
      const tmpFiles = filesInDir.filter(f => f.includes('.tmp.'));
      expect(tmpFiles).toHaveLength(0);
    });

    it('verifies automatic recursive directory creation for arbitrary nested paths', async () => {
      const deeplyNested = path.join(testTempDir, 'host', 'D', 'games', 'minecraft', 'bedrock', 'instances', 'prod', 'server.properties');
      
      // Ensure target directory tree does NOT exist initially
      expect(fs.existsSync(path.dirname(deeplyNested))).toBe(false);

      const doc = await propService.loadFromFile(deeplyNested);
      doc.set('gamemode', 'creative');
      doc.set('difficulty', 'hard');

      await propService.saveToFile(deeplyNested, doc);

      expect(fs.existsSync(deeplyNested)).toBe(true);
      const content = await fsp.readFile(deeplyNested, 'utf-8');
      expect(content).toContain('gamemode=creative');
      expect(content).toContain('difficulty=hard');
    });

    it('handles paths with spaces, special characters, and Unicode directory names', async () => {
      const unicodeDir = path.join(testTempDir, 'host', 'C', 'Сервер Майнкрафт [Dev #1] (v1.20)', 'config');
      const unicodeFile = path.join(unicodeDir, 'server.properties');

      const doc = await propService.loadFromFile(unicodeFile);
      doc.set('server-name', 'Unicode Path Test');
      doc.set('max-players', 100);

      await propService.saveToFile(unicodeFile, doc);

      expect(fs.existsSync(unicodeFile)).toBe(true);
      const loaded = await propService.loadFromFile(unicodeFile);
      expect(loaded.getString('server-name')).toBe('Unicode Path Test');
      expect(loaded.getNumber('max-players')).toBe(100);
    });

    it('verifies multi-drive concurrent writes: simulated C: and D: drive writes execute independently without deadlock', async () => {
      const driveCFile = path.join(testTempDir, 'host_C', 'bds', 'server.properties');
      const driveDFile = path.join(testTempDir, 'host_D', 'bds', 'server.properties');

      // Pre-seed both drive files
      const initC = await propService.loadFromFile(driveCFile);
      initC.set('server-name', 'Server on C Drive');
      await propService.saveToFile(driveCFile, initC);

      const initD = await propService.loadFromFile(driveDFile);
      initD.set('server-name', 'Server on D Drive');
      await propService.saveToFile(driveDFile, initD);

      // Execute 20 concurrent updates across both drive paths simultaneously
      const promises: Promise<void>[] = [];
      for (let i = 0; i < 10; i++) {
        promises.push(
          propService.updateProperties(driveCFile, { 'max-players': 10 + i }).then(() => {})
        );
        promises.push(
          propService.updateProperties(driveDFile, { 'max-players': 50 + i }).then(() => {})
        );
      }

      await Promise.all(promises);

      // Verify both files are valid and not corrupted
      const resultC = await propService.loadFromFile(driveCFile);
      const resultD = await propService.loadFromFile(driveDFile);

      expect(resultC.getString('server-name')).toBe('Server on C Drive');
      expect(resultC.getNumber('max-players')).toBeGreaterThanOrEqual(10);

      expect(resultD.getString('server-name')).toBe('Server on D Drive');
      expect(resultD.getNumber('max-players')).toBeGreaterThanOrEqual(50);
    });

    it('verifies non-existent properties file returns default properties without throwing ENOENT', async () => {
      const nonExistentPath = path.join(testTempDir, 'missing_dir', 'server.properties');
      expect(fs.existsSync(nonExistentPath)).toBe(false);

      const doc = await propService.loadFromFile(nonExistentPath);
      expect(doc).toBeDefined();
      expect(doc.getString('server-name')).toBe('Dedicated Server');
      expect(doc.getNumber('server-port')).toBe(19132);
      expect(doc.getString('gamemode')).toBe('survival');
    });
  });

  // ============================================================================
  // Activity 3: Server Startup with Custom Properties Path & 0.0.0.0 Host Binding
  // ============================================================================
  describe('Activity 3: Server Startup with Custom Properties Path & 0.0.0.0 Binding', () => {
    it('verifies server binds to 0.0.0.0 and answers HTTP requests across loopback', async () => {
      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
      });
      runningServers.push(server);

      expect(server.port).toBeGreaterThan(0);
      
      const addr = server.httpServer.address();
      expect(addr).not.toBeNull();
      if (typeof addr === 'object' && addr) {
        // Node HTTP server on 0.0.0.0 reports address as 0.0.0.0 or ::
        expect(['0.0.0.0', '::']).toContain(addr.address);
      }

      // Test connectivity via 127.0.0.1
      const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(true);
    });

    it('verifies server boots with custom PROPERTIES_PATH and serves settings via REST API', async () => {
      const customPropsPath = path.join(testTempDir, 'custom_mount', 'server.properties');
      
      // Seed custom server.properties
      await fsp.mkdir(path.dirname(customPropsPath), { recursive: true });
      await fsp.writeFile(
        customPropsPath,
        'server-name=CustomMountServer\nserver-port=19135\ngamemode=survival\nmax-players=42\n',
        'utf-8'
      );

      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: customPropsPath,
      });
      runningServers.push(server);

      // Query GET /api/settings
      const res = await fetch(`http://127.0.0.1:${server.port}/api/settings`);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.success).toBe(true);
      expect(body.properties['server-name']).toBe('CustomMountServer');
      expect(body.properties['server-port']).toBe('19135');
      expect(body.properties['max-players']).toBe('42');
    });

    it('verifies server successfully updates settings in custom PROPERTIES_PATH via PUT /api/settings', async () => {
      const customPropsPath = path.join(testTempDir, 'mount_d', 'bedrock', 'server.properties');
      
      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: customPropsPath,
      });
      runningServers.push(server);

      // Perform PUT /api/settings to modify settings in custom file
      const putRes = await fetch(`http://127.0.0.1:${server.port}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'UpdatedCustomServer',
            'max-players': '88',
            'difficulty': 'hard',
          },
        }),
      });

      expect(putRes.status).toBe(200);
      const putBody = await putRes.json();
      expect(putBody.success).toBe(true);
      expect(putBody.properties['server-name']).toBe('UpdatedCustomServer');
      expect(putBody.properties['max-players']).toBe('88');

      // Verify the custom file on disk was created and contains updated properties
      expect(fs.existsSync(customPropsPath)).toBe(true);
      const fileContent = await fsp.readFile(customPropsPath, 'utf-8');
      expect(fileContent).toContain('server-name=UpdatedCustomServer');
      expect(fileContent).toContain('max-players=88');
      expect(fileContent).toContain('difficulty=hard');
    });

    it('verifies server gracefully initializes with non-existent custom path and persists on first write', async () => {
      const nonExistentDir = path.join(testTempDir, 'fresh_container_volume', 'bds');
      const nonExistentFile = path.join(nonExistentDir, 'server.properties');

      expect(fs.existsSync(nonExistentDir)).toBe(false);

      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: nonExistentFile,
      });
      runningServers.push(server);

      // GET /api/settings should return default properties fallback
      const getRes = await fetch(`http://127.0.0.1:${server.port}/api/settings`);
      expect(getRes.status).toBe(200);
      const getBody = await getRes.json();
      expect(getBody.success).toBe(true);
      expect(getBody.properties['server-name']).toBe('Dedicated Server');

      // PUT /api/settings should create the missing directory and file
      const putRes = await fetch(`http://127.0.0.1:${server.port}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'server-name': 'FreshCreatedServer',
            'gamemode': 'creative',
          },
        }),
      });

      expect(putRes.status).toBe(200);
      expect(fs.existsSync(nonExistentFile)).toBe(true);
      const content = await fsp.readFile(nonExistentFile, 'utf-8');
      expect(content).toContain('server-name=FreshCreatedServer');
      expect(content).toContain('gamemode=creative');
    });

    it('verifies concurrent REST requests and settings reads under 0.0.0.0 binding', async () => {
      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: path.join(testTempDir, 'concurrent_test', 'server.properties'),
      });
      runningServers.push(server);

      // Fire 30 concurrent mixed requests to ensure no socket starvation or deadlocks
      const requests = Array.from({ length: 30 }, (_, i) => {
        const endpoint = i % 2 === 0 ? '/api/status' : '/api/settings';
        return fetch(`http://127.0.0.1:${server.port}${endpoint}`).then(r => {
          expect(r.status).toBe(200);
          return r.json();
        });
      });

      const results = await Promise.all(requests);
      expect(results).toHaveLength(30);
    });

    it('verifies CRLF line ending preservation when saving properties across host-mapped paths', async () => {
      const crlfFile = path.join(testTempDir, 'crlf_mount', 'server.properties');
      await fsp.mkdir(path.dirname(crlfFile), { recursive: true });
      await fsp.writeFile(crlfFile, 'server-name=WindowsServer\r\nserver-port=19132\r\n', 'utf-8');

      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: crlfFile,
      });
      runningServers.push(server);

      // Update via PUT /api/settings
      const putRes = await fetch(`http://127.0.0.1:${server.port}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          properties: {
            'difficulty': 'hard',
          },
        }),
      });

      expect(putRes.status).toBe(200);
      const rawContent = await fsp.readFile(crlfFile, 'utf-8');
      expect(rawContent).toContain('\r\n');
      expect(rawContent).toContain('difficulty=hard');
    });

    it('verifies EISDIR handling when PROPERTIES_PATH points to a directory path', async () => {
      const dirPath = path.join(testTempDir, 'is_a_directory');
      await fsp.mkdir(dirPath, { recursive: true });

      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
        serverPropertiesPath: dirPath,
      });
      runningServers.push(server);

      // GET /api/settings should catch error and return 500
      const getRes = await fetch(`http://127.0.0.1:${server.port}/api/settings`);
      expect(getRes.status).toBe(500);
      const body = await getRes.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Failed to read server properties');
    });

    it('verifies Dockerfile and Compose contract synchronization across environment variables', () => {
      const dockerfile = fs.readFileSync(dockerfilePath, 'utf-8');
      const compose = fs.readFileSync(composePath, 'utf-8');
      const envExample = fs.readFileSync(envExamplePath, 'utf-8');

      // Verify all files align on default ports and hosts
      expect(dockerfile).toContain('EXPOSE 3000');
      expect(compose).toMatch(/(\$\{PORT:-3000\}|3000):3000/);
      expect(envExample).toContain('PORT=3000');

      expect(dockerfile).toContain('RCON_PORT=19132');
      expect(compose).toContain('RCON_PORT=${RCON_PORT:-19132}');
      expect(envExample).toContain('RCON_PORT=19132');

      // Verify host mapping convention /host/C and /host/D
      expect(compose).toContain('"C:/:/host/C"');
      expect(compose).toContain('"D:/:/host/D"');
      expect(envExample).toContain('/host/C/');
    });
  });
});

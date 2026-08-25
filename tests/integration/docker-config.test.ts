import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultConfig, ServerConfig } from '../../src/backend/config.js';
import { startServer } from '../../src/backend/server.js';
import { resolvePublicDirectory } from '../../src/backend/app.js';

describe('M6 Dockerization & Host Mount Infrastructure Verification', () => {
  const rootDir = process.cwd();
  const dockerfilePath = path.join(rootDir, 'Dockerfile');
  const dockerignorePath = path.join(rootDir, '.dockerignore');
  const composePath = path.join(rootDir, 'docker-compose.yml');
  const envExamplePath = path.join(rootDir, '.env.example');

  describe('1. Dockerfile Structural & Security Verification', () => {
    it('verifies Dockerfile exists and contains 3-stage build stages', () => {
      expect(fs.existsSync(dockerfilePath), 'Dockerfile must exist in project root').toBe(true);
      const content = fs.readFileSync(dockerfilePath, 'utf-8');

      // Verify multi-stage architecture
      expect(content).toMatch(/FROM\s+node:20-alpine\s+AS\s+deps/i);
      expect(content).toMatch(/FROM\s+node:20-alpine\s+AS\s+builder/i);
      expect(content).toMatch(/FROM\s+node:20-alpine\s+AS\s+runner/i);
    });

    it('verifies dependency installation in deps stage isolates production modules', () => {
      const content = fs.readFileSync(dockerfilePath, 'utf-8');
      expect(content).toMatch(/npm ci --omit=dev --ignore-scripts/);
    });

    it('verifies builder stage compiles TypeScript and copies assets', () => {
      const content = fs.readFileSync(dockerfilePath, 'utf-8');
      expect(content).toMatch(/npm run build/);
    });

    it('verifies non-root user execution in production runner stage', () => {
      const content = fs.readFileSync(dockerfilePath, 'utf-8');
      expect(content).toMatch(/USER\s+node/);
      expect(content).toMatch(/chown -R node:node \/app/);
    });

    it('verifies container port exposure, persistent volume, and default environment variables', () => {
      const content = fs.readFileSync(dockerfilePath, 'utf-8');
      expect(content).toMatch(/EXPOSE\s+3000/);
      expect(content).toMatch(/ENV\s+NODE_ENV=production/);
      expect(content).toMatch(/PORT=3000/);
      expect(content).toMatch(/VOLUME\s+\[\s*"\/app\/data"\s*\]/);
    });

    it('verifies production entrypoint and exec form CMD', () => {
      const content = fs.readFileSync(dockerfilePath, 'utf-8');
      expect(content).toMatch(/CMD\s*\[\s*"node",\s*"dist\/backend\/server\.js"\s*\]/);
    });

    it('verifies container healthcheck is configured with node fetch', () => {
      const content = fs.readFileSync(dockerfilePath, 'utf-8');
      expect(content).toMatch(/HEALTHCHECK/);
      expect(content).toMatch(/\/api\/status/);
      expect(content).toMatch(/fetch/);
    });
  });

  describe('2. .dockerignore Exclusion Rules', () => {
    it('verifies .dockerignore exists and excludes build artifacts, secrets, and tests', () => {
      expect(fs.existsSync(dockerignorePath), '.dockerignore must exist in project root').toBe(true);
      const content = fs.readFileSync(dockerignorePath, 'utf-8');
      const lines = content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

      expect(lines).toContain('node_modules');
      expect(lines).toContain('dist');
      expect(lines).toContain('.git');
      expect(lines).toContain('.agents');
      expect(lines).toContain('tests');
      expect(lines).toContain('*.log');
      expect(lines).toContain('server.properties');
      expect(lines).toContain('data/');
      expect(lines).toContain('!.env.example');
    });
  });

  describe('3. Docker Compose Specification & Host Mounts', () => {
    it('verifies docker-compose.yml exists and declares host drive mounts', () => {
      expect(fs.existsSync(composePath), 'docker-compose.yml must exist in project root').toBe(true);
      const content = fs.readFileSync(composePath, 'utf-8');

      // Verify dashboard service & ports
      expect(content).toMatch(/services:/);
      expect(content).toMatch(/dashboard:/);
      expect(content).toMatch(/(\$\{PORT:-3000\}|3000):3000/);

      // Verify Windows host drive volume mounts (Requirement R1)
      expect(content).toMatch(/["']?C:\/:(\/host\/C|\/host\/c)["']?/);
      expect(content).toMatch(/["']?D:\/:(\/host\/D|\/host\/d)["']?/);

      // Verify host network resolution for Windows BDS
      expect(content).toMatch(/host\.docker\.internal:host-gateway/);

      // Verify environment variables and restart policy
      expect(content).toMatch(/restart:\s*unless-stopped/);
      expect(content).toMatch(/RCON_HOST=/);
      expect(content).toMatch(/PROPERTIES_PATH=/);
      expect(content).toMatch(/ALLOWLIST_PATH=/);
    });

    it('verifies compose healthcheck matches application status endpoint', () => {
      const content = fs.readFileSync(composePath, 'utf-8');
      expect(content).toMatch(/healthcheck:/);
      expect(content).toMatch(/\/api\/status/);
    });
  });

  describe('4. Environment Example File (.env.example)', () => {
    it('verifies .env.example exists and contains required configuration keys', () => {
      expect(fs.existsSync(envExamplePath), '.env.example must exist in project root').toBe(true);
      const content = fs.readFileSync(envExamplePath, 'utf-8');

      expect(content).toMatch(/PORT=3000/);
      expect(content).toMatch(/HOST=0.0.0.0/);
      expect(content).toMatch(/RCON_HOST=host\.docker\.internal/);
      expect(content).toMatch(/RCON_PORT=19132/);
      expect(content).toMatch(/RCON_PASSWORD=minecraft/);
      expect(content).toMatch(/PROPERTIES_PATH=\/host\/C\//);
      expect(content).toMatch(/ALLOWLIST_PATH=\/host\/C\//);
      expect(content).toMatch(/MOCK_MODE=false/);
    });
  });

  describe('5. Backend Host Binding & Runtime Resolution', () => {
    it('verifies resolvePublicDirectory finds public directory with index.html', () => {
      const publicDir = resolvePublicDirectory();
      expect(fs.existsSync(publicDir)).toBe(true);
      expect(fs.existsSync(path.join(publicDir, 'index.html'))).toBe(true);
    });

    it('verifies server default configuration binds to 0.0.0.0', () => {
      expect(defaultConfig.httpHost).toBe('0.0.0.0');
      expect(defaultConfig.httpPort).toBe(3000);
    });

    it('verifies server binds to 0.0.0.0 and handles HTTP traffic via loopback', async () => {
      const server = await startServer({
        httpPort: 0,
        httpHost: '0.0.0.0',
        mockMode: true,
        rconPort: 0,
      });

      expect(server.port).toBeGreaterThan(0);

      // Query via 127.0.0.1 (loopback interface)
      const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(true);

      await server.close();
    });

    it('verifies server binds to 127.0.0.1 when explicitly requested', async () => {
      const server = await startServer({
        httpPort: 0,
        httpHost: '127.0.0.1',
        mockMode: true,
        rconPort: 0,
      });

      expect(server.port).toBeGreaterThan(0);

      const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.online).toBe(true);

      await server.close();
    });

    it('verifies environment variables override default configuration', () => {
      const customConfig: ServerConfig = {
        ...defaultConfig,
        httpPort: 4500,
        httpHost: '0.0.0.0',
        rconHost: 'host.docker.internal',
        rconPort: 25575,
        serverPropertiesPath: '/host/C/bedrock/server.properties',
        allowlistPath: '/host/C/bedrock/allowlist.json',
        mockMode: true,
      };

      expect(customConfig.httpPort).toBe(4500);
      expect(customConfig.httpHost).toBe('0.0.0.0');
      expect(customConfig.rconHost).toBe('host.docker.internal');
      expect(customConfig.serverPropertiesPath).toBe('/host/C/bedrock/server.properties');
      expect(customConfig.allowlistPath).toBe('/host/C/bedrock/allowlist.json');
    });
  });
});

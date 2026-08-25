import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'os';
import { createApp } from '../../src/backend/app.js';
import { ConsoleService } from '../../src/backend/services/console-service.js';
import { PlayerService } from '../../src/backend/services/player-service.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';

describe('Express Static Hosting & SPA Routing Integration', () => {
  let tempPublicDir: string;
  let httpServer: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    // Create temporary mock public directory
    tempPublicDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bedrock-static-test-'));

    // Create index.html
    await fs.writeFile(
      path.join(tempPublicDir, 'index.html'),
      '<!DOCTYPE html><html><head><title>Minecraft Dashboard</title></head><body><div id="app"></div></body></html>',
      'utf-8'
    );

    // Create styles/main.css
    await fs.mkdir(path.join(tempPublicDir, 'styles'), { recursive: true });
    await fs.writeFile(
      path.join(tempPublicDir, 'styles', 'main.css'),
      ':root { --primary-bg: #0B0F19; } body { background: var(--primary-bg); }',
      'utf-8'
    );

    // Create scripts/app.js
    await fs.mkdir(path.join(tempPublicDir, 'scripts'), { recursive: true });
    await fs.writeFile(
      path.join(tempPublicDir, 'scripts', 'app.js'),
      'console.log("Minecraft Bedrock Dashboard Loaded");',
      'utf-8'
    );

    // Create Express app with custom publicDir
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

  it('GET /: serves index.html with 200 and text/html MIME type', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    const text = await res.text();
    expect(text).toContain('<title>Minecraft Dashboard</title>');
  });

  it('GET /index.html: serves index.html directly', async () => {
    const res = await fetch(`${baseUrl}/index.html`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
  });

  it('GET /styles/main.css: serves CSS with text/css MIME type', async () => {
    const res = await fetch(`${baseUrl}/styles/main.css`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/css');
    const css = await res.text();
    expect(css).toContain('--primary-bg');
  });

  it('GET /scripts/app.js: serves JavaScript with javascript MIME type', async () => {
    const res = await fetch(`${baseUrl}/scripts/app.js`);
    expect(res.status).toBe(200);
    const contentType = res.headers.get('Content-Type');
    expect(contentType?.includes('javascript')).toBe(true);
  });

  it('GET /players & /console (SPA deep links): fall back to index.html', async () => {
    const resPlayers = await fetch(`${baseUrl}/players`);
    expect(resPlayers.status).toBe(200);
    expect(resPlayers.headers.get('Content-Type')).toContain('text/html');
    const text = await resPlayers.text();
    expect(text).toContain('<div id="app"></div>');

    const resConsole = await fetch(`${baseUrl}/console`);
    expect(resConsole.status).toBe(200);
    expect(resConsole.headers.get('Content-Type')).toContain('text/html');
  });

  it('GET /api and /api/unknown: return 404 JSON, NEVER falling through to HTML', async () => {
    const resRootApi = await fetch(`${baseUrl}/api`);
    expect(resRootApi.status).toBe(404);
    expect(resRootApi.headers.get('Content-Type')).toContain('application/json');
    const jsonRoot = await resRootApi.json();
    expect(jsonRoot.success).toBe(false);

    const resSubApi = await fetch(`${baseUrl}/api/non_existent_route`);
    expect(resSubApi.status).toBe(404);
    expect(resSubApi.headers.get('Content-Type')).toContain('application/json');
    const jsonSub = await resSubApi.json();
    expect(jsonSub.success).toBe(false);
  });
});

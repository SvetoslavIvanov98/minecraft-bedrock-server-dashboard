import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiClient, ApiError } from '../../../src/frontend/scripts/api.js';

describe('Frontend ApiClient Unit Tests', () => {
  let client: ApiClient;
  const originalFetch = global.fetch;

  beforeEach(() => {
    client = new ApiClient('/api');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('getStatus(): fetches /api/status and parses response', async () => {
    const mockStatus = {
      online: true,
      motd: 'Bedrock Dedicated Server',
      playerCount: 3,
      maxPlayers: 10,
      version: '1.20.80',
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockStatus,
    });

    const result = await client.getStatus();
    expect(global.fetch).toHaveBeenCalledWith('/api/status', expect.any(Object));
    expect(result.online).toBe(true);
    expect(result.playerCount).toBe(3);
  });

  it('getStatus(): handles HTTP 503 RCON disconnect gracefully', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ success: false, error: 'RCON disconnected' }),
    });

    await expect(client.getStatus()).rejects.toThrow('RCON disconnected');
  });

  it('getPlayers(): parses online players, banned list, and whitelist', async () => {
    const mockData = {
      online: [{ name: 'Steve', xuid: '12345678' }],
      banned: ['BadActor'],
      whitelist: ['Steve', 'Alex'],
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockData,
    });

    const result = await client.getPlayers();
    expect(result.online.length).toBe(1);
    expect(result.banned).toContain('BadActor');
  });

  it('kickPlayer(): dispatches POST /api/players/kick with player and reason', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, message: 'Kicked Steve' }),
    });

    const res = await client.kickPlayer('Steve', 'Rules violation');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/players/kick',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve', reason: 'Rules violation' }),
      })
    );
    expect(res.success).toBe(true);
  });

  it('banPlayer(): dispatches POST /api/players/ban', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, message: 'Banned Steve' }),
    });

    const res = await client.banPlayer('Steve', 'Griefing');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/players/ban',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve', reason: 'Griefing' }),
      })
    );
    expect(res.success).toBe(true);
  });

  it('unbanPlayer(): dispatches POST /api/players/unban', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, message: 'Unbanned Steve' }),
    });

    const res = await client.unbanPlayer('Steve');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/players/unban',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player: 'Steve' }),
      })
    );
    expect(res.success).toBe(true);
  });

  it('manageWhitelist() & whitelistAction(): dispatches POST /api/players/whitelist for add/remove/on/off', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, message: 'Added Steve to whitelist' }),
    });

    const res = await client.whitelistAction('add', 'Steve');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/players/whitelist',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', player: 'Steve' }),
      })
    );
    expect(res.success).toBe(true);
  });

  it('getSettings(): fetches /api/settings', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ properties: { 'server-name': 'Test' }, raw: 'server-name=Test' }),
    });

    const result = await client.getSettings();
    expect(result.properties['server-name']).toBe('Test');
    expect(result.raw).toBe('server-name=Test');
  });

  it('saveSettings() & updateSettings(): sends PUT /api/settings with dictionary or raw', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, message: 'Saved' }),
    });

    await client.updateSettings({ properties: { 'max-players': '20' } });
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/settings',
      expect.objectContaining({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ properties: { 'max-players': '20' } }),
      })
    );
  });

  it('executeConsoleCommand() & executeCommand(): dispatches POST /api/console/command and returns output', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, output: 'Teleported Steve to 0 64 0' }),
    });

    const res = await client.executeCommand('tp Steve 0 64 0');
    expect(res.output).toBe('Teleported Steve to 0 64 0');
  });

  it('handles validationErrors in ApiError', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: 'Validation failed',
        validationErrors: { 'server-port': 'Must be an integer' },
      }),
    });

    try {
      await client.saveSettings({ properties: { 'server-port': 'abc' } });
      expect.fail('Should have thrown ApiError');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(400);
      expect(apiErr.validationErrors).toEqual({ 'server-port': 'Must be an integer' });
    }
  });

  // --- Milestone 8: File System & Dynamic Path Tests ---

  it('listFs(): fetches /api/fs/list with no path (default active directory)', async () => {
    const mockListing = {
      success: true,
      currentPath: '/host/C/BedrockServer',
      hostPath: 'C:\\BedrockServer',
      parentPath: '/host/C',
      parentHostPath: 'C:\\',
      isRoot: false,
      drives: ['C:', 'D:'],
      entries: [
        { name: 'server.properties', path: '/host/C/BedrockServer/server.properties', hostPath: 'C:\\BedrockServer\\server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 2048, modifiedAt: 1700000000000, accessible: true },
        { name: 'worlds', path: '/host/C/BedrockServer/worlds', hostPath: 'C:\\BedrockServer\\worlds', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true }
      ],
      summary: { totalEntries: 2, directoryCount: 1, fileCount: 1, propertiesFileCount: 1 }
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockListing,
    });

    const result = await client.listFs();
    expect(global.fetch).toHaveBeenCalledWith('/api/fs/list', expect.any(Object));
    expect(result.success).toBe(true);
    expect(result.entries.length).toBe(2);
    expect(result.drives).toEqual(['C:', 'D:']);
  });

  it('listFs(): fetches /api/fs/list?path=... properly URI encoded', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, currentPath: 'D:\\Games', entries: [] }),
    });

    await client.listFs('D:\\Games & Server\\Config');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/fs/list?path=D%3A%5CGames%20%26%20Server%5CConfig',
      expect.any(Object)
    );
  });

  it('listFs(): handles HTTP 403 Access Denied with enriched ApiError', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({
        success: false,
        error: "Access Denied: 'C:\\System Volume Information'",
        code: 'EACCES',
        currentPath: '/host/C/System Volume Information',
        hostPath: 'C:\\System Volume Information'
      }),
    });

    try {
      await client.listFs('C:\\System Volume Information');
      expect.fail('Should have thrown ApiError');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(403);
      expect(apiErr.code).toBe('EACCES');
      expect(apiErr.hostPath).toBe('C:\\System Volume Information');
      expect(apiErr.message).toContain('Access Denied');
    }
  });

  it('getCurrentPropertiesPath(): returns active path info', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        currentPath: '/host/C/BedrockServer/server.properties',
        hostPath: 'C:\\BedrockServer\\server.properties',
        exists: true
      }),
    });

    const res = await client.getCurrentPropertiesPath();
    expect(global.fetch).toHaveBeenCalledWith('/api/fs/current-path', expect.any(Object));
    expect(res.hostPath).toBe('C:\\BedrockServer\\server.properties');
    expect(res.exists).toBe(true);
  });

  it('setPropertiesPath(): dispatches POST /api/fs/set-properties-path and returns new properties', async () => {
    const mockResponse = {
      success: true,
      message: 'Server properties path updated successfully',
      path: '/host/C/AltServer/server.properties',
      hostPath: 'C:\\AltServer\\server.properties',
      properties: { 'server-name': 'Alt World', 'max-players': '20' },
      raw: 'server-name=Alt World\nmax-players=20\n'
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockResponse,
    });

    const res = await client.setPropertiesPath('C:\\AltServer\\server.properties');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/fs/set-properties-path',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'C:\\AltServer\\server.properties' }),
      })
    );
    expect(res.success).toBe(true);
    expect(res.properties['server-name']).toBe('Alt World');
  });
});

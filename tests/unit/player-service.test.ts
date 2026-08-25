import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PlayerService,
  parseListOutput,
  parseBanListOutput,
  parseWhitelistListOutput,
  escapePlayerName,
} from '../../src/backend/services/player-service.js';
import { IRconClient } from '../../src/backend/rcon/types.js';
import { EventEmitter } from 'node:events';

describe('PlayerService Utility Functions', () => {
  describe('escapePlayerName', () => {
    it('returns simple gamertags as-is', () => {
      expect(escapePlayerName('Steve')).toBe('Steve');
      expect(escapePlayerName('Alex_123')).toBe('Alex_123');
    });

    it('wraps gamertags with spaces in quotes', () => {
      expect(escapePlayerName('Master Chief 117')).toBe('"Master Chief 117"');
      expect(escapePlayerName('Red Leader 1')).toBe('"Red Leader 1"');
    });

    it('strips newlines and control characters', () => {
      expect(escapePlayerName('Steve\n\r\0')).toBe('Steve');
      expect(escapePlayerName('Steve\n123')).toBe('Steve123');
    });

    it('handles already quoted strings with spaces safely', () => {
      expect(escapePlayerName('"Master Chief"')).toBe('"Master Chief"');
    });
  });

  describe('parseListOutput', () => {
    it('parses empty player list', () => {
      const output = 'There are 0/10 players online:';
      const result = parseListOutput(output);
      expect(result.playerCount).toBe(0);
      expect(result.maxPlayers).toBe(10);
      expect(result.players).toEqual([]);
    });

    it('parses player list with standard names', () => {
      const output = 'There are 3/10 players online:\nSteve, Alex, ZombieHunter';
      const result = parseListOutput(output);
      expect(result.playerCount).toBe(3);
      expect(result.maxPlayers).toBe(10);
      expect(result.players).toEqual([
        { name: 'Steve' },
        { name: 'Alex' },
        { name: 'ZombieHunter' },
      ]);
    });

    it('parses player list with XUIDs', () => {
      const output =
        'There are 2/20 players online:\nSteve (xuid: 253541234567890), Alex (xuid: 253549876543210)';
      const result = parseListOutput(output);
      expect(result.playerCount).toBe(2);
      expect(result.maxPlayers).toBe(20);
      expect(result.players).toEqual([
        { name: 'Steve', xuid: '253541234567890' },
        { name: 'Alex', xuid: '253549876543210' },
      ]);
    });

    it('parses alternative header format "out of"', () => {
      const output = 'There are 1 out of 8 players online:\nPlayerOne';
      const result = parseListOutput(output);
      expect(result.playerCount).toBe(1);
      expect(result.maxPlayers).toBe(8);
      expect(result.players).toEqual([{ name: 'PlayerOne' }]);
    });

    it('handles empty or malformed strings gracefully', () => {
      expect(parseListOutput('')).toEqual({ playerCount: 0, maxPlayers: 0, players: [] });
      expect(parseListOutput('Random server output')).toEqual({ playerCount: 0, maxPlayers: 0, players: [] });
    });
  });

  describe('parseBanListOutput', () => {
    it('returns empty array when no banned players', () => {
      expect(parseBanListOutput('There are no banned players')).toEqual([]);
      expect(parseBanListOutput('')).toEqual([]);
    });

    it('parses banned players with reasons', () => {
      const output = `There are 2 banned player(s):
BadActor1: Spamming chat
BadActor2: Flying hacks`;
      const result = parseBanListOutput(output);
      expect(result).toEqual([
        { name: 'BadActor1', reason: 'Spamming chat' },
        { name: 'BadActor2', reason: 'Flying hacks' },
      ]);
    });

    it('parses banned players without reasons', () => {
      const output = `There are 1 banned player(s):
Griefer123`;
      const result = parseBanListOutput(output);
      expect(result).toEqual([{ name: 'Griefer123' }]);
    });
  });

  describe('parseWhitelistListOutput', () => {
    it('returns empty array when whitelist is empty', () => {
      expect(parseWhitelistListOutput('There are no allowlisted players')).toEqual([]);
      expect(parseWhitelistListOutput('There are no whitelisted players')).toEqual([]);
      expect(parseWhitelistListOutput('')).toEqual([]);
    });

    it('parses comma-separated allowlisted players', () => {
      const output = 'There are 2 allowlisted players: Steve, Alex';
      expect(parseWhitelistListOutput(output)).toEqual(['Steve', 'Alex']);
    });

    it('parses "(out of X seen)" allowlist header', () => {
      const output = 'There are 3 (out of 3 seen) allowlisted players: Steve, Alex, Notch';
      expect(parseWhitelistListOutput(output)).toEqual(['Steve', 'Alex', 'Notch']);
    });
  });
});

describe('PlayerService Class Operations', () => {
  let mockRcon: IRconClient;

  beforeEach(() => {
    const emitter = new EventEmitter();
    mockRcon = Object.assign(emitter, {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn(),
      isConnected: vi.fn().mockReturnValue(true),
      getState: vi.fn().mockReturnValue('CONNECTED'),
    }) as unknown as IRconClient;
  });

  it('getStatus returns server status when online', async () => {
    (mockRcon.sendCommand as any).mockResolvedValueOnce('There are 2/10 players online:\nSteve, Alex');
    const service = new PlayerService(mockRcon);

    const status = await service.getStatus();
    expect(status.online).toBe(true);
    expect(status.playerCount).toBe(2);
    expect(status.maxPlayers).toBe(10);
  });

  it('getStatus returns graceful offline status when RCON is disconnected', async () => {
    (mockRcon.isConnected as any).mockReturnValue(false);
    const service = new PlayerService(mockRcon);

    const status = await service.getStatus();
    expect(status.online).toBe(false);
    expect(status.playerCount).toBe(0);
    expect(mockRcon.sendCommand).not.toHaveBeenCalled();
  });

  it('getPlayers queries online, banned, and whitelist players', async () => {
    (mockRcon.sendCommand as any).mockImplementation((cmd: string) => {
      if (cmd.startsWith('list')) {
        return Promise.resolve('There are 1/10 players online:\nSteve (xuid: 111)');
      }
      if (cmd.startsWith('ban-list') || cmd.startsWith('banlist')) {
        return Promise.resolve('There are 1 banned player(s):\nBadGuy: Griefing');
      }
      if (cmd.startsWith('whitelist') || cmd.startsWith('allowlist')) {
        return Promise.resolve('There are 2 allowlisted players: Steve, Alex');
      }
      return Promise.resolve('');
    });

    const service = new PlayerService(mockRcon);
    const result = await service.getPlayers();

    expect(result.online).toEqual([{ name: 'Steve', xuid: '111' }]);
    expect(result.banned).toEqual(['BadGuy']);
    expect(result.whitelist).toEqual(['Steve', 'Alex']);
  });

  it('reconnects before returning the offline fallback', async () => {
    let connected = false;
    (mockRcon.isConnected as any).mockImplementation(() => connected);
    (mockRcon.connect as any).mockImplementation(async () => {
      connected = true;
    });
    (mockRcon.sendCommand as any).mockImplementation((cmd: string) => {
      if (cmd === 'list ids') return Promise.resolve('There are 1/10 players online:\nSteve (xuid: 111)');
      if (cmd === 'ban-list') return Promise.resolve('There are no banned players');
      if (cmd === 'whitelist list') return Promise.resolve('There are no allowlisted players');
      return Promise.resolve('');
    });

    const service = new PlayerService(mockRcon);
    const result = await service.getPlayers();

    expect(mockRcon.connect).toHaveBeenCalledOnce();
    expect(result.online).toEqual([{ name: 'Steve', xuid: '111' }]);
    expect(result.onlineCount).toBe(1);
  });

  it('kickPlayer executes kick command with reason and returns success', async () => {
    (mockRcon.sendCommand as any).mockResolvedValueOnce("Kicked Steve from the game: 'AFK'");
    const service = new PlayerService(mockRcon);

    const result = await service.kickPlayer('Steve', 'AFK');
    expect(mockRcon.sendCommand).toHaveBeenCalledWith('kick Steve AFK');
    expect(result.success).toBe(true);
    expect(result.message).toContain('Kicked Steve');
  });

  it('kickPlayer escapes gamertags with spaces', async () => {
    (mockRcon.sendCommand as any).mockResolvedValueOnce("Kicked Master Chief from the game");
    const service = new PlayerService(mockRcon);

    await service.kickPlayer('Master Chief');
    expect(mockRcon.sendCommand).toHaveBeenCalledWith('kick "Master Chief"');
  });

  it('banPlayer and unbanPlayer execute commands correctly', async () => {
    (mockRcon.sendCommand as any)
      .mockResolvedValueOnce('Banned player: BadGuy (Hacks)')
      .mockResolvedValueOnce('Unbanned player: BadGuy');

    const service = new PlayerService(mockRcon);

    const banResult = await service.banPlayer('BadGuy', 'Hacks');
    expect(banResult.success).toBe(true);
    expect(mockRcon.sendCommand).toHaveBeenCalledWith('ban BadGuy Hacks');

    const unbanResult = await service.unbanPlayer('BadGuy');
    expect(unbanResult.success).toBe(true);
    expect(mockRcon.sendCommand).toHaveBeenCalledWith('unban BadGuy');
  });

  it('manageWhitelist handles on, off, reload, add, remove', async () => {
    (mockRcon.sendCommand as any)
      .mockResolvedValueOnce('Allowlist is now turned on')
      .mockResolvedValueOnce('Allowlist is now turned off')
      .mockResolvedValueOnce('Player added to allowlist')
      .mockResolvedValueOnce('Player removed from allowlist')
      .mockResolvedValueOnce('Allowlist reloaded from file');

    const service = new PlayerService(mockRcon);

    const onRes = await service.manageWhitelist('on');
    expect(onRes.success).toBe(true);

    const offRes = await service.manageWhitelist('off');
    expect(offRes.success).toBe(true);

    const addRes = await service.manageWhitelist('add', 'Steve');
    expect(addRes.success).toBe(true);

    const remRes = await service.manageWhitelist('remove', 'Steve');
    expect(remRes.success).toBe(true);

    const relRes = await service.manageWhitelist('reload');
    expect(relRes.success).toBe(true);
  });

  it('manageWhitelist returns error when player is missing for add/remove', async () => {
    const service = new PlayerService(mockRcon);

    const addRes = await service.manageWhitelist('add', '');
    expect(addRes.success).toBe(false);
    expect(addRes.message).toContain('player');
    expect(mockRcon.sendCommand).not.toHaveBeenCalled();
  });

  it('throws error when executing commands while RCON is disconnected', async () => {
    (mockRcon.isConnected as any).mockReturnValue(false);
    const service = new PlayerService(mockRcon);

    await expect(service.kickPlayer('Steve')).rejects.toThrow('RCON server is not connected');
    await expect(service.banPlayer('Steve')).rejects.toThrow('RCON server is not connected');
    await expect(service.unbanPlayer('Steve')).rejects.toThrow('RCON server is not connected');
    await expect(service.manageWhitelist('on')).rejects.toThrow('RCON server is not connected');
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { MockGameState } from '../../src/backend/rcon/mock-state.js';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';

describe('Mock Bedrock RCON Server State & Command Engine (Unit)', () => {
  let state: MockGameState;
  let server: MockBedrockRconServer;

  beforeEach(() => {
    state = new MockGameState({
      maxPlayers: 10,
      initialPlayers: ['Steve', 'Alex'],
      initialWhitelist: ['Steve'],
      whitelistEnabled: false,
    });
    server = new MockBedrockRconServer({
      password: 'testpassword',
      maxPlayers: 10,
      initialPlayers: ['Steve', 'Alex'],
    });
  });

  describe('MockGameState Mutations', () => {
    it('should track online players and generate valid xuids', () => {
      expect(state.getOnlineCount()).toBe(2);
      expect(state.getOnlinePlayers()).toContain('Steve');
      expect(state.getOnlinePlayers()).toContain('Alex');

      const p = state.getPlayer('Steve');
      expect(p?.name).toBe('Steve');
      expect(p?.xuid).toBeDefined();
      expect(p?.xuid.startsWith('25354')).toBe(true);
    });

    it('should add and remove players dynamically', () => {
      state.addPlayer('ProGamer');
      expect(state.getOnlineCount()).toBe(3);
      expect(state.getOnlinePlayers()).toContain('ProGamer');

      const removed = state.removePlayer('ProGamer');
      expect(removed).toBe(true);
      expect(state.getOnlineCount()).toBe(2);
    });

    it('should ban players and kick them if online', () => {
      state.banPlayer('Steve', 'Cheating');
      expect(state.isBanned('Steve')).toBe(true);
      expect(state.getOnlinePlayers()).not.toContain('Steve');

      const unbanned = state.unbanPlayer('Steve');
      expect(unbanned).toBe(true);
      expect(state.isBanned('Steve')).toBe(false);
    });

    it('should manage whitelist entries and status toggle', () => {
      expect(state.isWhitelisted('Steve')).toBe(true);
      expect(state.isWhitelisted('Alex')).toBe(false);

      state.addWhitelist('Alex');
      expect(state.isWhitelisted('Alex')).toBe(true);

      state.removeWhitelist('Alex');
      expect(state.isWhitelisted('Alex')).toBe(false);

      expect(state.whitelistEnabled).toBe(false);
      state.whitelistEnabled = true;
      expect(state.whitelistEnabled).toBe(true);
    });

    it('should record server log lines with timestamps', () => {
      state.addLog('Server test log line');
      const logs = state.getLogs();
      expect(logs.length).toBeGreaterThan(0);
      expect(logs[logs.length - 1]).toContain('Server test log line');
    });
  });

  describe('Bedrock Command Parser Execution', () => {
    it('should execute "list" command with exact BDS formatting', () => {
      const output = server.executeCommand('list');
      expect(output).toContain('There are 2/10 players online:');
      expect(output).toContain('Steve');
      expect(output).toContain('Alex');
    });

    it('should execute "list ids" command returning xuids', () => {
      const output = server.executeCommand('list ids');
      expect(output).toContain('There are 2/10 players online:');
      expect(output).toContain('(xuid:');
    });

    it('should execute "kick" command with custom and default reasons', () => {
      const kickReasonOutput = server.executeCommand('kick Steve "Griefing spawn"');
      expect(kickReasonOutput).toBe("Kicked Steve from the game: 'Griefing spawn'");
      expect(server.getOnlinePlayers()).not.toContain('Steve');

      const notFoundOutput = server.executeCommand('kick NonExistentPlayer');
      expect(notFoundOutput).toBe('Could not find player NonExistentPlayer');
    });

    it('should execute "ban" and "unban" commands', () => {
      const banOutput = server.executeCommand('ban Alex "Violating rules"');
      expect(banOutput).toBe('Banned player: Alex (Violating rules)');
      expect(server.getBannedPlayers()).toContain('Alex');

      const unbanOutput = server.executeCommand('unban Alex');
      expect(unbanOutput).toBe('Unbanned player: Alex');
      expect(server.getBannedPlayers()).not.toContain('Alex');
    });

    it('should execute "whitelist" subcommands (on, off, add, remove, list)', () => {
      expect(server.executeCommand('whitelist on')).toBe('Allowlist is now turned on');
      expect(server.isWhitelistEnabled()).toBe(true);

      expect(server.executeCommand('whitelist off')).toBe('Allowlist is now turned off');
      expect(server.isWhitelistEnabled()).toBe(false);

      expect(server.executeCommand('whitelist add Notch')).toBe('Player added to allowlist');
      expect(server.getWhitelist()).toContain('Notch');

      expect(server.executeCommand('whitelist remove Notch')).toBe('Player removed from allowlist');
      expect(server.getWhitelist()).not.toContain('Notch');
    });

    it('should execute "say" command and log to console', () => {
      const output = server.executeCommand('say Hello Bedrock World');
      expect(output).toBe('[Server] Hello Bedrock World');
      expect(server.state.getLogs()).toContainEqual(expect.stringContaining('[Server] Hello Bedrock World'));
    });

    it('should execute "gamerule" command for queries and updates', () => {
      const queryOutput = server.executeCommand('gamerule showcoordinates');
      expect(queryOutput).toBe('Gamerule showcoordinates is currently set to: true');

      const updateOutput = server.executeCommand('gamerule showcoordinates false');
      expect(updateOutput).toBe('Gamerule showcoordinates has been updated to false');

      const verifyOutput = server.executeCommand('gamerule showcoordinates');
      expect(verifyOutput).toBe('Gamerule showcoordinates is currently set to: false');
    });

    it('should return BDS-formatted unknown command error for unrecognized input', () => {
      const output = server.executeCommand('invalidcommand123');
      expect(output).toBe(
        'Unknown command: invalidcommand123. Please check that the command exists and that you have permission to use it.'
      );
    });

    it('should allow custom command handlers to be registered', () => {
      server.registerCommand('customping', () => 'pong 123');
      const output = server.executeCommand('customping');
      expect(output).toBe('pong 123');
    });
  });
});

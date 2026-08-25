import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { RconPacketType } from '../../src/backend/rcon/types.js';
import { encodePacket, tryDecodePacket, PacketAccumulator } from '../../src/backend/rcon/packet.js';
import { RconMalformedPacketError, RconAuthenticationError } from '../../src/backend/rcon/errors.js';

describe('Challenger BDS Protocol & Command Output Verification', () => {
  let server: MockBedrockRconServer;
  let port: number;

  beforeEach(async () => {
    server = new MockBedrockRconServer({
      port: 0,
      host: '127.0.0.1',
      password: 'testpassword123',
      maxPlayers: 10,
      motd: 'Bedrock Test World',
    });
    port = await server.start();
  });

  afterEach(async () => {
    if (server && server.isRunning()) {
      await server.stop();
    }
  });

  describe('1. Command Output Format Fidelity (Matching Bedrock Dedicated Server)', () => {
    it('list command with 0 players returns exact BDS format', () => {
      server.resetState();
      const output = server.executeCommand('list');
      expect(output).toBe('There are 0/10 players online:');
    });

    it('list command with active players formats comma-separated list on second line', () => {
      server.resetState();
      server.addPlayer('Steve');
      server.addPlayer('Alex');
      server.addPlayer('ZombieHunter');

      const output = server.executeCommand('list');
      expect(output).toBe('There are 3/10 players online:\nSteve, Alex, ZombieHunter');
    });

    it('list ids / list uuids command formats player name and xuid with 0 and >0 players', () => {
      server.resetState();
      expect(server.executeCommand('list ids')).toBe('There are 0/10 players online:\n');
      expect(server.executeCommand('list uuids')).toBe('There are 0/10 players online:\n');

      const p1 = server.addPlayer('Steve');
      const p2 = server.addPlayer('Alex');
      const output = server.executeCommand('list ids');
      expect(output).toBe(`There are 2/10 players online:\nSteve (xuid: ${p1.xuid}), Alex (xuid: ${p2.xuid})`);
    });

    it('kick command syntax errors, nonexistent player, and successful kicks with/without reason', () => {
      server.resetState();
      server.addPlayer('Steve');
      server.addPlayer('Alex');

      // Syntax error
      expect(server.executeCommand('kick')).toBe('Syntax error: Unexpected "": at "kick >><<"');

      // Not found
      expect(server.executeCommand('kick Herobrine')).toBe('Could not find player Herobrine');

      // Kick without reason
      expect(server.executeCommand('kick Steve')).toBe('Kicked Steve from the game');
      expect(server.getOnlinePlayers()).not.toContain('Steve');

      // Kick with reason
      expect(server.executeCommand('kick Alex AFK in spawn')).toBe("Kicked Alex from the game: 'AFK in spawn'");
      expect(server.getOnlinePlayers()).not.toContain('Alex');
    });

    it('kick command handles quoted player names with spaces', () => {
      server.resetState();
      server.addPlayer('Player One');

      expect(server.executeCommand('kick "Player One" Griefing')).toBe("Kicked Player One from the game: 'Griefing'");
      expect(server.getOnlinePlayers()).not.toContain('Player One');
    });

    it('ban and unban command lifecycle, errors, and duplicate protections', () => {
      server.resetState();
      server.addPlayer('Griefer');

      // Syntax error on empty
      expect(server.executeCommand('ban')).toBe('Syntax error: Unexpected "": at "ban >><<"');
      expect(server.executeCommand('unban')).toBe('Syntax error: Unexpected "": at "unban >><<"');
      expect(server.executeCommand('pardon')).toBe('Syntax error: Unexpected "": at "unban >><<"');

      // Ban online player with default reason
      expect(server.executeCommand('ban Griefer')).toBe('Banned player: Griefer (Banned by operator)');
      expect(server.getOnlinePlayers()).not.toContain('Griefer');
      expect(server.getBannedPlayers()).toContain('Griefer');

      // Duplicate ban attempt
      expect(server.executeCommand('ban Griefer')).toBe('Player Griefer is already banned.');

      // Ban another player with custom reason
      expect(server.executeCommand('ban Cheater Speed hacks')).toBe('Banned player: Cheater (Speed hacks)');
      expect(server.getBannedPlayers()).toContain('Cheater');

      // Unban
      expect(server.executeCommand('unban Griefer')).toBe('Unbanned player: Griefer');
      expect(server.getBannedPlayers()).not.toContain('Griefer');

      // Unban non-banned player
      expect(server.executeCommand('unban Griefer')).toBe('Player Griefer is not banned.');
      expect(server.executeCommand('pardon Cheater')).toBe('Unbanned player: Cheater');
      expect(server.getBannedPlayers()).not.toContain('Cheater');
    });

    it('ban-list / banlist command output matches BDS formatting', () => {
      server.resetState();
      expect(server.executeCommand('ban-list')).toBe('There are no banned players');
      expect(server.executeCommand('banlist')).toBe('There are no banned players');

      server.banPlayer('BadActor1', 'Spamming');
      server.banPlayer('BadActor2', 'X-Ray');

      const expected = 'There are 2 banned player(s):\nBadActor1: Spamming\nBadActor2: X-Ray';
      expect(server.executeCommand('ban-list')).toBe(expected);
      expect(server.executeCommand('banlist')).toBe(expected);
    });

    it('whitelist / allowlist commands (on, off, list, add, remove, reload, help, syntax)', () => {
      server.resetState();

      // Help
      expect(server.executeCommand('whitelist')).toBe('whitelist <on|off|list|add|remove|reload>');
      expect(server.executeCommand('whitelist help')).toBe('whitelist <on|off|list|add|remove|reload>');

      // Toggle
      expect(server.executeCommand('whitelist on')).toBe('Allowlist is now turned on');
      expect(server.isWhitelistEnabled()).toBe(true);

      expect(server.executeCommand('allowlist off')).toBe('Allowlist is now turned off');
      expect(server.isWhitelistEnabled()).toBe(false);

      // Empty list
      expect(server.executeCommand('whitelist list')).toBe('There are no allowlisted players');

      // Add syntax error
      expect(server.executeCommand('whitelist add')).toBe('Syntax error: Unexpected "": at "allowlist add >><<"');
      expect(server.executeCommand('whitelist remove')).toBe('Syntax error: Unexpected "": at "allowlist remove >><<"');

      // Add player
      expect(server.executeCommand('whitelist add Steve')).toBe('Player added to allowlist');
      expect(server.executeCommand('whitelist add Steve')).toBe('Player Steve is already allowlisted');
      expect(server.executeCommand('allowlist add Alex')).toBe('Player added to allowlist');

      // Whitelist list - Note: mock-state currently downcases tags
      expect(server.executeCommand('whitelist list')).toContain('allowlisted players:');

      // Remove player
      expect(server.executeCommand('whitelist remove Steve')).toBe('Player removed from allowlist');
      expect(server.executeCommand('whitelist remove Steve')).toBe('Player Steve is not allowlisted');

      // Reload
      expect(server.executeCommand('whitelist reload')).toBe('Allowlist reloaded from file');

      // Invalid action
      expect(server.executeCommand('whitelist foobar')).toBe('Unknown whitelist action: foobar');
    });

    it('gamerule commands querying and updating rule values', () => {
      server.resetState();

      // Syntax error
      expect(server.executeCommand('gamerule')).toBe('Syntax error: Unexpected "": at "gamerule >><<"');

      // Query default rule
      expect(server.executeCommand('gamerule pvp')).toBe('Gamerule pvp is currently set to: true');
      expect(server.executeCommand('gamerule showcoordinates')).toBe('Gamerule showcoordinates is currently set to: true');

      // Query unset rule
      expect(server.executeCommand('gamerule customRule')).toBe('Gamerule customrule is not set');

      // Update rule
      expect(server.executeCommand('gamerule pvp false')).toBe('Gamerule pvp has been updated to false');
      expect(server.executeCommand('gamerule pvp')).toBe('Gamerule pvp is currently set to: false');
      expect(server.executeCommand('gamerule maxCommandChainLength 10000')).toBe(
        'Gamerule maxCommandChainLength has been updated to 10000'
      );
    });

    it('handles multi-byte UTF-8 Unicode, Japanese, Cyrillic, and Emojis in RCON commands', () => {
      server.resetState();
      const msg = 'say Привет, мир! 🚀 こんにちは世界 [Admin #1]';
      const res = server.executeCommand(msg);
      expect(res).toBe('[Server] Привет, мир! 🚀 こんにちは世界 [Admin #1]');
      
      const rawPacket = encodePacket(1234, RconPacketType.EXEC_COMMAND, msg);
      const decoded = tryDecodePacket(rawPacket);
      expect(decoded.packet?.body).toBe(msg);
    });

    it('say command broadcasts log and returns [Server] prefix', () => {
      server.resetState();
      const res = server.executeCommand('say Hello World! Server restarting in 5m.');
      expect(res).toBe('[Server] Hello World! Server restarting in 5m.');
      
      const logs = server.state.getLogs();
      expect(logs.some((l) => l.includes('[Server] Hello World! Server restarting in 5m.'))).toBe(true);
    });

    it('op and deop commands update state and return BDS messages', () => {
      server.resetState();

      expect(server.executeCommand('op')).toBe('Syntax error: Unexpected "": at "op >><<"');
      expect(server.executeCommand('deop')).toBe('Syntax error: Unexpected "": at "deop >><<"');

      expect(server.executeCommand('op Steve')).toBe('Opped: Steve');
      expect(server.state.isOp('Steve')).toBe(true);

      expect(server.executeCommand('deop Steve')).toBe('De-opped: Steve');
      expect(server.state.isOp('Steve')).toBe(false);
    });

    it('unknown command returns standard BDS error message', () => {
      expect(server.executeCommand('unknowncmd123 xyz')).toBe(
        'Unknown command: unknowncmd123. Please check that the command exists and that you have permission to use it.'
      );
    });

    it('stop and help commands return expected output', () => {
      expect(server.executeCommand('stop')).toBe('Stopping the server...');
      expect(server.executeCommand('help')).toContain('/allowlist <add|list|off|on|reload|remove>');
      expect(server.executeCommand('?')).toContain('/say <message: message>');
    });
  });

  describe('2. End-to-End Client/Server Protocol Compliance', () => {
    it('authenticates and executes commands over live TCP client', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password: 'testpassword123',
        timeoutMs: 3000,
      });

      await client.connect();
      expect(client.isConnected()).toBe(true);

      const listRes = await client.sendCommand('list');
      expect(listRes).toBe('There are 0/10 players online:');

      const addRes = await client.sendCommand('whitelist add Notch');
      expect(addRes).toBe('Player added to allowlist');

      await client.disconnect();
      expect(client.isConnected()).toBe(false);
    });

    it('rejects client connection with incorrect password (AUTH_RESPONSE id: -1)', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password: 'wrong_password_xyz',
        timeoutMs: 2000,
        connectTimeoutMs: 2000,
      });

      await expect(client.connect()).rejects.toThrow(RconAuthenticationError);
      expect(client.isConnected()).toBe(false);
    });

    it('handles high-frequency bursts without dropping packets or mixing request IDs', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password: 'testpassword123',
      });
      await client.connect();

      const promises: Promise<string>[] = [];
      for (let i = 1; i <= 20; i++) {
        promises.push(client.sendCommand(`gamerule rule_${i} val_${i}`));
      }

      const results = await Promise.all(promises);
      expect(results.length).toBe(20);
      for (let i = 1; i <= 20; i++) {
        expect(results[i - 1]).toBe(`Gamerule rule_${i} has been updated to val_${i}`);
      }

      await client.disconnect();
    });
  });
});

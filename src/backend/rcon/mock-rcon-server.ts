import * as net from 'node:net';
import { EventEmitter } from 'node:events';
import { RconPacketType, RconPacket } from './types.js';
import { encodePacket, PacketAccumulator } from './packet.js';
import { MockGameState, MockGameStateOptions, MockPlayer, MockBanEntry } from './mock-state.js';

export interface MockRconConfig extends MockGameStateOptions {
  /** Listening port (0 = auto-assign ephemeral port) */
  port?: number;
  /** Listening host (default: '127.0.0.1') */
  host?: string;
  /** RCON authorization password (default: 'minecraft') */
  password?: string;
  /** Artificial response delay in ms */
  responseDelayMs?: number;
}

export type CustomCommandHandler = (args: string[], rawArgs: string, state: MockGameState) => string;

/**
 * Stateful Standalone Mock Bedrock RCON Server for development and automated testing.
 */
export class MockBedrockRconServer extends EventEmitter {
  private server: net.Server | null = null;
  private port: number = 0;
  private host: string = '127.0.0.1';
  private password: string = 'minecraft';
  private responseDelayMs: number = 0;
  private simulateChunking: boolean = false;
  private chunkingSize: number = 2;
  private chunkingDelayMs: number = 5;

  private authenticatedSockets: Set<net.Socket> = new Set();
  private allSockets: Set<net.Socket> = new Set();
  private customHandlers: Map<string, CustomCommandHandler> = new Map();

  public readonly state: MockGameState;

  constructor(config: MockRconConfig = {}) {
    super();
    this.port = config.port ?? 0;
    this.host = config.host ?? '127.0.0.1';
    this.password = config.password ?? 'minecraft';
    this.responseDelayMs = config.responseDelayMs ?? 0;
    this.state = new MockGameState(config);
  }

  /**
   * Starts listening for incoming RCON TCP connections.
   */
  public async start(port?: number, host?: string): Promise<number> {
    if (this.server) {
      throw new Error('Mock RCON Server is already running');
    }

    const listenPort = port ?? this.port;
    const listenHost = host ?? this.host;

    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.handleConnection(socket));

      server.on('error', (err) => {
        this.emit('error', err);
        reject(err);
      });

      server.listen(listenPort, listenHost, () => {
        const address = server.address() as net.AddressInfo;
        this.port = address.port;
        this.host = address.address;
        this.server = server;
        this.state.addLog(`Mock RCON Server listening on ${this.host}:${this.port}`);
        this.emit('listening', { host: this.host, port: this.port });
        resolve(this.port);
      });
    });
  }

  /**
   * Stops the server and terminates all active client sockets.
   */
  public async stop(): Promise<void> {
    if (!this.server) {
      return;
    }

    this.forceCloseSockets();

    return new Promise((resolve, reject) => {
      this.server!.close((err) => {
        this.server = null;
        if (err) reject(err);
        else resolve();
      });
    });
  }

  public isRunning(): boolean {
    return this.server !== null;
  }

  public getPort(): number {
    return this.port;
  }

  public getHost(): number | string {
    return this.host;
  }

  public getActiveConnectionCount(): number {
    return this.allSockets.size;
  }

  public getAuthenticatedConnectionCount(): number {
    return this.authenticatedSockets.size;
  }

  // --- Fault Injection & Testing Controls ---

  public setSimulateChunking(enabled: boolean, chunkSize: number = 2, delayMs: number = 5): void {
    this.simulateChunking = enabled;
    this.chunkingSize = Math.max(1, chunkSize);
    this.chunkingDelayMs = Math.max(1, delayMs);
  }

  public setResponseDelay(ms: number): void {
    this.responseDelayMs = Math.max(0, ms);
  }

  public setPassword(password: string): void {
    this.password = password;
  }

  /**
   * Abruptly closes all active client connections to test client reconnect logic.
   */
  public forceCloseSockets(): void {
    for (const socket of this.allSockets) {
      try {
        socket.destroy();
      } catch {
        // Ignore errors during destroy
      }
    }
    this.allSockets.clear();
    this.authenticatedSockets.clear();
  }

  public simulateDisconnect(): void {
    this.forceCloseSockets();
  }

  // --- Custom Commands & Events ---

  public registerCommand(command: string, handler: CustomCommandHandler): void {
    this.customHandlers.set(command.toLowerCase().trim(), handler);
  }

  public broadcastLog(logLine: string): void {
    this.state.addLog(logLine);
    this.emit('log', logLine);
  }

  // --- State Accessors Delegation ---

  public addPlayer(name: string, ping?: number): MockPlayer {
    return this.state.addPlayer(name, ping);
  }

  public removePlayer(name: string): boolean {
    return this.state.removePlayer(name);
  }

  public getOnlinePlayers(): string[] {
    return this.state.getOnlinePlayers();
  }

  public setOnlinePlayers(players: string[]): void {
    this.state.reset();
    for (const p of players) {
      this.state.addPlayer(p);
    }
  }

  public banPlayer(name: string, reason?: string): void {
    this.state.banPlayer(name, reason);
  }

  public unbanPlayer(name: string): boolean {
    return this.state.unbanPlayer(name);
  }

  public getBannedPlayers(): string[] {
    return this.state.getBannedPlayers();
  }

  public addWhitelist(name: string): boolean {
    return this.state.addWhitelist(name);
  }

  public removeWhitelist(name: string): boolean {
    return this.state.removeWhitelist(name);
  }

  public getWhitelist(): string[] {
    return this.state.getWhitelist();
  }

  public isWhitelistEnabled(): boolean {
    return this.state.whitelistEnabled;
  }

  public setWhitelistEnabled(enabled: boolean): void {
    this.state.whitelistEnabled = enabled;
  }

  public resetState(): void {
    this.state.reset();
  }

  // --- Internal Socket & Protocol Handling ---

  private handleConnection(socket: net.Socket): void {
    this.allSockets.add(socket);
    const accumulator = new PacketAccumulator();

    socket.on('data', async (chunk) => {
      try {
        accumulator.append(chunk);
        const packets = accumulator.extractPackets();

        for (const packet of packets) {
          await this.processPacket(socket, packet);
        }
      } catch (err) {
        this.emit('packetError', err);
        socket.destroy();
      }
    });

    socket.on('close', () => {
      this.allSockets.delete(socket);
      this.authenticatedSockets.delete(socket);
    });

    socket.on('error', (err) => {
      this.emit('socketError', { error: err, remoteAddress: socket.remoteAddress });
      this.allSockets.delete(socket);
      this.authenticatedSockets.delete(socket);
    });
  }

  private async processPacket(socket: net.Socket, packet: RconPacket): Promise<void> {
    if (this.responseDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.responseDelayMs));
    }

    if (packet.type === RconPacketType.AUTH) {
      const isAuthSuccess = packet.body === this.password;
      if (isAuthSuccess) {
        this.authenticatedSockets.add(socket);
        this.state.addLog(`RCON client successfully authenticated from ${socket.remoteAddress}`);
        // Send AUTH_RESPONSE (Type 2) echoing client's Request ID
        await this.sendPacket(socket, packet.id, RconPacketType.AUTH_RESPONSE, '');
      } else {
        this.authenticatedSockets.delete(socket);
        this.state.addLog(`RCON authentication failed from ${socket.remoteAddress}`);
        // Send AUTH_RESPONSE (Type 2) with Request ID -1 to signify failure
        await this.sendPacket(socket, -1, RconPacketType.AUTH_RESPONSE, '');
      }
      return;
    }

    if (packet.type === RconPacketType.EXEC_COMMAND) {
      if (!this.authenticatedSockets.has(socket)) {
        // Unauthenticated command attempt
        await this.sendPacket(socket, packet.id, RconPacketType.RESPONSE_VALUE, 'Authentication required');
        return;
      }

      const response = this.executeCommand(packet.body);
      await this.sendPacket(socket, packet.id, RconPacketType.RESPONSE_VALUE, response);
      return;
    }

    // Default unknown packet handler
    await this.sendPacket(socket, packet.id, RconPacketType.RESPONSE_VALUE, '');
  }

  private async sendPacket(
    socket: net.Socket,
    id: number,
    type: RconPacketType,
    body: string
  ): Promise<void> {
    if (!socket.writable) return;

    const encoded = encodePacket(id, type, body);

    if (!this.simulateChunking) {
      socket.write(encoded);
      return;
    }

    // Chunking simulation: Write packet in small slices with delays
    for (let i = 0; i < encoded.length; i += this.chunkingSize) {
      if (!socket.writable) break;
      const slice = encoded.subarray(i, i + this.chunkingSize);
      socket.write(slice);
      if (this.chunkingDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.chunkingDelayMs));
      }
    }
  }

  /**
   * Bedrock Command Parser & Game State Dispatcher
   */
  public executeCommand(rawCommand: string): string {
    const trimmed = rawCommand.trim();
    if (!trimmed) return '';

    // Split command and arguments while handling quoted strings
    const tokens = this.tokenizeCommand(trimmed);
    const cmd = tokens[0]?.toLowerCase() ?? '';
    const args = tokens.slice(1);
    const rawArgs = trimmed.substring(tokens[0].length).trim();

    // Check custom handlers first
    if (this.customHandlers.has(cmd)) {
      return this.customHandlers.get(cmd)!(args, rawArgs, this.state);
    }

    switch (cmd) {
      case 'list': {
        const sub = args[0]?.toLowerCase();
        const onlinePlayers = this.state.getOnlinePlayerObjects();
        const count = onlinePlayers.length;
        const max = this.state.maxPlayers;

        if (sub === 'ids' || sub === 'uuids') {
          if (count === 0) {
            return `There are 0/${max} players online:\n`;
          }
          const formatted = onlinePlayers
            .map((p) => `${p.name} (xuid: ${p.xuid})`)
            .join(', ');
          return `There are ${count}/${max} players online:\n${formatted}`;
        }

        if (count === 0) {
          return `There are 0/${max} players online:`;
        }

        const names = onlinePlayers.map((p) => p.name).join(', ');
        return `There are ${count}/${max} players online:\n${names}`;
      }

      case 'kick': {
        if (args.length === 0) {
          return 'Syntax error: Unexpected "": at "kick >><<"';
        }
        const target = args[0];
        const reason = args.slice(1).join(' ');
        const player = this.state.getPlayer(target);

        if (!player) {
          return `Could not find player ${target}`;
        }

        this.state.removePlayer(target);
        if (reason) {
          return `Kicked ${player.name} from the game: '${reason}'`;
        }
        return `Kicked ${player.name} from the game`;
      }

      case 'ban': {
        if (args.length === 0) {
          return 'Syntax error: Unexpected "": at "ban >><<"';
        }
        const target = args[0];
        const reason = args.slice(1).join(' ') || 'Banned by operator';

        if (this.state.isBanned(target)) {
          return `Player ${target} is already banned.`;
        }

        this.state.banPlayer(target, reason);
        return `Banned player: ${target} (${reason})`;
      }

      case 'unban':
      case 'pardon': {
        if (args.length === 0) {
          return 'Syntax error: Unexpected "": at "unban >><<"';
        }
        const target = args[0];
        if (!this.state.isBanned(target)) {
          return `Player ${target} is not banned.`;
        }

        this.state.unbanPlayer(target);
        return `Unbanned player: ${target}`;
      }

      case 'ban-list':
      case 'banlist': {
        const banned = this.state.getBannedEntries();
        if (banned.length === 0) {
          return 'There are no banned players';
        }
        const entries = banned.map((b) => `${b.name}: ${b.reason}`).join('\n');
        return `There are ${banned.length} banned player(s):\n${entries}`;
      }

      case 'whitelist':
      case 'allowlist': {
        const sub = args[0]?.toLowerCase();
        if (!sub || sub === 'help') {
          return 'whitelist <on|off|list|add|remove|reload>';
        }

        if (sub === 'on') {
          this.state.whitelistEnabled = true;
          return 'Allowlist is now turned on';
        }

        if (sub === 'off') {
          this.state.whitelistEnabled = false;
          return 'Allowlist is now turned off';
        }

        if (sub === 'list') {
          const list = this.state.getWhitelist();
          if (list.length === 0) {
            return 'There are no allowlisted players';
          }
          return `There are ${list.length} (out of ${list.length} seen) allowlisted players: ${list.join(', ')}`;
        }

        if (sub === 'add') {
          const target = args[1];
          if (!target) return 'Syntax error: Unexpected "": at "allowlist add >><<"';
          const added = this.state.addWhitelist(target);
          if (added) {
            return 'Player added to allowlist';
          }
          return `Player ${target} is already allowlisted`;
        }

        if (sub === 'remove') {
          const target = args[1];
          if (!target) return 'Syntax error: Unexpected "": at "allowlist remove >><<"';
          const removed = this.state.removeWhitelist(target);
          if (removed) {
            return 'Player removed from allowlist';
          }
          return `Player ${target} is not allowlisted`;
        }

        if (sub === 'reload') {
          return 'Allowlist reloaded from file';
        }

        return `Unknown whitelist action: ${sub}`;
      }

      case 'op': {
        const target = args[0];
        if (!target) return 'Syntax error: Unexpected "": at "op >><<"';
        this.state.opPlayer(target);
        return `Opped: ${target}`;
      }

      case 'deop': {
        const target = args[0];
        if (!target) return 'Syntax error: Unexpected "": at "deop >><<"';
        this.state.deopPlayer(target);
        return `De-opped: ${target}`;
      }

      case 'say': {
        const message = rawArgs;
        this.state.addLog(`[Server] ${message}`);
        return `[Server] ${message}`;
      }

      case 'gamerule': {
        const rule = args[0];
        const value = args[1];
        if (!rule) {
          return 'Syntax error: Unexpected "": at "gamerule >><<"';
        }
        if (!value) {
          const current = this.state.getGamerule(rule);
          if (current !== undefined) {
            return `Gamerule ${rule.toLowerCase()} is currently set to: ${current}`;
          }
          return `Gamerule ${rule.toLowerCase()} is not set`;
        }
        this.state.setGamerule(rule, value);
        return `Gamerule ${rule} has been updated to ${value}`;
      }

      case 'stop': {
        this.state.addLog('Stopping the server...');
        return 'Stopping the server...';
      }

      case 'help':
      case '?': {
        return [
          'Commands available:',
          '/allowlist <add|list|off|on|reload|remove>',
          '/ban <name: target> [reason: message]',
          '/ban-list',
          '/deop <player: target>',
          '/gamerule <rule: GameRule> [value: Boolean/Integer]',
          '/help [page: int|command: string]',
          '/kick <name: target> [reason: message]',
          '/list [uuids: ListStyle]',
          '/op <player: target>',
          '/say <message: message>',
          '/stop',
          '/unban <name: target>',
          '/whitelist <add|list|off|on|reload|remove>',
        ].join('\n');
      }

      default: {
        return `Unknown command: ${cmd}. Please check that the command exists and that you have permission to use it.`;
      }
    }
  }

  /**
   * Helper to tokenize command string respecting double quotes.
   */
  private tokenizeCommand(input: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < input.length; i++) {
      const char = input[i];

      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ' ' && !inQuotes) {
        if (current.length > 0) {
          tokens.push(current);
          current = '';
        }
      } else {
        current += char;
      }
    }

    if (current.length > 0) {
      tokens.push(current);
    }

    return tokens;
  }
}

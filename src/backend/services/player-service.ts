import { IRconClient } from '../rcon/types.js';
import { RconClient } from '../rcon/rcon-client.js';
import { ServerConfig, defaultConfig } from '../config.js';
import { PropertiesService } from './properties-service.js';
import { DeviceTelemetryStore } from './device-proxy.js';
import * as dgram from 'node:dgram';

export interface PlayerInfo {
  name: string;
  xuid?: string;
  ping?: number;
  device?: string;
  deviceModel?: string;
  inputMode?: string;
}

export interface BanEntry {
  name: string;
  reason?: string;
}

export interface ServerStatus {
  online: boolean;
  motd?: string;
  playerCount: number;
  maxPlayers: number;
  version?: string;
}

export interface BedrockProbeResult {
  online: boolean;
  motd?: string;
  playerCount: number;
  playersOnline?: number;
  maxPlayers: number;
  version?: string;
  protocolVersion?: number;
  latencyMs?: number;
}

export interface PlayersResponse {
  online: PlayerInfo[];
  onlineCount?: number;
  maxPlayers?: number;
  banned: string[];
  whitelist: string[];
  whitelistEnabled?: boolean;
}

export interface CommandResult {
  success: boolean;
  message: string;
}

export interface IPlayerService {
  getStatus(): Promise<ServerStatus>;
  getServerStatus?(): Promise<ServerStatus>;
  getPlayers(): Promise<PlayersResponse>;
  kickPlayer(player: string, reason?: string): Promise<CommandResult>;
  banPlayer(player: string, reason?: string): Promise<CommandResult>;
  unbanPlayer(player: string): Promise<CommandResult>;
  manageWhitelist(
    action: 'add' | 'remove' | 'on' | 'off' | 'reload',
    player?: string
  ): Promise<CommandResult>;
  setServerPropertiesPath?(newPath: string): void;
  getServerPropertiesPath?(): string;
  setDeviceTelemetry?(telemetry: DeviceTelemetryStore): void;
  probeBedrockServer?(
    fallbackMaxPlayersOrHost?: number | string,
    maybeHostOrPort?: string | number,
    maybePort?: number
  ): Promise<BedrockProbeResult | null>;
}

export interface PlayerServiceOptions {
  rconClient: IRconClient;
  config?: ServerConfig;
  propertiesService?: PropertiesService;
  serverPropertiesPath?: string;
  allowlistPath?: string;
  playerLogPath?: string;
  deviceTelemetry?: DeviceTelemetryStore;
  rconHost?: string;
  rconPort?: number;
}

/**
 * Escapes a Minecraft Bedrock player name/gamertag for RCON commands.
 * Handles gamer tags containing spaces or special characters by wrapping in quotes.
 */
export function escapePlayerName(name: string): string {
  const sanitized = name.replace(/[\r\n\0]/g, '').trim();
  if (sanitized.includes(' ') || sanitized.includes('"')) {
    // If it's already surrounded by quotes, extract inner content
    const unquoted = sanitized.startsWith('"') && sanitized.endsWith('"')
      ? sanitized.slice(1, -1)
      : sanitized;
    return `"${unquoted.replace(/"/g, '\\"')}"`;
  }
  return sanitized;
}

/**
 * Parses BDS `list` or `list ids` RCON command output.
 * Format examples:
 * - "There are 0/10 players online:"
 * - "There are 2/10 players online:\nSteve, Alex"
 * - "There are 2/10 players online:\nSteve (xuid: 253541234567890), Alex (xuid: 253549876543210)"
 */
export function parseListOutput(output: string): { playerCount: number; maxPlayers: number; players: PlayerInfo[] } {
  const trimmed = (output || '').trim();
  if (!trimmed) {
    return { playerCount: 0, maxPlayers: 0, players: [] };
  }

  const headerMatch = trimmed.match(/There are (\d+)(?:\/|\s+out of\s+)(\d+) players online:?/i);
  if (!headerMatch) {
    return { playerCount: 0, maxPlayers: 0, players: [] };
  }

  const playerCount = parseInt(headerMatch[1], 10);
  const maxPlayers = parseInt(headerMatch[2], 10);
  const players: PlayerInfo[] = [];

  const newlineIndex = trimmed.indexOf('\n');
  if (newlineIndex !== -1 && playerCount > 0) {
    const listPart = trimmed.substring(newlineIndex + 1).trim();
    if (listPart) {
      const items = listPart.split(',').map((s) => s.trim()).filter(Boolean);
      for (const item of items) {
        const xuidMatch = item.match(/^(.+?)\s*\((?:xuid|uuid):\s*([^)]+)\)$/i);
        if (xuidMatch) {
          players.push({
            name: xuidMatch[1].trim(),
            xuid: xuidMatch[2].trim(),
          });
        } else {
          players.push({ name: item });
        }
      }
    }
  }

  return { playerCount, maxPlayers, players };
}

/**
 * Parses BDS `ban-list` / `banlist` command output.
 * Format:
 * - "There are no banned players"
 * - "There are 2 banned player(s):\nBadActor1: Spamming\nBadActor2: X-Ray"
 */
export function parseBanListOutput(output: string): BanEntry[] {
  const trimmed = (output || '').trim();
  if (!trimmed || /There are no banned players/i.test(trimmed)) {
    return [];
  }

  const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
  const banned: BanEntry[] = [];

  for (const line of lines) {
    if (/There are \d+ banned player/i.test(line)) {
      continue; // Skip header line
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx !== -1) {
      banned.push({
        name: line.substring(0, colonIdx).trim(),
        reason: line.substring(colonIdx + 1).trim(),
      });
    } else {
      banned.push({ name: line });
    }
  }

  return banned;
}

/**
 * Parses BDS `whitelist list` / `allowlist list` command output.
 * Format:
 * - "There are no allowlisted players"
 * - "There are 2 (out of 2 seen) allowlisted players: Steve, Alex"
 * - "There are 2 allowlisted players: Steve, Alex"
 */
export function parseWhitelistListOutput(output: string): string[] {
  const trimmed = (output || '').trim();
  if (
    !trimmed ||
    /There are no (?:allowlisted|whitelisted) players/i.test(trimmed)
  ) {
    return [];
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx === -1) {
    return [];
  }

  const namesPart = trimmed.substring(colonIdx + 1).trim();
  if (!namesPart) return [];

  return namesPart.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Service orchestrating Minecraft Bedrock player queries, status queries,
 * kicking, banning, and whitelist/allowlist management via RCON.
 */
export class PlayerService implements IPlayerService {
  private rcon: IRconClient;
  private propertiesService?: PropertiesService;
  private serverPropertiesPath: string;
  private allowlistPath: string;
  private playerLogPath: string;
  private rconHost: string;
  private rconPort: number;
  private deviceTelemetry?: DeviceTelemetryStore;

  constructor(
    rconOrOptions: IRconClient | PlayerServiceOptions,
    config?: ServerConfig,
    propertiesService?: PropertiesService
  ) {
    if ('sendCommand' in rconOrOptions && typeof rconOrOptions.sendCommand === 'function') {
      this.rcon = rconOrOptions;
      this.propertiesService = propertiesService ?? new PropertiesService();
      this.serverPropertiesPath = config?.serverPropertiesPath || defaultConfig.serverPropertiesPath;
      this.allowlistPath = config?.allowlistPath || defaultConfig.allowlistPath;
      this.playerLogPath = config?.playerLogPath || defaultConfig.playerLogPath || '';
      this.rconHost = config?.rconHost || defaultConfig.rconHost;
      this.rconPort = config?.rconPort || defaultConfig.rconPort;
      this.deviceTelemetry = undefined;
    } else {
      const opts = rconOrOptions as PlayerServiceOptions;
      this.rcon = opts.rconClient;
      this.propertiesService = opts.propertiesService ?? new PropertiesService();
      this.serverPropertiesPath =
        opts.serverPropertiesPath || opts.config?.serverPropertiesPath || defaultConfig.serverPropertiesPath;
      this.allowlistPath =
        opts.allowlistPath || opts.config?.allowlistPath || defaultConfig.allowlistPath;
      this.playerLogPath = opts.playerLogPath || opts.config?.playerLogPath || defaultConfig.playerLogPath || '';
      this.rconHost = opts.config?.rconHost || defaultConfig.rconHost;
      this.rconPort = opts.config?.rconPort || defaultConfig.rconPort;
      this.deviceTelemetry = opts.deviceTelemetry;
    }
  }

  /**
   * Dynamically sets the active server.properties file path.
   */
  public setServerPropertiesPath(newPath: string): void {
    this.serverPropertiesPath = newPath;
  }

  /**
   * Gets the active server.properties file path.
   */
  public getServerPropertiesPath(): string {
    return this.serverPropertiesPath;
  }

  public setDeviceTelemetry(telemetry: DeviceTelemetryStore): void {
    this.deviceTelemetry = telemetry;
  }

  /**
   * Reads the allowlist directly from allowlist.json on disk.
   * Returns an array of player names, or an empty array if the file is missing/unreadable.
   */
  private async readAllowlistFromFile(): Promise<string[]> {
    try {
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(this.allowlistPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      // allowlist.json entries are objects like { "name": "Steve", "xuid": "..." }
      return parsed
        .map((e: unknown) => (typeof e === 'object' && e !== null ? (e as Record<string, string>).name : String(e)))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Reads whether white-list/allow-list is enabled from server.properties.
   * Returns false if the file is missing or the property is not set to 'true'.
   */
  private async readWhitelistEnabledFromProperties(): Promise<boolean> {
    if (!this.propertiesService) return false;
    try {
      const doc = await this.propertiesService.loadFromFile(this.serverPropertiesPath);
      const val = doc.get('white-list') ?? doc.get('allow-list');
      return val?.toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Reads the current player set from native Bedrock console output.
   * BDS emits "Player connected" and "Player disconnected" events but has no RCON.
   */
  private async readPlayersFromLog(): Promise<PlayerInfo[]> {
    if (!this.playerLogPath) return [];

    try {
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(this.playerLogPath, 'utf-8');
      const players = new Map<string, PlayerInfo>();

      for (const line of raw.split(/\r?\n/)) {
        const connected = line.match(/Player connected:\s*(.+?)(?:,\s*xuid:\s*([0-9]+))?(?:,\s*(?:device|platform):\s*([^,]+))?\s*$/i);
        if (connected) {
          const name = connected[1].trim();
          if (name) {
            players.set(name.toLowerCase(), {
              name,
              ...(connected[2] ? { xuid: connected[2] } : {}),
              ...(connected[3] ? { device: connected[3].trim() } : {}),
            });
          }
          continue;
        }

        const disconnected = line.match(/Player disconnected:\s*(.+?)\s*$/i);
        if (disconnected) players.delete(disconnected[1].trim().toLowerCase());
      }

      return Array.from(players.values());
    } catch {
      return [];
    }
  }

  /**
   * Probes Bedrock server via RakNet Unconnected Ping (UDP 0x01).
   * Includes retry mechanism and resilient timeout handling.
   */
  public async probeBedrockServer(
    fallbackMaxPlayersOrHost: number | string = 10,
    maybeHostOrPort?: string | number,
    maybePort?: number
  ): Promise<BedrockProbeResult | null> {
    let fallbackMaxPlayers = 10;
    let targetHost = this.rconHost || '127.0.0.1';
    let targetPort = this.rconPort || 19132;

    if (typeof fallbackMaxPlayersOrHost === 'number') {
      fallbackMaxPlayers = fallbackMaxPlayersOrHost;
      if (typeof maybeHostOrPort === 'string') {
        targetHost = maybeHostOrPort;
      }
      if (typeof maybePort === 'number') {
        targetPort = maybePort;
      }
    } else if (typeof fallbackMaxPlayersOrHost === 'string') {
      targetHost = fallbackMaxPlayersOrHost;
      if (typeof maybeHostOrPort === 'number') {
        targetPort = maybeHostOrPort;
      }
    }

    const magic = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
    const attempts = 3;
    const timeoutPerAttemptMs = 800;

    return new Promise<BedrockProbeResult | null>((resolve) => {
      let socket: dgram.Socket | null = null;
      let currentAttempt = 0;
      let attemptTimer: NodeJS.Timeout | null = null;
      let isFinished = false;
      const startTime = Date.now();

      const cleanup = () => {
        if (attemptTimer) {
          clearTimeout(attemptTimer);
          attemptTimer = null;
        }
        if (socket) {
          try {
            socket.removeAllListeners();
            socket.close();
          } catch {
            // Ignore close errors
          }
          socket = null;
        }
      };

      const finish = (result: BedrockProbeResult | null) => {
        if (isFinished) return;
        isFinished = true;
        cleanup();
        resolve(result);
      };

      try {
        socket = dgram.createSocket('udp4');
      } catch {
        return finish(null);
      }

      socket.on('error', () => {
        // Socket errors handled via retry loop or final timeout
      });

      socket.on('message', (response: Buffer) => {
        if (isFinished) return;
        if (response.length < 35 || response[0] !== 0x1c) return;
        const textLength = response.readUInt16BE(33);
        if (response.length < 35 + textLength) return;

        const rawText = response.subarray(35, 35 + textLength).toString('utf8');
        const serverInfo = rawText.split(';');
        const motd = serverInfo[1] ? serverInfo[1].trim() : undefined;
        const protocolVersion = serverInfo[2] ? Number(serverInfo[2]) : undefined;
        const version = serverInfo[3] ? serverInfo[3].trim() : undefined;
        const playerCount = Number(serverInfo[4]);
        const maxPlayersFromResponse = Number(serverInfo[5]);
        const validPlayerCount = Number.isFinite(playerCount) && playerCount >= 0 ? playerCount : 0;
        const validMaxPlayers = Number.isFinite(maxPlayersFromResponse) && maxPlayersFromResponse > 0
          ? maxPlayersFromResponse
          : fallbackMaxPlayers;
        const latencyMs = Math.max(0, Date.now() - startTime);

        finish({
          online: true,
          motd,
          playerCount: validPlayerCount,
          playersOnline: validPlayerCount,
          maxPlayers: validMaxPlayers,
          version: version || undefined,
          protocolVersion: Number.isFinite(protocolVersion) ? protocolVersion : undefined,
          latencyMs,
        });
      });

      const sendPing = () => {
        if (isFinished || !socket) return;
        currentAttempt++;

        const packet = Buffer.alloc(1 + 8 + magic.length + 8);
        packet[0] = 0x01;
        packet.writeBigInt64BE(BigInt(Date.now()), 1);
        magic.copy(packet, 9);
        packet.writeBigInt64BE(BigInt(Date.now() + currentAttempt), 25);

        try {
          socket.send(packet, targetPort, targetHost, (err) => {
            if (err && currentAttempt >= attempts) {
              finish(null);
            }
          });
        } catch {
          if (currentAttempt >= attempts) {
            finish(null);
            return;
          }
        }

        attemptTimer = setTimeout(() => {
          if (isFinished) return;
          if (currentAttempt < attempts) {
            sendPing();
          } else {
            finish(null);
          }
        }, timeoutPerAttemptMs);
      };

      sendPing();
    });
  }

  /**
   * Retrieves server online status, player counts, MOTD, and version.
   */
  public async getStatus(): Promise<ServerStatus> {
    let motd = 'Minecraft Bedrock Server';
    let maxPlayers = 10;
    const version = 'Bedrock Edition';

    if (this.propertiesService) {
      try {
        const doc = await this.propertiesService.loadFromFile(this.serverPropertiesPath);
        const serverName = doc.get('server-name');
        const docMotd = doc.get('motd');
        if (serverName) motd = serverName;
        else if (docMotd) motd = docMotd;

        const max = Number(doc.get('max-players'));
        if (!isNaN(max) && max > 0) {
          maxPlayers = max;
        }
      } catch {
        // Fallback to default properties on read failure
      }
    }

    if (!this.rcon.isConnected()) {
      const bedrockStatus = this.rcon instanceof RconClient
        ? await this.probeBedrockServer(maxPlayers)
        : null;
      if (bedrockStatus) {
        return {
          online: true,
          motd: bedrockStatus.motd || motd,
          playerCount: bedrockStatus.playerCount,
          maxPlayers: bedrockStatus.maxPlayers,
          version: bedrockStatus.version || version,
        };
      }
      return {
        online: false,
        motd,
        playerCount: 0,
        maxPlayers,
        version,
      };
    }

    try {
      let output = '';
      try {
        output = await this.rcon.sendCommand('list ids');
      } catch {
        output = await this.rcon.sendCommand('list');
      }

      const parsed = parseListOutput(output);
      return {
        online: true,
        motd,
        playerCount: parsed.playerCount,
        maxPlayers: parsed.maxPlayers > 0 ? parsed.maxPlayers : maxPlayers,
        version,
      };
    } catch {
      return {
        online: false,
        motd,
        playerCount: 0,
        maxPlayers,
        version,
      };
    }
  }

  /**
   * Alias for getStatus to support alternative naming.
   */
  public async getServerStatus(): Promise<ServerStatus> {
    return this.getStatus();
  }

  /**
   * Retrieves list of online players, banned players, and allowlist.
   */
  public async getPlayers(): Promise<PlayersResponse> {
    if (!this.rcon.isConnected()) {
      try {
        await this.rcon.connect();
      } catch {
      }

      if (!this.rcon.isConnected()) {
        const whitelist = await this.readAllowlistFromFile();
        const whitelistEnabled = await this.readWhitelistEnabledFromProperties();
        const status = this.rcon instanceof RconClient
          ? await this.probeBedrockServer(0)
          : null;
        const loggedPlayers = await this.readPlayersFromLog();
        return {
          online: loggedPlayers,
          onlineCount: status?.playerCount ?? loggedPlayers.length,
          maxPlayers: status?.maxPlayers ?? 10,
          banned: [],
          whitelist,
          whitelistEnabled,
        };
      }
    }

    try {
      // 1. Online players
      let listOutput = '';
      try {
        listOutput = await this.rcon.sendCommand('list ids');
      } catch {
        listOutput = await this.rcon.sendCommand('list');
      }
      const { players: listedPlayers, maxPlayers } = parseListOutput(listOutput);
      const loggedPlayers = await this.readPlayersFromLog();
      const logByName = new Map(loggedPlayers.map((player) => [player.name.toLowerCase(), player]));
      const players = listedPlayers.map((player) => {
        const loggedPlayer = logByName.get(player.name.toLowerCase());
        const telemetry = this.deviceTelemetry?.getByName(player.name);
        return {
          ...player,
          ...(loggedPlayer?.device ? { device: loggedPlayer.device } : {}),
          ...(telemetry?.device ? { device: telemetry.device } : {}),
          ...(telemetry?.model ? { deviceModel: telemetry.model } : {}),
          ...(telemetry?.inputMode ? { inputMode: telemetry.inputMode } : {}),
        };
      });

      // 2. Banned players
      let bannedNames: string[] = [];
      try {
        const banOutput = await this.rcon.sendCommand('ban-list');
        const banEntries = parseBanListOutput(banOutput);
        bannedNames = banEntries.map((b) => b.name);
      } catch {
        try {
          const banOutput = await this.rcon.sendCommand('banlist');
          const banEntries = parseBanListOutput(banOutput);
          bannedNames = banEntries.map((b) => b.name);
        } catch {
          // Ignore command failure
        }
      }

      // 3. Whitelist players
      let whitelistNames: string[] = [];
      try {
        const wlOutput = await this.rcon.sendCommand('whitelist list');
        whitelistNames = parseWhitelistListOutput(wlOutput);
      } catch {
        try {
          const wlOutput = await this.rcon.sendCommand('allowlist list');
          whitelistNames = parseWhitelistListOutput(wlOutput);
        } catch {
          // Ignore command failure
        }
      }

      // 4. Whitelist enabled flag from server.properties
      let whitelistEnabled = false;
      if (this.propertiesService) {
        try {
          const doc = await this.propertiesService.loadFromFile(this.serverPropertiesPath);
          const wlVal = doc.get('white-list') ?? doc.get('allow-list');
          whitelistEnabled = wlVal?.toLowerCase() === 'true';
        } catch {
          // Ignore read error
        }
      }

      return {
        online: players,
        onlineCount: players.length,
        maxPlayers: maxPlayers > 0 ? maxPlayers : undefined,
        banned: bannedNames,
        whitelist: whitelistNames,
        whitelistEnabled,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown error';
      throw new Error(`Failed to query players: ${errorMsg}`);
    }
  }

  /**
   * Kicks a player from the server.
   */
  public async kickPlayer(player: string, reason?: string): Promise<CommandResult> {
    this.assertConnected();
    const sanitizedPlayer = player.trim();
    if (!sanitizedPlayer) {
      return { success: false, message: 'Player name is required' };
    }

    const escaped = escapePlayerName(sanitizedPlayer);
    const cmd = reason && reason.trim()
      ? `kick ${escaped} ${reason.trim()}`
      : `kick ${escaped}`;

    const output = (await this.rcon.sendCommand(cmd)).trim();
    const lower = output.toLowerCase();

    // Success detection: "Kicked <player> from the game"
    const success =
      lower.startsWith('kicked ') ||
      (lower.includes('kicked') && !lower.includes('could not find') && !lower.includes('error') && !lower.includes('syntax'));

    return {
      success,
      message: output,
    };
  }

  /**
   * Bans a player from the server.
   */
  public async banPlayer(player: string, reason?: string): Promise<CommandResult> {
    this.assertConnected();
    const sanitizedPlayer = player.trim();
    if (!sanitizedPlayer) {
      return { success: false, message: 'Player name is required' };
    }

    const escaped = escapePlayerName(sanitizedPlayer);
    const cmd = reason && reason.trim()
      ? `ban ${escaped} ${reason.trim()}`
      : `ban ${escaped}`;

    const output = (await this.rcon.sendCommand(cmd)).trim();
    const lower = output.toLowerCase();

    // Success detection: "Banned player: <player>"
    const success =
      lower.startsWith('banned player:') ||
      (lower.includes('banned') && !lower.includes('already banned') && !lower.includes('error'));

    return {
      success,
      message: output,
    };
  }

  /**
   * Unbans a player from the server.
   */
  public async unbanPlayer(player: string): Promise<CommandResult> {
    this.assertConnected();
    const sanitizedPlayer = player.trim();
    if (!sanitizedPlayer) {
      return { success: false, message: 'Player name is required' };
    }

    const escaped = escapePlayerName(sanitizedPlayer);
    let output = '';
    try {
      output = (await this.rcon.sendCommand(`unban ${escaped}`)).trim();
    } catch {
      output = (await this.rcon.sendCommand(`pardon ${escaped}`)).trim();
    }

    const lower = output.toLowerCase();
    const success =
      lower.startsWith('unbanned player:') ||
      lower.startsWith('unbanned ') ||
      (lower.includes('unbanned') && !lower.includes('not banned') && !lower.includes('error'));

    return {
      success,
      message: output,
    };
  }

  /**
   * Manages server allowlist/whitelist actions.
   */
  public async manageWhitelist(
    action: 'add' | 'remove' | 'on' | 'off' | 'reload',
    player?: string
  ): Promise<CommandResult> {
    this.assertConnected();

    let cmd: string;
    switch (action) {
      case 'on':
      case 'off':
      case 'reload':
        cmd = `whitelist ${action}`;
        break;
      case 'add':
      case 'remove': {
        if (!player || !player.trim()) {
          return {
            success: false,
            message: `Field 'player' is required for action '${action}'`,
          };
        }
        cmd = `whitelist ${action} ${escapePlayerName(player.trim())}`;
        break;
      }
      default:
        return {
          success: false,
          message: `Invalid whitelist action: ${action}`,
        };
    }

    const output = (await this.rcon.sendCommand(cmd)).trim();
    const lower = output.toLowerCase();

    const success =
      lower.includes('added to allowlist') ||
      lower.includes('added to whitelist') ||
      lower.includes('removed from allowlist') ||
      lower.includes('removed from whitelist') ||
      lower.includes('now turned on') ||
      lower.includes('now turned off') ||
      lower.includes('reloaded from file') ||
      lower.includes('reloaded allowlist');

    // Persist whitelist enable/disable state to server.properties
    if (success && (action === 'on' || action === 'off') && this.propertiesService) {
      try {
        const doc = await this.propertiesService.loadFromFile(this.serverPropertiesPath);
        doc.set('white-list', action === 'on' ? 'true' : 'false');
        doc.set('allow-list', action === 'on' ? 'true' : 'false');
        await this.propertiesService.saveToFile(this.serverPropertiesPath, doc);
      } catch {
        // Best-effort persistence; don't fail the command
      }
    }

    return {
      success,
      message: output,
    };
  }

  private assertConnected(): void {
    if (!this.rcon.isConnected()) {
      throw new Error('RCON server is not connected');
    }
  }
}

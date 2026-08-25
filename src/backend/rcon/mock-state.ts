/**
 * In-memory representation of a simulated Minecraft Bedrock player.
 */
export interface MockPlayer {
  name: string;
  xuid: string;
  ping: number;
  ip: string;
  connectedAt: Date;
}

/**
 * In-memory representation of a banned player entry.
 */
export interface MockBanEntry {
  name: string;
  reason: string;
  timestamp: string;
}

/**
 * Initial configuration options for the mock game state.
 */
export interface MockGameStateOptions {
  initialPlayers?: string[];
  initialBanned?: string[];
  initialWhitelist?: string[];
  whitelistEnabled?: boolean;
  maxPlayers?: number;
  motd?: string;
  version?: string;
}

/**
 * Stateful in-memory Bedrock server game state.
 */
export class MockGameState {
  public maxPlayers: number;
  public motd: string;
  public version: string;
  public whitelistEnabled: boolean;

  private players: Map<string, MockPlayer> = new Map();
  private banned: Map<string, MockBanEntry> = new Map();
  private whitelist: Map<string, string> = new Map();
  private ops: Set<string> = new Set();
  private gamerules: Map<string, string> = new Map();
  private logs: string[] = [];

  constructor(options: MockGameStateOptions = {}) {
    this.maxPlayers = options.maxPlayers ?? 10;
    this.motd = options.motd ?? 'Dedicated Server';
    this.version = options.version ?? '1.20.80.01';
    this.whitelistEnabled = options.whitelistEnabled ?? false;

    // Initialize default gamerules
    this.gamerules.set('showcoordinates', 'true');
    this.gamerules.set('pvp', 'true');
    this.gamerules.set('dodaylightcycle', 'true');
    this.gamerules.set('keepinventory', 'false');
    this.gamerules.set('mobgriefing', 'true');

    // Populate initial players
    if (options.initialPlayers) {
      for (const p of options.initialPlayers) {
        this.addPlayer(p);
      }
    }

    // Populate initial banned players
    if (options.initialBanned) {
      for (const b of options.initialBanned) {
        this.banPlayer(b, 'Rule violation');
      }
    }

    // Populate initial whitelist
    if (options.initialWhitelist) {
      for (const w of options.initialWhitelist) {
        this.addWhitelist(w);
      }
    }
  }

  /**
   * Generates a deterministic pseudo-random XUID for Bedrock players.
   */
  private generateXuid(name: string): string {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = (hash << 5) - hash + name.charCodeAt(i);
      hash |= 0;
    }
    const positiveHash = Math.abs(hash).toString().padStart(10, '0');
    return `25354${positiveHash}`;
  }

  // --- Player Management ---

  public addPlayer(name: string, ping: number = 25, ip: string = '127.0.0.1'): MockPlayer {
    const trimmed = name.trim();
    const player: MockPlayer = {
      name: trimmed,
      xuid: this.generateXuid(trimmed),
      ping,
      ip,
      connectedAt: new Date(),
    };
    this.players.set(trimmed.toLowerCase(), player);
    this.addLog(`Player connected: ${trimmed}, xuid: ${player.xuid}`);
    return player;
  }

  public removePlayer(name: string): boolean {
    const key = name.trim().toLowerCase();
    const existing = this.players.get(key);
    if (existing) {
      this.players.delete(key);
      this.addLog(`Player disconnected: ${existing.name}`);
      return true;
    }
    return false;
  }

  public getPlayer(name: string): MockPlayer | undefined {
    return this.players.get(name.trim().toLowerCase());
  }

  public getOnlinePlayers(): string[] {
    return Array.from(this.players.values()).map((p) => p.name);
  }

  public getOnlinePlayerObjects(): MockPlayer[] {
    return Array.from(this.players.values());
  }

  public getOnlineCount(): number {
    return this.players.size;
  }

  // --- Ban Management ---

  public banPlayer(name: string, reason: string = 'Banned by operator'): void {
    const trimmed = name.trim();
    this.banned.set(trimmed.toLowerCase(), {
      name: trimmed,
      reason,
      timestamp: new Date().toISOString(),
    });
    // Kick player if currently online
    this.removePlayer(trimmed);
    this.addLog(`Banned player: ${trimmed} (${reason})`);
  }

  public unbanPlayer(name: string): boolean {
    const key = name.trim().toLowerCase();
    const existing = this.banned.get(key);
    if (existing) {
      this.banned.delete(key);
      this.addLog(`Unbanned player: ${existing.name}`);
      return true;
    }
    return false;
  }

  public isBanned(name: string): boolean {
    return this.banned.has(name.trim().toLowerCase());
  }

  public getBannedEntries(): MockBanEntry[] {
    return Array.from(this.banned.values());
  }

  public getBannedPlayers(): string[] {
    return Array.from(this.banned.values()).map((b) => b.name);
  }

  // --- Whitelist Management ---

  public addWhitelist(name: string): boolean {
    const trimmed = name.trim();
    const key = trimmed.toLowerCase();
    if (this.whitelist.has(key)) {
      return false;
    }
    this.whitelist.set(key, trimmed);
    this.addLog(`Added ${trimmed} to allowlist`);
    return true;
  }

  public removeWhitelist(name: string): boolean {
    const key = name.trim().toLowerCase();
    const existing = this.whitelist.get(key);
    if (existing) {
      this.whitelist.delete(key);
      this.addLog(`Removed ${existing} from allowlist`);
      return true;
    }
    return false;
  }

  public isWhitelisted(name: string): boolean {
    return this.whitelist.has(name.trim().toLowerCase());
  }

  public getWhitelist(): string[] {
    return Array.from(this.whitelist.values());
  }

  // --- Op Management ---

  public opPlayer(name: string): void {
    const trimmed = name.trim();
    this.ops.add(trimmed.toLowerCase());
    this.addLog(`Opped player: ${trimmed}`);
  }

  public deopPlayer(name: string): void {
    const trimmed = name.trim();
    this.ops.delete(trimmed.toLowerCase());
    this.addLog(`De-opped player: ${trimmed}`);
  }

  public isOp(name: string): boolean {
    return this.ops.has(name.trim().toLowerCase());
  }

  // --- Gamerules ---

  public getGamerule(rule: string): string | undefined {
    return this.gamerules.get(rule.toLowerCase());
  }

  public setGamerule(rule: string, value: string): void {
    this.gamerules.set(rule.toLowerCase(), value);
  }

  // --- Logging ---

  public addLog(message: string): void {
    const timestamp = new Date().toISOString().slice(11, 19);
    const formatted = `[${timestamp} INFO] ${message}`;
    this.logs.push(formatted);
    if (this.logs.length > 500) {
      this.logs.shift();
    }
  }

  public getLogs(): string[] {
    return [...this.logs];
  }

  /**
   * Resets game state to defaults.
   */
  public reset(): void {
    this.players.clear();
    this.banned.clear();
    this.whitelist.clear();
    this.ops.clear();
    this.logs = [];
    this.whitelistEnabled = false;
  }
}

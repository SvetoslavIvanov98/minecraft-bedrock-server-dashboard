import { EventEmitter } from 'node:events';
import * as dgram from 'node:dgram';
import { IRconClient } from '../rcon/types.js';
import { RconClient } from '../rcon/rcon-client.js';
import type { IPlayerService, PlayerService, BedrockProbeResult } from './player-service.js';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG' | 'COMMAND' | 'SYSTEM';

export interface ConsoleLogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  message: string;
  raw: string;
}

export interface ConsoleCommandResult {
  success: boolean;
  command: string;
  output: string;
  timestamp: number;
  error?: string;
}

export interface ConsoleServiceOptions {
  maxHistorySize?: number;
  captureRconLogs?: boolean;
  playerService?: IPlayerService | PlayerService;
  statusProvider?: () => boolean | Promise<boolean>;
  probeIntervalMs?: number;
  bedrockHost?: string;
  bedrockPort?: number;
}

/**
 * Fixed-capacity circular RingBuffer providing O(1) push and retrieval operations.
 */
export class RingBuffer<T> {
  private buffer: Array<T | undefined>;
  private capacity: number;
  private head: number = 0;
  private count: number = 0;

  constructor(capacity: number = 1000) {
    if (capacity <= 0) {
      throw new Error('RingBuffer capacity must be greater than 0');
    }
    this.capacity = capacity;
    this.buffer = new Array(capacity);
  }

  public push(item: T): void {
    this.buffer[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  public getAll(): T[] {
    return this.getRecent(this.count);
  }

  public getRecent(limit?: number): T[] {
    const k = limit !== undefined && Number.isFinite(limit)
      ? Math.min(Math.max(0, Math.floor(limit)), this.count)
      : this.count;
    if (k <= 0) return [];

    const result: T[] = new Array(k);
    const offset = this.count - k;
    const start = this.count < this.capacity
      ? offset
      : (this.head + offset) % this.capacity;

    for (let i = 0; i < k; i++) {
      result[i] = this.buffer[(start + i) % this.capacity]!;
    }
    return result;
  }

  public clear(): void {
    this.buffer = new Array(this.capacity);
    this.head = 0;
    this.count = 0;
  }

  public size(): number {
    return this.count;
  }

  public getCapacity(): number {
    return this.capacity;
  }
}

/**
 * Strips Minecraft formatting codes (§) and ANSI escape sequences.
 */
export function stripColorCodes(input: string): string {
  if (!input) return '';
  return input
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Parses a raw BDS log line into level, cleaned message, and timestamp.
 */
export function parseLogLine(raw: string): { level: LogLevel; message: string; timestamp: number } {
  const cleanRaw = stripColorCodes(raw || '').trim();
  const timestamp = Date.now();

  if (!cleanRaw) {
    return { level: 'INFO', message: '', timestamp };
  }

  // Match: [YYYY-MM-DD HH:mm:ss(:SSS)? LEVEL] Message or [HH:mm:ss LEVEL] Message or [LEVEL] Message
  const bdsMatch = cleanRaw.match(/^\[(?:(?:\d{4}-\d{2}-\d{2}\s+)?\d{2}:\d{2}:\d{2}(?::\d{3})?\s+)?([A-Z]+)\]\s*(.*)$/i);
  if (bdsMatch) {
    const levelTag = bdsMatch[1].toUpperCase();
    let level: LogLevel = 'INFO';
    if (levelTag.includes('WARN')) level = 'WARN';
    else if (levelTag.includes('ERR') || levelTag.includes('FATAL') || levelTag.includes('FAIL')) level = 'ERROR';
    else if (levelTag.includes('DEBUG') || levelTag.includes('TRACE')) level = 'DEBUG';
    else if (levelTag === 'SYSTEM' || levelTag === 'RCON') level = 'SYSTEM';
    else if (levelTag === 'COMMAND') level = 'COMMAND';

    const msg = bdsMatch[2] !== undefined ? bdsMatch[2].trim() : cleanRaw;
    return { level, message: msg || cleanRaw, timestamp };
  }

  // Check command prompt
  if (cleanRaw.startsWith('>')) {
    return { level: 'COMMAND', message: cleanRaw, timestamp };
  }

  // Keyword heuristic
  const upper = cleanRaw.toUpperCase();
  if (upper.includes('ERROR') || upper.includes('EXCEPTION') || upper.includes('FATAL') || upper.includes('FAIL')) {
    return { level: 'ERROR', message: cleanRaw, timestamp };
  }
  if (upper.includes('WARN') || upper.includes('WARNING')) {
    return { level: 'WARN', message: cleanRaw, timestamp };
  }
  if (upper.includes('DEBUG') || upper.includes('TRACE')) {
    return { level: 'DEBUG', message: cleanRaw, timestamp };
  }

  return { level: 'INFO', message: cleanRaw, timestamp };
}

/**
 * Service managing console log buffering, command execution, and real-time event broadcasting.
 */
export class ConsoleService extends EventEmitter {
  private rconClient: IRconClient;
  private ringBuffer: RingBuffer<ConsoleLogEntry>;
  private logIdCounter: number = 0;
  private playerService?: IPlayerService | PlayerService;
  private statusProvider?: () => boolean | Promise<boolean>;
  private lastKnownOnline: boolean = false;
  private lastEmittedOnline: boolean | null = null;
  private statusPollingTimer: NodeJS.Timeout | null = null;
  private isCheckingStatus: boolean = false;
  private bedrockHost: string = '127.0.0.1';
  private bedrockPort: number = 19132;

  constructor(rconClient: IRconClient, options: ConsoleServiceOptions = {}) {
    super();
    this.rconClient = rconClient;
    this.ringBuffer = new RingBuffer<ConsoleLogEntry>(options.maxHistorySize ?? 1000);
    this.playerService = options.playerService;
    this.statusProvider = options.statusProvider;

    if (options.bedrockHost) {
      this.bedrockHost = options.bedrockHost;
    } else if ((rconClient as any).host) {
      this.bedrockHost = (rconClient as any).host;
    }

    if (options.bedrockPort) {
      this.bedrockPort = options.bedrockPort;
    } else if ((rconClient as any).port) {
      this.bedrockPort = (rconClient as any).port;
    }

    if (options.captureRconLogs !== false) {
      this.attachRconHooks();
    }

    if (this.rconClient.isConnected()) {
      this.lastKnownOnline = true;
    }

    if (this.playerService || this.statusProvider || (rconClient instanceof RconClient && (rconClient as any).host)) {
      this.startStatusPolling(options.probeIntervalMs ?? 5000);
      this.checkAndUpdateServerStatus().catch(() => {});
    }
  }

  private attachRconHooks(): void {
    this.rconClient.on('log', (message: string) => {
      this.addLog(`[RCON] ${message}`, 'SYSTEM');
    });

    this.rconClient.on('connected', () => {
      this.addLog('[RCON] Connection established and authenticated', 'SYSTEM');
      this.lastKnownOnline = true;
      this.lastEmittedOnline = true;
      this.emit('status', { online: true });
    });

    this.rconClient.on('disconnected', (reason?: string) => {
      this.addLog(`[RCON] Disconnected: ${reason || 'Connection lost'}`, 'WARN');

      if (!this.playerService && !this.statusProvider && !(this.rconClient instanceof RconClient && (this.rconClient as any).host)) {
        this.lastKnownOnline = false;
        this.emitStatusIfChanged(false);
      } else {
        this.checkAndUpdateServerStatus().catch(() => {});
      }
    });

    this.rconClient.on('reconnecting', (attempt: number) => {
      this.addLog(`[RCON] Reconnecting attempt #${attempt}...`, 'SYSTEM');
    });
  }

  /**
   * Probes server status via RCON, status provider, PlayerService UDP probe, or direct Bedrock ping.
   * Emits 'status' only if the online state actually changed.
   */
  public async checkAndUpdateServerStatus(): Promise<boolean> {
    if (this.isCheckingStatus) {
      return this.lastKnownOnline;
    }
    this.isCheckingStatus = true;

    try {
      let online = false;

      if (this.rconClient.isConnected()) {
        online = true;
      } else if (this.statusProvider) {
        try {
          const res = await this.statusProvider();
          online = Boolean(res);
        } catch {
          online = false;
        }
      } else if (this.playerService) {
        try {
          if (typeof (this.playerService as any).probeBedrockServer === 'function') {
            const probe = await (this.playerService as any).probeBedrockServer();
            online = probe !== null && probe.online === true;
          } else if (typeof this.playerService.getStatus === 'function') {
            const status = await this.playerService.getStatus();
            online = Boolean(status?.online);
          }
        } catch {
          online = false;
        }
      } else if (this.rconClient instanceof RconClient || (this.rconClient as any).host) {
        try {
          const probe = await this.probeBedrockServer(this.bedrockHost, this.bedrockPort);
          online = probe !== null && probe.online === true;
        } catch {
          online = false;
        }
      } else {
        online = this.rconClient.isConnected();
      }

      this.lastKnownOnline = online;
      this.emitStatusIfChanged(online);
      return online;
    } finally {
      this.isCheckingStatus = false;
    }
  }

  /**
   * Emits status event only when the online state transitions to a different value.
   */
  public emitStatusIfChanged(online: boolean): void {
    if (this.lastEmittedOnline !== online) {
      this.lastEmittedOnline = online;
      this.emit('status', { online });
    }
  }

  /**
   * Sets or updates the PlayerService instance used for Bedrock server reachability probing.
   */
  public setPlayerService(playerService: IPlayerService | PlayerService): void {
    this.playerService = playerService;
    this.startStatusPolling();
    this.checkAndUpdateServerStatus().catch(() => {});
  }

  /**
   * Sets a custom status provider callback function.
   */
  public setStatusProvider(provider: () => boolean | Promise<boolean>): void {
    this.statusProvider = provider;
    this.startStatusPolling();
    this.checkAndUpdateServerStatus().catch(() => {});
  }

  /**
   * Manually sets the online state and broadcasts if changed.
   */
  public setServerOnline(online: boolean): void {
    this.lastKnownOnline = online;
    this.emitStatusIfChanged(online);
  }

  /**
   * Starts periodic polling for server status updates.
   */
  public startStatusPolling(intervalMs: number = 5000): void {
    if (this.statusPollingTimer) {
      clearInterval(this.statusPollingTimer);
    }
    this.statusPollingTimer = setInterval(() => {
      this.checkAndUpdateServerStatus().catch(() => {});
    }, intervalMs);
    if (typeof this.statusPollingTimer.unref === 'function') {
      this.statusPollingTimer.unref();
    }
  }

  /**
   * Stops periodic status polling timer.
   */
  public stopStatusPolling(): void {
    if (this.statusPollingTimer) {
      clearInterval(this.statusPollingTimer);
      this.statusPollingTimer = null;
    }
  }

  /**
   * Direct UDP RakNet unconnected ping probe to a Bedrock server host and port.
   */
  public async probeBedrockServer(host: string = this.bedrockHost, port: number = this.bedrockPort): Promise<BedrockProbeResult | null> {
    const socket = dgram.createSocket('udp4');
    const magic = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
    const attempts = 2;
    const timeoutPerAttemptMs = 800;

    return new Promise<BedrockProbeResult | null>((resolve) => {
      let currentAttempt = 0;
      let attemptTimer: NodeJS.Timeout | null = null;
      let isFinished = false;
      const startTime = Date.now();

      const cleanup = () => {
        if (attemptTimer) {
          clearTimeout(attemptTimer);
          attemptTimer = null;
        }
        try {
          socket.removeAllListeners();
          socket.close();
        } catch {}
      };

      const finish = (result: BedrockProbeResult | null) => {
        if (isFinished) return;
        isFinished = true;
        cleanup();
        resolve(result);
      };

      socket.on('error', () => {});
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
        const maxPlayers = Number(serverInfo[5]);
        const validPlayerCount = Number.isFinite(playerCount) && playerCount >= 0 ? playerCount : 0;
        const validMaxPlayers = Number.isFinite(maxPlayers) && maxPlayers > 0 ? maxPlayers : 10;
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
        if (isFinished) return;
        currentAttempt++;

        const packet = Buffer.alloc(1 + 8 + magic.length + 8);
        packet[0] = 0x01;
        packet.writeBigInt64BE(BigInt(Date.now()), 1);
        magic.copy(packet, 9);
        packet.writeBigInt64BE(BigInt(Date.now() + currentAttempt), 25);

        try {
          socket.send(packet, port, host, (err) => {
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
   * Adds a log entry to the buffer and broadcasts it via 'log' event.
   */
  public addLog(rawMessage: string, explicitLevel?: LogLevel, customTimestamp?: number): ConsoleLogEntry {
    const timestamp = customTimestamp ?? Date.now();
    const parsed = parseLogLine(rawMessage);
    const level = explicitLevel ?? parsed.level;
    const message = stripColorCodes(parsed.message || rawMessage);

    const entry: ConsoleLogEntry = {
      id: `log_${++this.logIdCounter}`,
      timestamp,
      level,
      message,
      raw: rawMessage,
    };

    this.ringBuffer.push(entry);
    this.emit('log', entry);
    return entry;
  }

  /**
   * Normalizes and executes a server command via RCON, buffering input and output.
   */
  public async executeCommand(command: string): Promise<ConsoleCommandResult> {
    const timestamp = Date.now();
    const trimmed = (command || '').trim();

    if (!trimmed) {
      return {
        success: false,
        command: command || '',
        output: 'Command cannot be empty',
        timestamp,
        error: 'Command cannot be empty',
      };
    }

    // Strip leading slash for BDS RCON compatibility
    const normalized = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;

    // Log the user command entry
    this.addLog(`> /${normalized}`, 'COMMAND', timestamp);

    try {
      if (!this.rconClient.isConnected()) {
        const errorMsg = 'RCON server is not connected';
        this.addLog(`[Error] ${errorMsg}`, 'ERROR');
        return {
          success: false,
          command: trimmed,
          output: errorMsg,
          timestamp,
          error: errorMsg,
        };
      }

      const output = await this.rconClient.sendCommand(normalized);

      // Split multiline output and log each line
      if (output) {
        const lines = output.split(/\r?\n/);
        for (const line of lines) {
          if (line.trim()) {
            this.addLog(line);
          }
        }
      }

      return {
        success: true,
        command: trimmed,
        output,
        timestamp,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Command execution failed';
      this.addLog(`[Error] ${errorMsg}`, 'ERROR');
      return {
        success: false,
        command: trimmed,
        output: errorMsg,
        timestamp,
        error: errorMsg,
      };
    }
  }

  /**
   * Returns recent log entries from the ring buffer.
   */
  public getRecentLogs(limit?: number): ConsoleLogEntry[] {
    return this.ringBuffer.getRecent(limit);
  }

  /**
   * Returns all stored log entries.
   */
  public getLogs(): ConsoleLogEntry[] {
    return this.ringBuffer.getAll();
  }

  /**
   * Clears all logs in the buffer and emits 'clear' event.
   */
  public clearLogs(): void {
    this.ringBuffer.clear();
    this.emit('clear');
  }

  /**
   * Checks if Bedrock server is online (via RCON connection or UDP Bedrock reachability).
   */
  public isServerOnline(): boolean {
    if (this.rconClient.isConnected()) {
      return true;
    }
    return this.lastKnownOnline;
  }
}

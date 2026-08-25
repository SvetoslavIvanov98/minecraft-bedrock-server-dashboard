import { createRequire } from 'node:module';
import type { Player as IPlayer, Relay as IRelay, ServerAdvertisement as IServerAdvertisement } from 'bedrock-protocol';

const require = createRequire(import.meta.url);

const bedrockProtocol = require('bedrock-protocol');
const Relay = bedrockProtocol.Relay as typeof IRelay;
const ServerAdvertisement = bedrockProtocol.ServerAdvertisement as typeof IServerAdvertisement;

// Dynamically resolve Player class from bedrock-protocol internal module to avoid index import issues
let PlayerClass: any;
try {
  PlayerClass = (bedrockProtocol as any).Player || require('bedrock-protocol/src/serverPlayer').Player;
} catch {
  PlayerClass = (bedrockProtocol as any).Player;
}
const BasePlayer: new (server: any, conn: any) => IPlayer = PlayerClass;

export interface DeviceTelemetry {
  device?: string;
  model?: string;
  inputMode?: string;
  username?: string;
  xuid?: string;
}

export interface ClientDataPayload {
  DeviceOS?: number;
  DeviceModel?: string;
  CurrentInputMode?: number;
  DefaultInputMode?: number;
  GameVersion?: string;
  ThirdPartyName?: string;
  ClientRandomId?: number | bigint;
  [key: string]: unknown;
}

export interface DeviceTelemetryStore {
  getByName(name: string): DeviceTelemetry | undefined;
  getByXuid?(xuid: string): DeviceTelemetry | undefined;
  getAll?(): Map<string, DeviceTelemetry>;
}

export const DEVICE_NAMES: Record<number, string> = {
  0: 'Unknown',
  1: 'Android',
  2: 'iOS',
  3: 'macOS',
  4: 'Fire OS',
  5: 'Gear VR',
  6: 'HoloLens',
  7: 'Windows 10',
  8: 'Windows',
  9: 'Dedicated',
  10: 'tvOS',
  11: 'PlayStation',
  12: 'Nintendo Switch',
  13: 'Xbox',
  14: 'Windows Phone',
  15: 'Linux',
};

export const INPUT_NAMES: Record<number, string> = {
  1: 'Mouse and keyboard',
  2: 'Touch',
  3: 'Gamepad',
  4: 'Motion controller',
  5: 'Screen',
};

/**
 * Safely parses a base64url/base64 encoded JWT payload without throwing.
 */
export function parseJwtPayload(token: string): Record<string, unknown> | undefined {
  if (typeof token !== 'string' || !token) return undefined;
  try {
    const parts = token.split('.');
    if (parts.length < 2) return undefined;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(base64, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/**
 * Scans a raw binary packet buffer for embedded JWT tokens and extracts telemetry directly.
 * Useful as a non-blocking fallback if ProtoDef schema parsing fails on custom/newer packet structures.
 */
export function extractTelemetryFromBuffer(buf: Buffer): DeviceTelemetry | undefined {
  try {
    const text = buf.toString('latin1');
    const jwtRegex = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
    let match: RegExpExecArray | null;
    let username: string | undefined;
    let xuid: string | undefined;
    let device: string | undefined;
    let model: string | undefined;
    let inputMode: string | undefined;

    while ((match = jwtRegex.exec(text)) !== null) {
      const payload = parseJwtPayload(match[0]);
      if (!payload) continue;

      if (payload.extraData && typeof payload.extraData === 'object') {
        const ed = payload.extraData as Record<string, unknown>;
        if (typeof ed.displayName === 'string') username = ed.displayName;
        if (typeof ed.XUID === 'string') xuid = ed.XUID;
      }
      if (typeof payload.xname === 'string') username = payload.xname;
      if (typeof payload.xid === 'string') xuid = String(payload.xid);

      const clientPayload = payload as ClientDataPayload;
      if (clientPayload.DeviceOS !== undefined) {
        device = DEVICE_NAMES[clientPayload.DeviceOS] || `Device OS ${clientPayload.DeviceOS}`;
      }
      if (typeof clientPayload.DeviceModel === 'string' && clientPayload.DeviceModel.trim()) {
        model = clientPayload.DeviceModel.trim();
      }
      if (clientPayload.CurrentInputMode !== undefined) {
        inputMode = INPUT_NAMES[clientPayload.CurrentInputMode] || `Input mode ${clientPayload.CurrentInputMode}`;
      }
      if (!username && typeof clientPayload.ThirdPartyName === 'string') {
        username = clientPayload.ThirdPartyName;
      }
    }

    if (username || xuid || device || model || inputMode) {
      return {
        ...(username ? { username } : {}),
        ...(xuid ? { xuid } : {}),
        ...(device ? { device } : {}),
        ...(model ? { model } : {}),
        ...(inputMode ? { inputMode } : {}),
      };
    }
  } catch {
    // Safe fallback
  }
  return undefined;
}

/**
 * Resilient Relay Player subclass extending bedrock-protocol Player.
 * Provides transparent fallback to raw binary packet buffers whenever
 * ProtoDef deserialization fails due to protocol schema variations or new packet types.
 */
export class ResilientRelayPlayer extends BasePlayer {
  public startRelaying = false;
  public downQ: Buffer[] = [];
  public upQ: Buffer[] = [];
  public chunkSendCache: unknown[] = [];
  public sentStartGame = false;
  public upstream?: any;
  public enableChunkCaching = false;
  public outLog: (...msg: unknown[]) => void;
  public inLog: (...msg: unknown[]) => void;
  public upInLog: (...msg: unknown[]) => void;
  public upOutLog: (...msg: unknown[]) => void;
  public downInLog: (...msg: unknown[]) => void;
  public downOutLog: (...msg: unknown[]) => void;

  constructor(server: any, conn: any) {
    super(server, conn);

    this.startRelaying = false;
    this.downQ = [];
    this.upQ = [];
    this.chunkSendCache = [];
    this.sentStartGame = false;
    this.enableChunkCaching = Boolean(server.options?.enableChunkCaching);

    const logging = Boolean(server.options?.logging);
    this.upInLog = logging ? (...msg: unknown[]) => console.debug('* Backend -> Proxy', ...msg) : () => {};
    this.upOutLog = logging ? (...msg: unknown[]) => console.debug('* Proxy -> Backend', ...msg) : () => {};
    this.downInLog = logging ? (...msg: unknown[]) => console.debug('* Client -> Proxy', ...msg) : () => {};
    this.downOutLog = logging ? (...msg: unknown[]) => console.debug('* Proxy -> Client', ...msg) : () => {};

    this.outLog = this.downOutLog;
    this.inLog = this.downInLog;

    this.once('join', () => {
      this.flushDownQueue();
      this.startRelaying = true;
    });
  }

  /**
   * Reads a packet received from upstream BDS and forwards to downstream client.
   * If ProtoDef packet parsing fails, forwards the raw buffer directly.
   */
  public readUpstream(packet: Buffer): void {
    if (!this.startRelaying) {
      this.upInLog('Client not ready, queueing packet until join');
      this.downQ.push(packet);
      return;
    }

    let des: any;
    try {
      des = (this as any).server.deserializer.parsePacketBuffer(packet);
    } catch (err) {
      this.upInLog('Upstream packet parse error, forwarding raw buffer to client:', err);
      try {
        (this as any).sendBuffer(packet, true);
      } catch (sendErr) {
        console.warn('Failed to forward raw upstream buffer to client:', sendErr);
      }
      return;
    }

    const name = des?.data?.name;
    const params = des?.data?.params;
    this.upInLog('->', name, params);

    // Skip duplicate login_success play_status already sent during proxy handshake
    if (name === 'play_status' && params?.status === 'login_success') {
      return;
    }

    (this as any).emit('clientbound', des.data, des);

    if (!des.canceled) {
      if (name === 'start_game') {
        setTimeout(() => {
          this.sentStartGame = true;
          if (this.chunkSendCache.length > 0) {
            for (const entry of this.chunkSendCache) {
              (this as any).queue('level_chunk', entry);
            }
            this.chunkSendCache = [];
          }
        }, 500);
      } else if (name === 'level_chunk' && !this.sentStartGame) {
        this.chunkSendCache.push(params);
        return;
      }

      try {
        (this as any).queue(name, params);
      } catch {
        (this as any).sendBuffer(packet, true);
      }
    }

    if (this.chunkSendCache.length > 0 && this.sentStartGame) {
      for (const entry of this.chunkSendCache) {
        (this as any).queue('level_chunk', entry);
      }
      this.chunkSendCache = [];
    }
  }

  /**
   * Flushes queued packets downstream to client with fallback.
   */
  public flushDownQueue(): void {
    this.downOutLog('Flushing downstream queue');
    for (const packet of this.downQ) {
      try {
        const des = (this as any).server.deserializer.parsePacketBuffer(packet);
        (this as any).write(des.data.name, des.data.params);
      } catch {
        (this as any).sendBuffer(packet, true);
      }
    }
    this.downQ = [];
  }

  /**
   * Flushes queued packets upstream to BDS with fallback.
   */
  public flushUpQueue(): void {
    if (!this.upstream) return;
    this.upOutLog('Flushing upstream queue');
    for (const e of this.upQ) {
      try {
        const des = (this as any).server.deserializer.parsePacketBuffer(e);
        if (des.data?.name === 'client_cache_status') {
          this.upstream.write('client_cache_status', { enabled: this.enableChunkCaching });
        } else {
          this.upstream.write(des.data.name, des.data.params);
        }
      } catch {
        this.upstream.sendBuffer(e, true);
      }
    }
    this.upQ = [];
  }

  /**
   * Reads a packet received from downstream client and forwards to upstream BDS.
   * If ProtoDef packet parsing fails, forwards the raw buffer directly.
   */
  public readPacket(packet: Buffer): void {
    if (this.startRelaying) {
      if (!this.upstream) {
        this.downInLog('Got downstream packet before upstream connected, queueing');
        this.upQ.push(packet);
        return;
      }

      this.flushUpQueue();
      this.downInLog('recv', packet);

      let des: any;
      try {
        des = (this as any).server.deserializer.parsePacketBuffer(packet);
      } catch (err) {
        this.downInLog('Downstream packet parse error, forwarding raw buffer to BDS:', err);
        try {
          this.upstream.sendBuffer(packet, true);
        } catch (sendErr) {
          console.warn('Failed to forward raw downstream buffer to BDS:', sendErr);
        }
        return;
      }

      (this as any).emit('serverbound', des.data, des);
      if (des?.canceled) return;

      switch (des?.data?.name) {
        case 'client_cache_status':
          this.upstream.queue('client_cache_status', { enabled: this.enableChunkCaching });
          break;
        case 'set_local_player_as_initialized':
          (this as any).status = 3;
          // Fall through
        default:
          this.downInLog('Relaying', des.data);
          try {
            this.upstream.queue(des.data.name, des.data.params);
          } catch {
            this.upstream.sendBuffer(packet, true);
          }
      }
    } else {
      if (typeof PlayerClass.prototype.readPacket === 'function') {
        try {
          PlayerClass.prototype.readPacket.call(this, packet);
        } catch (err) {
          this.downInLog('Downstream handshake packet parse error, attempting resilient recovery:', err);
          const telemetry = extractTelemetryFromBuffer(packet);
          if (telemetry?.username) {
            (this as any).profile = {
              name: telemetry.username,
              xuid: telemetry.xuid || '0',
            };
          }
          if (this.upstream) {
            this.upstream.sendBuffer(packet, true);
          } else {
            this.upQ.push(packet);
          }
        }
      }
    }
  }

  public override close(reason?: string): void {
    try {
      this.upstream?.close(reason);
    } catch {
      // Best-effort close
    }
    if (typeof PlayerClass.prototype.close === 'function') {
      PlayerClass.prototype.close.call(this, reason);
    }
  }
}

export interface DeviceProxyOptions {
  host: string;
  port: number;
  destinationHost: string;
  destinationPort: number;
  version?: string;
  motd?: string;
  maxPlayers?: number;
  enableChunkCaching?: boolean;
  offline?: boolean;
}

/**
 * Bedrock UDP Relay Proxy that captures client login metadata while forwarding all
 * gameplay packets and unconnected pings to the configured BDS instance.
 */
export class DeviceProxy implements DeviceTelemetryStore {
  private readonly relay: IRelay;
  private readonly options: DeviceProxyOptions;
  private readonly telemetryByName = new Map<string, DeviceTelemetry>();
  private readonly telemetryByXuid = new Map<string, DeviceTelemetry>();
  private isRunning = false;

  constructor(options: DeviceProxyOptions) {
    this.options = { ...options };

    const motdStr = typeof options.motd === 'string'
      ? options.motd
      : (options.motd as any)?.motd || 'Minecraft Bedrock Server';

    this.relay = new Relay({
      host: options.host,
      port: options.port,
      offline: options.offline ?? true,
      destination: {
        host: options.destinationHost,
        port: options.destinationPort,
        offline: options.offline ?? true,
      },
      version: (options.version || '1.26.44') as any,
      raknetBackend: 'raknet-native',
      logging: false,
      omitParseErrors: true,
      relayPlayer: ResilientRelayPlayer as any,
      enableChunkCaching: options.enableChunkCaching ?? false,
      motd: { motd: motdStr, name: motdStr },
      advertisementFn: () => {
        const currentMotd = typeof this.options.motd === 'string'
          ? this.options.motd
          : (this.options.motd as any)?.motd || 'Minecraft Bedrock Server';
        const ad = new (ServerAdvertisement as any)(
          { motd: currentMotd, name: currentMotd },
          this.options.port,
          this.options.version || '1.26.44'
        );
        ad.motd = currentMotd;
        ad.playersOnline = (this.relay as any).clientCount || 0;
        ad.playersMax = this.options.maxPlayers ?? 10;
        ad.portV4 = this.options.port;
        ad.portV6 = this.options.port;
        return ad;
      },
    } as any);

    this.relay.on('connect', (player: IPlayer) => {
      // Early non-blocking packet inspection for tokens
      (player as any).on('loggingIn', (data: any) => {
        this.captureFromLoggingIn(data);
      });

      // Standard post-verification login capture
      player.on('login', () => {
        this.captureFromPlayer(player);
      });

      player.on('close', () => {
        const name = player.profile?.name;
        if (name) {
          this.telemetryByName.delete(name.toLowerCase());
        }
        const xuid = player.profile?.xuid;
        if (xuid && xuid !== '0') {
          this.telemetryByXuid.delete(xuid);
        }
      });
    });
  }

  public async start(): Promise<void> {
    if (this.isRunning) return;
    await this.relay.listen();
    this.isRunning = true;
  }

  public async close(): Promise<void> {
    if (!this.isRunning) return;
    this.isRunning = false;
    try {
      await this.relay.close('Proxy stopped');
    } catch {
      // Ignore close errors
    }
    try {
      (this.relay as any).raknet?.close();
    } catch {
      // Ignore close errors
    }
    this.telemetryByName.clear();
    this.telemetryByXuid.clear();
  }

  public getByName(name: string): DeviceTelemetry | undefined {
    if (!name) return undefined;
    return this.telemetryByName.get(name.toLowerCase().trim());
  }

  public getByXuid(xuid: string): DeviceTelemetry | undefined {
    if (!xuid) return undefined;
    return this.telemetryByXuid.get(String(xuid).trim());
  }

  public getAll(): Map<string, DeviceTelemetry> {
    return new Map(this.telemetryByName);
  }

  public getClientCount(): number {
    return (this.relay as any).clientCount || 0;
  }

  public isListening(): boolean {
    return this.isRunning;
  }

  /**
   * Direct capture helper method for updating telemetry store from player instances.
   */
  public capture(player: any): void {
    if (!player) return;
    this.captureFromPlayer(player);
  }

  /**
   * Safely captures telemetry from early packet_login tokens payload.
   */
  private captureFromLoggingIn(data: any): void {
    if (!data?.params?.tokens) return;
    const tokens = data.params.tokens;

    let username: string | undefined;
    let xuid: string | undefined;

    // Parse Identity tokens
    if (typeof tokens.identity === 'string') {
      try {
        const idJson = JSON.parse(tokens.identity);
        if (Array.isArray(idJson.chain)) {
          for (const chainToken of idJson.chain) {
            const payload = parseJwtPayload(chainToken);
            if (payload?.extraData && typeof payload.extraData === 'object') {
              const ed = payload.extraData as Record<string, unknown>;
              if (typeof ed.displayName === 'string') username = ed.displayName;
              if (typeof ed.XUID === 'string') xuid = ed.XUID;
            }
          }
        }
        if (typeof idJson.Token === 'string') {
          const payload = parseJwtPayload(idJson.Token);
          if (payload) {
            if (typeof payload.xname === 'string') username = payload.xname;
            if (typeof payload.xid === 'string') xuid = String(payload.xid);
          }
        }
      } catch {
        // Safe fallback
      }
    }

    // Parse Client Data token
    if (typeof tokens.client === 'string') {
      const clientPayload = parseJwtPayload(tokens.client) as ClientDataPayload | undefined;
      if (clientPayload) {
        if (!username && typeof clientPayload.ThirdPartyName === 'string') {
          username = clientPayload.ThirdPartyName;
        }

        const device = clientPayload.DeviceOS !== undefined
          ? DEVICE_NAMES[clientPayload.DeviceOS] || `Device OS ${clientPayload.DeviceOS}`
          : undefined;
        const model = typeof clientPayload.DeviceModel === 'string' && clientPayload.DeviceModel.trim()
          ? clientPayload.DeviceModel.trim()
          : undefined;
        const inputMode = clientPayload.CurrentInputMode !== undefined
          ? INPUT_NAMES[clientPayload.CurrentInputMode] || `Input mode ${clientPayload.CurrentInputMode}`
          : undefined;

        if (username) {
          const record: DeviceTelemetry = {
            username,
            ...(xuid ? { xuid } : {}),
            ...(device ? { device } : {}),
            ...(model ? { model } : {}),
            ...(inputMode ? { inputMode } : {}),
          };
          this.telemetryByName.set(username.toLowerCase().trim(), record);
          if (xuid && xuid !== '0') {
            this.telemetryByXuid.set(xuid, record);
          }
        }
      }
    }
  }

  /**
   * Captures telemetry from verified Player instance skinData/clientData and profile.
   */
  private captureFromPlayer(player: IPlayer): void {
    const name = player.profile?.name;
    if (!name) return;

    const xuid = player.profile?.xuid;
    const clientData = (player as IPlayer & { skinData?: ClientDataPayload; clientData?: ClientDataPayload }).skinData ||
      (player as IPlayer & { skinData?: ClientDataPayload; clientData?: ClientDataPayload }).clientData;

    const device = clientData?.DeviceOS !== undefined
      ? DEVICE_NAMES[clientData.DeviceOS] || `Device OS ${clientData.DeviceOS}`
      : undefined;
    const model = typeof clientData?.DeviceModel === 'string' && clientData.DeviceModel.trim()
      ? clientData.DeviceModel.trim()
      : undefined;
    const inputMode = clientData?.CurrentInputMode !== undefined
      ? INPUT_NAMES[clientData.CurrentInputMode] || `Input mode ${clientData.CurrentInputMode}`
      : undefined;

    const existing = this.telemetryByName.get(name.toLowerCase().trim()) || {};
    const record: DeviceTelemetry = {
      ...existing,
      username: name,
      ...(xuid ? { xuid } : {}),
      ...(device ? { device } : {}),
      ...(model ? { model } : {}),
      ...(inputMode ? { inputMode } : {}),
    };

    this.telemetryByName.set(name.toLowerCase().trim(), record);
    if (xuid && xuid !== '0') {
      this.telemetryByXuid.set(xuid, record);
    }
  }
}

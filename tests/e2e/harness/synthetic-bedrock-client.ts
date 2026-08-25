import * as dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createClient, ping as bpPing, Client, ServerAdvertisement } from 'bedrock-protocol';

export interface SyntheticClientOptions {
  host: string;
  port: number;
  username?: string;
  version?: string;
  offline?: boolean;
  skinData?: {
    DeviceOS?: number;
    DeviceModel?: string;
    CurrentInputMode?: number;
    GameVersion?: string;
    [key: string]: any;
  };
  connectTimeoutMs?: number;
}

export interface SyntheticPingResult {
  motd?: string;
  levelName?: string;
  playersOnline?: number;
  playersMax?: number;
  protocol?: string;
  version?: string;
  raw?: string;
}

/**
 * Synthetic Bedrock 1.26.44 Client Harness.
 * Provides programmable client sessions, raw UDP probing, and packet fuzzing capabilities.
 */
export class SyntheticBedrockClient extends EventEmitter {
  private client: Client | null = null;
  private connected: boolean = false;

  /**
   * Performs an Unconnected Ping via UDP against the target Bedrock server or proxy.
   */
  public static async ping(
    host: string,
    port: number,
    timeoutMs: number = 3000
  ): Promise<SyntheticPingResult> {
    // 1. First try bedrock-protocol's ping helper
    try {
      const adv = await Promise.race([
        bpPing({ host, port }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Ping timeout after ${timeoutMs}ms`)), timeoutMs)
        ),
      ]);
      return {
        motd: adv.motd,
        levelName: adv.levelName,
        playersOnline: adv.playersOnline,
        playersMax: adv.playersMax,
        protocol: String(adv.protocol),
        version: adv.version,
      };
    } catch {
      // 2. Fallback to raw UDP Unconnected Ping
      return SyntheticBedrockClient.rawUnconnectedPing(host, port, timeoutMs);
    }
  }

  /**
   * Sends a raw RakNet Unconnected Ping (0x01) over UDP and parses the 0x1c Pong response.
   */
  public static async rawUnconnectedPing(
    host: string,
    port: number,
    timeoutMs: number = 2000
  ): Promise<SyntheticPingResult> {
    const socket = dgram.createSocket('udp4');
    const magic = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
    const packet = Buffer.alloc(1 + 8 + magic.length + 8);
    packet[0] = 0x01; // ID_UNCONNECTED_PING
    packet.writeBigInt64BE(BigInt(Date.now()), 1);
    magic.copy(packet, 9);
    packet.writeBigInt64BE(BigInt(Date.now()), 25);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error(`UDP ping timeout to ${host}:${port}`));
      }, timeoutMs);

      socket.once('error', (err) => {
        clearTimeout(timer);
        socket.close();
        reject(err);
      });

      socket.once('message', (response) => {
        clearTimeout(timer);
        socket.close();
        if (response.length < 35 || response[0] !== 0x1c) {
          resolve({ raw: response.toString('hex') });
          return;
        }
        try {
          const textLength = response.readUInt16BE(33);
          const serverInfo = response.subarray(35, 35 + textLength).toString('utf8');
          const parts = serverInfo.split(';');
          resolve({
            motd: parts[1],
            protocol: parts[2],
            version: parts[3],
            playersOnline: Number(parts[4]),
            playersMax: Number(parts[5]),
            levelName: parts[7],
            raw: serverInfo,
          });
        } catch {
          resolve({ raw: response.toString('utf8') });
        }
      });

      socket.send(packet, port, host, (err) => {
        if (err) {
          clearTimeout(timer);
          socket.close();
          reject(err);
        }
      });
    });
  }

  /**
   * Sends raw arbitrary UDP bytes directly to the target port (useful for boundary testing).
   */
  public static async sendRawUdp(
    host: string,
    port: number,
    data: Buffer,
    waitForResponseMs: number = 200
  ): Promise<Buffer | null> {
    const socket = dgram.createSocket('udp4');
    return new Promise((resolve) => {
      let received: Buffer | null = null;
      const timer = setTimeout(() => {
        try { socket.close(); } catch {}
        resolve(received);
      }, waitForResponseMs);

      socket.once('message', (msg) => {
        received = msg;
      });

      socket.send(data, port, host, (err) => {
        if (err) {
          clearTimeout(timer);
          try { socket.close(); } catch {}
          resolve(null);
        }
      });
    });
  }

  /**
   * Connects this synthetic client to the specified server/proxy and completes handshake.
   */
  public async connect(options: SyntheticClientOptions): Promise<void> {
    const timeoutMs = options.connectTimeoutMs ?? 10000;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close();
        reject(new Error(`Bedrock client connection timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      try {
        const client = createClient({
          host: options.host,
          port: options.port,
          username: options.username ?? `SynthPlayer_${Math.floor(Math.random() * 10000)}`,
          offline: options.offline ?? true,
          version: options.version ?? '1.26.40',
          raknetBackend: 'raknet-native',
          skipPing: true,
          skinData: {
            DeviceOS: options.skinData?.DeviceOS ?? 7,
            DeviceModel: options.skinData?.DeviceModel ?? 'Desktop-PC',
            CurrentInputMode: options.skinData?.CurrentInputMode ?? 1,
            GameVersion: options.skinData?.GameVersion ?? '1.26.44',
            ...options.skinData,
          },
        });

        this.client = client;

        client.on('join', () => {
          clearTimeout(timer);
          this.connected = true;
          this.emit('join');
          resolve();
        });

        client.on('error', (err) => {
          clearTimeout(timer);
          this.emit('error', err);
          if (!this.connected) {
            reject(err);
          }
        });

        client.on('close', () => {
          this.connected = false;
          this.emit('close');
        });

        client.on('packet', (packet) => {
          this.emit('packet', packet);
        });
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public get rawClient(): Client | null {
    return this.client;
  }

  /**
   * Closes the synthetic client connection.
   */
  public async close(): Promise<void> {
    if (!this.client) return;
    this.connected = false;
    try {
      await this.client.close();
    } catch {
      // Ignore close errors
    }
    this.client = null;
  }
}

import * as dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createServer, Server, ServerAdvertisement } from 'bedrock-protocol';

export interface MockBdsOptions {
  host?: string;
  port?: number;
  version?: string;
  motd?: string;
  levelName?: string;
  maxPlayers?: number;
  onlinePlayers?: string[];
  offline?: boolean;
}

export interface JoinedPlayer {
  name: string;
  xuid?: string;
  uuid?: string;
  clientData?: any;
}

/**
 * Mock Bedrock Dedicated Server (BDS) harness.
 * Simulates a real Minecraft Bedrock 1.26.44 server on a UDP port,
 * handling RakNet Unconnected Ping, MCPE handshake, and login packet exchanges.
 */
export class MockBdsServer extends EventEmitter {
  private server: Server | null = null;
  private rawSocket: dgram.Socket | null = null;
  private readonly options: Required<MockBdsOptions>;
  private boundPort: number = 0;
  private running: boolean = false;
  private joinedPlayers = new Map<string, JoinedPlayer>();

  constructor(options: MockBdsOptions = {}) {
    super();
    this.options = {
      host: options.host ?? '127.0.0.1',
      port: options.port ?? 0,
      version: options.version ?? '1.26.40',
      motd: options.motd ?? 'Mock BDS 1.26.44 Server',
      levelName: options.levelName ?? 'Bedrock World',
      maxPlayers: options.maxPlayers ?? 20,
      onlinePlayers: options.onlinePlayers ?? [],
      offline: options.offline ?? true,
    };
  }

  public get port(): number {
    return this.boundPort;
  }

  public get isRunning(): boolean {
    return this.running;
  }

  public getPlayers(): JoinedPlayer[] {
    return Array.from(this.joinedPlayers.values());
  }

  public async waitForPlayerJoin(name: string, timeoutMs: number = 5000): Promise<JoinedPlayer> {
    const existing = this.joinedPlayers.get(name.toLowerCase());
    if (existing) return existing;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('player_join', onJoin);
        reject(new Error(`Timeout waiting for player ${name} to join BDS after ${timeoutMs}ms`));
      }, timeoutMs);

      const onJoin = (player: JoinedPlayer) => {
        if (player.name.toLowerCase() === name.toLowerCase()) {
          clearTimeout(timer);
          this.off('player_join', onJoin);
          resolve(player);
        }
      };

      this.on('player_join', onJoin);
    });
  }

  /**
   * Starts the Bedrock Protocol server and binds UDP socket.
   */
  public async start(): Promise<number> {
    if (this.running) return this.boundPort;

    return new Promise((resolve, reject) => {
      try {
        const s = createServer({
          host: this.options.host,
          port: this.options.port,
          version: this.options.version,
          offline: this.options.offline,
          raknetBackend: 'raknet-native',
          maxPlayers: this.options.maxPlayers,
          motd: {
            motd: this.options.motd,
            levelName: this.options.levelName,
          },
        });

        this.server = s;

        s.on('connect', (client: any) => {
          this.emit('client_connect', client);

          client.on('join', () => {
            const player: JoinedPlayer = {
              name: client.profile?.name ?? 'Unknown',
              xuid: client.profile?.xuid ?? '0',
              uuid: client.profile?.uuid,
              clientData: client.skinData,
            };
            this.joinedPlayers.set(player.name.toLowerCase(), player);
            this.emit('player_join', player);
          });

          client.on('close', () => {
            const name = client.profile?.name;
            if (name) {
              this.joinedPlayers.delete(name.toLowerCase());
              this.emit('player_leave', name);
            }
          });
        });

        // bedrock-protocol rak server binds synchronously or asynchronously
        // Once started, retrieve the actual port
        setTimeout(() => {
          try {
            const rak = (s as any).rak;
            const actualPort = rak?.raknet?.address?.()?.port || this.options.port || (s as any).options?.port;
            this.boundPort = actualPort > 0 ? actualPort : (this.options.port || 19132);
            this.running = true;
            resolve(this.boundPort);
          } catch (err) {
            resolve(this.options.port || 19132);
          }
        }, 150);
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Updates server advertisement MOTD or player counts.
   */
  public updateAdvertisement(motd: string, playersOnline: number = 0, playersMax: number = 20): void {
    if (this.server && this.server.advertisement) {
      this.server.advertisement.motd = motd;
      this.server.advertisement.playersOnline = playersOnline;
      this.server.advertisement.playersMax = playersMax;
    }
  }

  /**
   * Closes the Mock BDS server.
   */
  public async close(): Promise<void> {
    if (!this.running || !this.server) return;
    this.running = false;
    try {
      await this.server.close();
    } catch {
      // Ignore close errors
    }
    this.server = null;
    this.joinedPlayers.clear();
  }
}

import * as net from 'node:net';
import { EventEmitter } from 'node:events';
import {
  RconConfig,
  RconConnectionState,
  RconPacket,
  RconPacketType,
  IRconClient,
} from './types.js';
import {
  RconError,
  RconConnectionError,
  RconAuthenticationError,
  RconTimeoutError,
  RconDisconnectedError,
} from './errors.js';
import { encodePacket, PacketAccumulator } from './packet.js';

interface PendingCommand {
  id: number;
  command: string;
  resolve: (response: string) => void;
  reject: (err: Error) => void;
  timeoutTimer: NodeJS.Timeout | null;
}

/**
 * Robust Bedrock Source RCON Client with Little-Endian framing,
 * FIFO serialized command queue, auto-reconnect, and timeout management.
 */
export class RconClient extends EventEmitter implements IRconClient {
  private host: string;
  private port: number;
  private password: string;
  private timeoutMs: number;
  private connectTimeoutMs: number;
  private autoReconnect: boolean;
  private reconnectIntervalMs: number;
  private maxReconnectAttempts: number;

  private socket: net.Socket | null = null;
  private state: RconConnectionState = 'DISCONNECTED';
  private accumulator: PacketAccumulator = new PacketAccumulator();
  
  private requestIdCounter: number = 100;
  private isExplicitDisconnect: boolean = false;
  private reconnectAttempts: number = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectTimeoutTimer: NodeJS.Timeout | null = null;

  // FIFO command queue to guarantee sequential execution over single TCP socket
  private commandQueue: PendingCommand[] = [];
  private currentCommand: PendingCommand | null = null;

  // Pending Auth Promise handlers
  private authResolve: (() => void) | null = null;
  private authReject: ((err: Error) => void) | null = null;

  constructor(config: RconConfig) {
    super();
    this.host = config.host;
    this.port = config.port;
    this.password = config.password;
    this.timeoutMs = config.timeoutMs ?? 5000;
    this.connectTimeoutMs = config.connectTimeoutMs ?? 5000;
    this.autoReconnect = config.autoReconnect ?? false;
    this.reconnectIntervalMs = config.reconnectIntervalMs ?? 2000;
    this.maxReconnectAttempts = config.maxReconnectAttempts ?? 5;
  }

  /**
   * Connects to the RCON server and performs the authentication handshake.
   */
  public async connect(): Promise<void> {
    if (this.state === 'CONNECTED') {
      return;
    }

    if (this.state === 'CONNECTING' || this.state === 'AUTHENTICATING') {
      throw new RconError('Connection attempt is already in progress');
    }

    this.isExplicitDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.setState('CONNECTING');

    return new Promise<void>((resolve, reject) => {
      this.authResolve = resolve;
      this.authReject = reject;

      this.cleanupSocket();
      this.accumulator.clear();

      // Start connection timeout
      this.connectTimeoutTimer = setTimeout(() => {
        const err = new RconTimeoutError(
          `Connection/Authentication timed out after ${this.connectTimeoutMs}ms`
        );
        this.handleAuthFailure(err);
      }, this.connectTimeoutMs);

      try {
        const socket = net.createConnection({ host: this.host, port: this.port });
        this.socket = socket;

        // Immediate error listener to catch connection-refused errors
        socket.on('error', (err) => {
          this.handleSocketError(err);
        });

        socket.on('connect', () => {
          this.handleSocketConnect();
        });

        socket.on('data', (chunk) => {
          this.handleSocketData(chunk);
        });

        socket.on('close', (hadError) => {
          this.handleSocketClose(hadError);
        });

        socket.on('end', () => {
          this.handleSocketEnd();
        });
      } catch (err) {
        const connErr = new RconConnectionError(
          `Failed to initialize TCP socket to ${this.host}:${this.port}`,
          err instanceof Error ? err : undefined
        );
        this.handleAuthFailure(connErr);
        if (this.autoReconnect && !this.isExplicitDisconnect) {
          this.scheduleReconnect();
        }
      }
    });
  }

  /**
   * Disconnects from the RCON server and clears all queues.
   */
  public async disconnect(): Promise<void> {
    this.isExplicitDisconnect = true;
    this.reconnectAttempts = 0;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }

    this.rejectAllPendingCommands(new RconDisconnectedError('Client disconnected'));
    this.cleanupSocket();
    this.setState('DISCONNECTED');
    this.emit('disconnected', 'Client initiated disconnect');
  }

  /**
   * Dispatches a console command to the server and awaits response.
   */
  public async sendCommand(command: string): Promise<string> {
    if (this.state !== 'CONNECTED') {
      throw new RconDisconnectedError(
        `Cannot send command '${command}': RCON is ${this.state}`
      );
    }

    return new Promise<string>((resolve, reject) => {
      const id = this.nextRequestId();
      const pending: PendingCommand = {
        id,
        command,
        resolve,
        reject,
        timeoutTimer: null,
      };

      this.commandQueue.push(pending);
      this.processQueue();
    });
  }

  public isConnected(): boolean {
    return this.state === 'CONNECTED';
  }

  public getState(): RconConnectionState {
    return this.state;
  }

  // --- Internal Socket Lifecycle Handlers ---

  private handleSocketConnect(): void {
    this.setState('AUTHENTICATING');
    this.emit('log', `TCP connection established to ${this.host}:${this.port}. Authenticating...`);

    // Dispatch SERVERDATA_AUTH packet (Type 3)
    const authId = this.nextRequestId();
    const packet = encodePacket(authId, RconPacketType.AUTH, this.password);
    
    if (this.socket && this.socket.writable) {
      this.socket.write(packet);
    } else {
      this.handleAuthFailure(new RconConnectionError('Socket is not writable on connect'));
    }
  }

  private handleSocketData(chunk: Buffer): void {
    try {
      this.accumulator.append(chunk);
      const packets = this.accumulator.extractPackets();

      for (const packet of packets) {
        this.processIncomingPacket(packet);
      }
    } catch (err) {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err instanceof Error ? err : new RconError(String(err)));
      }
    }
  }

  private processIncomingPacket(packet: RconPacket): void {
    // 1. Handshake handling during AUTHENTICATING state
    if (this.state === 'AUTHENTICATING') {
      // Ignore optional empty Type 0 responses emitted before Type 2 by some wrappers
      if (packet.type === RconPacketType.RESPONSE_VALUE && packet.body === '') {
        return;
      }

      if (packet.type === RconPacketType.AUTH_RESPONSE) {
        if (packet.id === -1) {
          // Password rejected by server
          const authErr = new RconAuthenticationError('RCON authentication failed: invalid password');
          this.handleAuthFailure(authErr);
        } else {
          // Authentication successful
          if (this.connectTimeoutTimer) {
            clearTimeout(this.connectTimeoutTimer);
            this.connectTimeoutTimer = null;
          }
          this.reconnectAttempts = 0;
          this.setState('CONNECTED');
          this.emit('log', 'RCON authenticated successfully');
          this.emit('connected');

          if (this.authResolve) {
            const resolve = this.authResolve;
            this.authResolve = null;
            this.authReject = null;
            resolve();
          }

          this.processQueue();
        }
        return;
      }
    }

    // 2. Command execution response handling during CONNECTED state
    if (this.state === 'CONNECTED') {
      if (this.currentCommand) {
        // Drop late/mismatched packets from previously timed-out commands
        if (packet.id !== this.currentCommand.id) {
          return;
        }

        const cmd = this.currentCommand;
        
        // Bedrock response matches
        if (cmd.timeoutTimer) {
          clearTimeout(cmd.timeoutTimer);
          cmd.timeoutTimer = null;
        }

        this.currentCommand = null;
        cmd.resolve(packet.body);

        // Process next queued command
        this.processQueue();
      }
    }
  }

  private handleSocketError(err: Error): void {
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }

    if (this.state === 'CONNECTING' || this.state === 'AUTHENTICATING') {
      this.handleAuthFailure(new RconConnectionError(`Connection error: ${err.message}`, err));
      return;
    }

    this.rejectAllPendingCommands(new RconConnectionError(`Socket error: ${err.message}`, err));
  }

  private handleSocketClose(hadError: boolean): void {
    const previousState = this.state;
    this.cleanupSocket();

    if (previousState === 'CONNECTING' || previousState === 'AUTHENTICATING') {
      this.handleAuthFailure(new RconConnectionError('Connection closed during handshake'));
      if (this.autoReconnect && !this.isExplicitDisconnect) {
        this.scheduleReconnect();
      }
      return;
    }

    if (this.isExplicitDisconnect) {
      this.setState('DISCONNECTED');
      return;
    }

    // Unexpected disconnect
    this.rejectAllPendingCommands(new RconDisconnectedError('RCON server is not connected (connection closed unexpectedly)'));

    if (this.autoReconnect) {
      this.scheduleReconnect();
    } else {
      this.setState('DISCONNECTED');
      this.emit('disconnected', hadError ? 'Socket closed due to error' : 'Socket closed');
    }
  }

  private handleSocketEnd(): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
    }
  }

  private handleAuthFailure(error: Error): void {
    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }

    this.cleanupSocket();
    this.setState('DISCONNECTED');

    if (this.authReject) {
      const reject = this.authReject;
      this.authResolve = null;
      this.authReject = null;
      reject(error);
    } else {
      if (this.listenerCount('error') > 0) {
        this.emit('error', error);
      }
    }
  }

  // --- FIFO Command Queue Execution Engine ---

  private processQueue(): void {
    if (this.state !== 'CONNECTED') return;
    if (this.currentCommand !== null) return;
    if (this.commandQueue.length === 0) return;
    if (!this.socket || !this.socket.writable) return;

    const pending = this.commandQueue.shift()!;
    this.currentCommand = pending;

    // Set command timeout
    pending.timeoutTimer = setTimeout(() => {
      if (this.currentCommand && this.currentCommand.id === pending.id) {
        this.currentCommand = null;
        pending.reject(
          new RconTimeoutError(`Command '${pending.command}' timed out after ${this.timeoutMs}ms`)
        );
        this.processQueue();
      }
    }, this.timeoutMs);

    // Encode and write EXEC_COMMAND packet (Type 2)
    const packet = encodePacket(pending.id, RconPacketType.EXEC_COMMAND, pending.command);
    this.socket.write(packet);
  }

  private rejectAllPendingCommands(error: Error): void {
    if (this.currentCommand) {
      if (this.currentCommand.timeoutTimer) {
        clearTimeout(this.currentCommand.timeoutTimer);
      }
      this.currentCommand.reject(error);
      this.currentCommand = null;
    }

    while (this.commandQueue.length > 0) {
      const cmd = this.commandQueue.shift()!;
      if (cmd.timeoutTimer) {
        clearTimeout(cmd.timeoutTimer);
      }
      cmd.reject(error);
    }
  }

  // --- Auto Reconnection Engine ---

  private scheduleReconnect(): void {
    if (this.reconnectTimer) {
      return;
    }

    if (this.maxReconnectAttempts > 0 && this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.setState('DISCONNECTED');
      this.emit('disconnected', `Max reconnection attempts (${this.maxReconnectAttempts}) reached`);
      return;
    }

    this.reconnectAttempts++;
    this.setState('RECONNECTING');
    this.emit('reconnecting', this.reconnectAttempts);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.connect();
      } catch (err) {
        // If connection attempt failed, socket close listener will trigger next scheduleReconnect
      }
    }, this.reconnectIntervalMs);
  }

  // --- Utility & Cleanup ---

  private nextRequestId(): number {
    this.requestIdCounter = (this.requestIdCounter + 1) & 0x7fffffff;
    if (this.requestIdCounter === 0) this.requestIdCounter = 1;
    return this.requestIdCounter;
  }

  private cleanupSocket(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      try {
        this.socket.destroy();
      } catch {
        // Ignore errors during destroy
      }
      this.socket = null;
    }
  }

  private setState(newState: RconConnectionState): void {
    if (this.state !== newState) {
      this.state = newState;
    }
  }
}

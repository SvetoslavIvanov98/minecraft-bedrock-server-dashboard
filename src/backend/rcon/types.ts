import { EventEmitter } from 'node:events';

/**
 * Standard Source RCON Packet Types used by Minecraft Bedrock Dedicated Server.
 */
export enum RconPacketType {
  /** Server -> Client: Command output payload */
  RESPONSE_VALUE = 0,
  /** Server -> Client: Authentication result */
  AUTH_RESPONSE = 2,
  /** Client -> Server: Execute server console command */
  EXEC_COMMAND = 2,
  /** Client -> Server: Authenticate with RCON password */
  AUTH = 3,
}

/**
 * RCON Connection State Machine states.
 */
export type RconConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'AUTHENTICATING'
  | 'CONNECTED'
  | 'RECONNECTING';

/**
 * Decoded Source RCON Packet structure.
 */
export interface RconPacket {
  /** 4-byte Int32LE: Total size of packet after this length header field (id + type + body + 2 null bytes) */
  length: number;
  /** 4-byte Int32LE: Request identifier (or -1 on auth failure) */
  id: number;
  /** 4-byte Int32LE: Packet type code */
  type: RconPacketType;
  /** UTF-8 payload (terminated by null byte) */
  body: string;
}

/**
 * Configuration options for RconClient.
 */
export interface RconConfig {
  /** Remote host (e.g. '127.0.0.1' or hostname) */
  host: string;
  /** Remote RCON TCP port (e.g. 19132, 25575) */
  port: number;
  /** RCON password */
  password: string;
  /** Command timeout in milliseconds (default: 5000ms) */
  timeoutMs?: number;
  /** Connection and auth timeout in milliseconds (default: 5000ms) */
  connectTimeoutMs?: number;
  /** Enable automatic reconnection on unexpected socket close (default: false) */
  autoReconnect?: boolean;
  /** Delay between reconnection attempts in milliseconds (default: 2000ms) */
  reconnectIntervalMs?: number;
  /** Max reconnection attempts before giving up (default: 5, 0 = infinite) */
  maxReconnectAttempts?: number;
}

/**
 * Public interface contract for Bedrock RCON Client.
 */
export interface IRconClient extends EventEmitter {
  /** Connect and authenticate to the RCON server */
  connect(): Promise<void>;
  
  /** Gracefully disconnect from the server */
  disconnect(): Promise<void>;
  
  /** Execute an arbitrary console command and return the raw text output */
  sendCommand(command: string): Promise<string>;
  
  /** Check if currently connected and authenticated */
  isConnected(): boolean;
  
  /** Get current connection state */
  getState(): RconConnectionState;

  // Typed Event Emitter signatures
  on(event: 'connected', listener: () => void): this;
  on(event: 'disconnected', listener: (reason?: string) => void): this;
  on(event: 'reconnecting', listener: (attempt: number) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: 'log', listener: (message: string) => void): this;
}

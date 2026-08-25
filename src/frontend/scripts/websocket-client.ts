// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — REAL-TIME WEBSOCKET CLIENT
// ==========================================================================

import {
  InboundWsMessage,
  OutboundWsMessage,
  ConsoleCommandResult,
} from './types.js';
import { stateStore } from './state.js';

export class WebSocketClient {
  private ws: WebSocket | null = null;
  private reconnectAttempts: number = 0;
  private reconnectTimer: number | null = null;
  private pingInterval: number | null = null;
  private isIntentionallyClosed: boolean = false;
  private pendingRequests: Map<string, (result: ConsoleCommandResult) => void> = new Map();
  private requestIdCounter: number = 0;

  constructor() {}

  public connect(): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return;
    }

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.isIntentionallyClosed = false;
    stateStore.setWsStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const wsUrl = `${protocol}//${host}/ws/console`;

    try {
      this.ws = new WebSocket(wsUrl);
      this.setupHandlers();
    } catch {
      this.scheduleReconnect();
    }
  }

  private setupHandlers(): void {
    if (!this.ws) return;

    this.ws.onopen = () => {
      this.reconnectAttempts = 0;
      stateStore.setWsStatus('connected');
      this.startHeartbeat();
    };

    this.ws.onmessage = (event: MessageEvent) => {
      try {
        const msg: OutboundWsMessage = JSON.parse(event.data);
        this.handleMessage(msg);
      } catch (err) {
        console.error('[WS] Failed to parse message:', event.data, err);
      }
    };

    this.ws.onclose = () => {
      this.stopHeartbeat();
      this.ws = null;
      if (!this.isIntentionallyClosed) {
        stateStore.setWsStatus('disconnected');
        this.scheduleReconnect();
      }
    };

    this.ws.onerror = () => {
      // WS error will trigger onclose automatically
    };
  }

  private handleMessage(msg: OutboundWsMessage): void {
    switch (msg.type) {
      case 'status':
        stateStore.setServerStatus({
          ...stateStore.getState().serverStatus,
          online: msg.online,
        });
        break;

      case 'history':
        stateStore.setConsoleLogs(msg.logs);
        break;

      case 'log':
        stateStore.addConsoleLog({
          id: msg.id,
          timestamp: msg.timestamp,
          level: msg.level,
          message: msg.message,
          raw: msg.raw,
        });
        break;

      case 'command_result': {
        const entry: ConsoleCommandResult = {
          success: msg.success,
          command: msg.command,
          output: msg.output,
          timestamp: msg.timestamp,
        };
        if (msg.requestId && this.pendingRequests.has(msg.requestId)) {
          const resolver = this.pendingRequests.get(msg.requestId)!;
          this.pendingRequests.delete(msg.requestId);
          resolver(entry);
        }
        break;
      }

      case 'clear':
        stateStore.clearConsoleLogs();
        break;

      case 'pong':
        // Heartbeat acknowledged
        break;

      case 'error':
        console.error('[WS Server Error]', msg.error);
        break;
    }
  }

  public async sendCommand(command: string, timeoutMs: number = 8000): Promise<ConsoleCommandResult> {
    if (!this.isConnected()) {
      throw new Error('WebSocket is not connected');
    }

    const requestId = `req_${Date.now()}_${++this.requestIdCounter}`;
    const payload: InboundWsMessage = {
      type: 'command',
      command,
      requestId,
    };

    return new Promise<ConsoleCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.has(requestId)) {
          this.pendingRequests.delete(requestId);
          reject(new Error(`Command '${command}' timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      this.pendingRequests.set(requestId, (res) => {
        clearTimeout(timer);
        resolve(res);
      });

      this.send(payload);
    });
  }

  public sendClear(): void {
    if (this.isConnected()) {
      this.send({ type: 'clear' });
    }
  }

  private send(msg: InboundWsMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (typeof window !== 'undefined') {
      this.pingInterval = window.setInterval(() => {
        if (this.isConnected()) {
          this.send({ type: 'ping' });
        }
      }, 25000);
    }
  }

  private stopHeartbeat(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.isIntentionallyClosed) return;

    this.reconnectAttempts++;
    // Exponential backoff: base 1000ms * (1.5 ^ attempts) + jitter
    const backoff = Math.min(1000 * Math.pow(1.5, this.reconnectAttempts - 1), 15000);
    const jitter = backoff * (0.8 + Math.random() * 0.4); // 80% to 120%

    if (typeof window !== 'undefined') {
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, jitter);
    }
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === (typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1);
  }

  public disconnect(): void {
    this.isIntentionallyClosed = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, 'Client disconnected');
      this.ws = null;
    }
    stateStore.setWsStatus('disconnected');
  }
}

export const wsClient = new WebSocketClient();

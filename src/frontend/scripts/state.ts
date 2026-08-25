// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — CENTRAL REACTIVE STATE STORE
// ==========================================================================

import {
  AppState,
  ServerStatus,
  PlayersResponse,
  ConsoleLogEntry,
  TabId,
  WsConnectionStatus,
  LogLevel,
} from './types.js';

export type StateListener<T> = (newValue: T, oldValue: T) => void;

export class ReactiveStore {
  private state: AppState = {
    serverStatus: {
      online: false,
      playerCount: 0,
      maxPlayers: 10,
      motd: 'Loading...',
      version: 'Bedrock Edition',
    },
    players: {
      online: [],
      banned: [],
      whitelist: [],
      whitelistEnabled: false,
    },
    activeTab: 'overview',
    consoleLogs: [],
    consoleFilterLevel: 'ALL',
    consoleSearchQuery: '',
    consoleAutoScroll: true,
    settings: {
      properties: {},
      raw: '',
      originalProperties: {},
      originalRaw: '',
      isDirty: false,
      activeCategory: 'General',
      editorMode: 'visual',
      validationErrors: {},
    },
    wsStatus: 'disconnected',
    pendingActions: new Set<string>(),
  };

  private listeners: Map<string, Set<StateListener<any>>> = new Map();
  private maxConsoleHistory: number = 1000;

  public getState(): Readonly<AppState> {
    return this.state;
  }

  /**
   * Subscribes to changes on a top-level state slice. Returns unsubscribe callback.
   */
  public subscribe<K extends keyof AppState>(
    key: K,
    listener: StateListener<AppState[K]>
  ): () => void {
    if (!this.listeners.has(key)) {
      this.listeners.set(key, new Set());
    }
    this.listeners.get(key)!.add(listener);
    return () => {
      this.listeners.get(key)?.delete(listener);
    };
  }

  private notify<K extends keyof AppState>(key: K, oldValue: AppState[K]): void {
    const keyListeners = this.listeners.get(key);
    if (keyListeners) {
      const newValue = this.state[key];
      keyListeners.forEach((fn) => fn(newValue, oldValue));
    }
  }

  // --- Server Status Mutations ---

  public setServerStatus(status: ServerStatus): void {
    const old = this.state.serverStatus;
    this.state.serverStatus = { ...status };
    this.notify('serverStatus', old);
  }

  // --- Players Mutations ---

  public setPlayers(players: PlayersResponse): void {
    const old = this.state.players;
    this.state.players = {
      online: [...players.online],
      onlineCount: players.onlineCount,
      banned: [...players.banned],
      whitelist: [...players.whitelist],
      whitelistEnabled: players.whitelistEnabled ?? false,
    };
    this.notify('players', old);
  }

  // --- Navigation & Transport ---

  public setActiveTab(tab: TabId): void {
    const old = this.state.activeTab;
    if (old !== tab) {
      this.state.activeTab = tab;
      this.notify('activeTab', old);
    }
  }

  public setWsStatus(status: WsConnectionStatus): void {
    const old = this.state.wsStatus;
    if (old !== status) {
      this.state.wsStatus = status;
      this.notify('wsStatus', old);
    }
  }

  // --- Console Log Mutations ---

  public setConsoleLogs(logs: ConsoleLogEntry[]): void {
    const old = this.state.consoleLogs;
    this.state.consoleLogs = logs.slice(-this.maxConsoleHistory);
    this.notify('consoleLogs', old);
  }

  public addConsoleLog(log: ConsoleLogEntry): void {
    const old = this.state.consoleLogs;
    const newLogs = [...this.state.consoleLogs, log];
    if (newLogs.length > this.maxConsoleHistory) {
      newLogs.shift();
    }
    this.state.consoleLogs = newLogs;
    this.notify('consoleLogs', old);
  }

  public clearConsoleLogs(): void {
    const old = this.state.consoleLogs;
    this.state.consoleLogs = [];
    this.notify('consoleLogs', old);
  }

  public setConsoleFilter(level: LogLevel | 'ALL', query: string): void {
    this.state.consoleFilterLevel = level;
    this.state.consoleSearchQuery = query;
    this.notify('consoleLogs', this.state.consoleLogs);
  }

  public setConsoleAutoScroll(enabled: boolean): void {
    this.state.consoleAutoScroll = enabled;
  }

  // --- Settings Mutations ---

  public setSettingsLoaded(
    properties: Record<string, string>,
    raw: string,
    currentPath?: string,
    hostPath?: string
  ): void {
    const old = this.state.settings;
    this.state.settings = {
      ...this.state.settings,
      properties: { ...properties },
      raw,
      originalProperties: { ...properties },
      originalRaw: raw,
      isDirty: false,
      validationErrors: {},
      currentPath: currentPath ?? this.state.settings.currentPath,
      hostPath: hostPath ?? this.state.settings.hostPath,
    };
    this.notify('settings', old);
  }

  public updateSettingKey(key: string, value: string): void {
    const old = this.state.settings;
    const updatedProps = { ...this.state.settings.properties, [key]: value };
    const isDirty = JSON.stringify(updatedProps) !== JSON.stringify(this.state.settings.originalProperties);
    this.state.settings = {
      ...this.state.settings,
      properties: updatedProps,
      isDirty,
    };
    this.notify('settings', old);
  }

  public updateRawSettings(raw: string): void {
    const old = this.state.settings;
    const isDirty = raw !== this.state.settings.originalRaw;
    this.state.settings = {
      ...this.state.settings,
      raw,
      isDirty,
    };
    this.notify('settings', old);
  }

  public setSettingsValidationErrors(errors: Record<string, string>): void {
    const old = this.state.settings;
    this.state.settings = {
      ...this.state.settings,
      validationErrors: { ...errors },
    };
    this.notify('settings', old);
  }

  // --- Action In-Flight Tracking ---

  public setPendingAction(actionKey: string, inFlight: boolean): void {
    const old = new Set(this.state.pendingActions);
    if (inFlight) {
      this.state.pendingActions.add(actionKey);
    } else {
      this.state.pendingActions.delete(actionKey);
    }
    this.notify('pendingActions', old);
  }

  public isPending(actionKey: string): boolean {
    return this.state.pendingActions.has(actionKey);
  }
}

export const stateStore = new ReactiveStore();

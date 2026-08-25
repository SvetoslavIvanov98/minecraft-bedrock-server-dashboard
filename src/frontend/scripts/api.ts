// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — TYPED REST API CLIENT
// ==========================================================================

import {
  ServerStatus,
  PlayersResponse,
  CommandApiResponse,
  SettingsResponse,
  SettingsSavePayload,
  SettingsSaveResponse,
  ConsoleLogEntry,
  ConsoleCommandResult,
  WhitelistAction,
  FsDirectoryListing,
  CurrentPathResponse,
  SetPropertiesPathResponse,
} from './types.js';

export class ApiError extends Error {
  public status: number;
  public validationErrors?: Record<string, string> | string[];
  public code?: string;
  public path?: string;
  public hostPath?: string;

  constructor(
    message: string,
    status: number,
    validationErrors?: Record<string, string> | string[],
    code?: string,
    path?: string,
    hostPath?: string
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.validationErrors = validationErrors;
    this.code = code;
    this.path = path;
    this.hostPath = hostPath;
  }
}

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

export class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string = '/api') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const { timeoutMs = 10000, ...fetchOptions } = options;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    const headers: Record<string, string> = {
      ...(fetchOptions.headers as Record<string, string> || {}),
    };
    if (fetchOptions.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    try {
      const url = `${this.baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
      const response = await fetch(url, {
        ...fetchOptions,
        headers,
        signal: controller?.signal,
      });

      if (timer) clearTimeout(timer);

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const errorMsg = data.error || data.message || `HTTP ${response.status}: ${response.statusText}`;
        throw new ApiError(
          errorMsg,
          response.status,
          data.validationErrors,
          data.code,
          data.currentPath || data.path,
          data.hostPath
        );
      }

      return data as T;
    } catch (err: unknown) {
      if (timer) clearTimeout(timer);
      if (err instanceof ApiError) throw err;
      if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') {
        throw new ApiError(`Request timeout after ${timeoutMs}ms`, 408);
      }
      const msg = err instanceof Error ? err.message : 'Network error';
      throw new ApiError(msg, 0);
    }
  }

  // --- Status Endpoint ---
  public async getStatus(): Promise<ServerStatus> {
    return this.request<ServerStatus>('/status');
  }

  // --- Players Endpoints ---
  public async getPlayers(): Promise<PlayersResponse> {
    return this.request<PlayersResponse>('/players');
  }

  public async kickPlayer(player: string, reason?: string): Promise<CommandApiResponse> {
    return this.request<CommandApiResponse>('/players/kick', {
      method: 'POST',
      body: JSON.stringify({ player, reason }),
    });
  }

  public async banPlayer(player: string, reason?: string): Promise<CommandApiResponse> {
    return this.request<CommandApiResponse>('/players/ban', {
      method: 'POST',
      body: JSON.stringify({ player, reason }),
    });
  }

  public async unbanPlayer(player: string): Promise<CommandApiResponse> {
    return this.request<CommandApiResponse>('/players/unban', {
      method: 'POST',
      body: JSON.stringify({ player }),
    });
  }

  public async manageWhitelist(action: WhitelistAction, player?: string): Promise<CommandApiResponse> {
    return this.request<CommandApiResponse>('/players/whitelist', {
      method: 'POST',
      body: JSON.stringify({ action, player }),
    });
  }

  public async whitelistAction(action: WhitelistAction, player?: string): Promise<CommandApiResponse> {
    return this.manageWhitelist(action, player);
  }

  // --- Settings Endpoints ---
  public async getSettings(): Promise<SettingsResponse> {
    return this.request<SettingsResponse>('/settings');
  }

  public async saveSettings(payload: SettingsSavePayload): Promise<SettingsSaveResponse> {
    return this.request<SettingsSaveResponse>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  public async updateSettings(payload: SettingsSavePayload): Promise<SettingsSaveResponse> {
    return this.saveSettings(payload);
  }

  // --- Console Endpoints ---
  public async getConsoleLogs(limit?: number): Promise<{ logs: ConsoleLogEntry[] }> {
    const query = limit !== undefined ? `?limit=${encodeURIComponent(limit)}` : '';
    return this.request<{ logs: ConsoleLogEntry[] }>(`/console/logs${query}`);
  }

  public async executeConsoleCommand(command: string): Promise<ConsoleCommandResult> {
    return this.request<ConsoleCommandResult>('/console/command', {
      method: 'POST',
      body: JSON.stringify({ command }),
    });
  }

  public async executeCommand(command: string): Promise<ConsoleCommandResult> {
    return this.executeConsoleCommand(command);
  }

  // --- File System & Dynamic Path Endpoints (M8) ---

  /**
   * Lists directory contents, drives, and metadata for a given path.
   * If path is omitted, the backend defaults to the active server.properties directory.
   */
  public async listFs(targetPath?: string): Promise<FsDirectoryListing> {
    const query = targetPath && targetPath.trim()
      ? `?path=${encodeURIComponent(targetPath.trim())}`
      : '';
    return this.request<FsDirectoryListing>(`/fs/list${query}`);
  }

  /**
   * Alias for listFs.
   */
  public async getFsList(targetPath?: string): Promise<FsDirectoryListing> {
    return this.listFs(targetPath);
  }

  /**
   * Retrieves the currently active server.properties path on the host/container.
   */
  public async getCurrentPropertiesPath(): Promise<CurrentPathResponse> {
    return this.request<CurrentPathResponse>('/fs/current-path');
  }

  /**
   * Alias for getCurrentPropertiesPath.
   */
  public async getFsCurrentPath(): Promise<CurrentPathResponse> {
    return this.getCurrentPropertiesPath();
  }

  /**
   * Dynamically updates the active server.properties path without restarting the container.
   * Reloads and validates the new properties document on the backend.
   */
  public async setPropertiesPath(targetPath: string): Promise<SetPropertiesPathResponse> {
    return this.request<SetPropertiesPathResponse>('/fs/set-properties-path', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath }),
    });
  }

  /**
   * Dynamically updates the active allowlist.json path without restarting.
   */
  public async setAllowlistPath(targetPath: string): Promise<{ success: boolean; hostPath: string; path: string; entries: string[] }> {
    return this.request('/fs/set-allowlist-path', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath }),
    });
  }
}

export const api = new ApiClient();


// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — OVERVIEW TAB CONTROLLER
// ==========================================================================

import { stateStore } from './state.js';
import { api } from './api.js';
import { toast } from './ui/toast.js';
import { ServerStatus } from './types.js';

export class OverviewTabController {
  private statusBeaconEl: HTMLElement | null = null;
  private serverNameEl: HTMLElement | null = null;
  private motdEl: HTMLElement | null = null;
  private versionBadgeEl: HTMLElement | null = null;
  private rconStateEl: HTMLElement | null = null;

  private playerCountEl: HTMLElement | null = null;
  private maxPlayersEl: HTMLElement | null = null;
  private playerProgressEl: HTMLElement | null = null;
  private maxPlayersLabelEl: HTMLElement | null = null;

  private gamemodeEl: HTMLElement | null = null;
  private difficultyEl: HTMLElement | null = null;
  private cheatsEl: HTMLElement | null = null;
  private levelNameEl: HTMLElement | null = null;

  private portV4El: HTMLElement | null = null;
  private portV6El: HTMLElement | null = null;
  private lanVisibilityEl: HTMLElement | null = null;
  private onlineModeEl: HTMLElement | null = null;

  private globalStatusPillEl: HTMLElement | null = null;
  private globalStatusTextEl: HTMLElement | null = null;
  private refreshAllBtn: HTMLElement | null = null;

  constructor() {
    this.queryElements();
    this.bindEvents();
    this.bindState();
  }

  private queryElements(): void {
    if (typeof document === 'undefined') return;

    this.statusBeaconEl = document.getElementById('overview-status-beacon');
    this.serverNameEl = document.getElementById('overview-server-name');
    this.motdEl = document.getElementById('overview-motd');
    this.versionBadgeEl = document.getElementById('overview-version-badge');
    this.rconStateEl = document.getElementById('overview-rcon-state');

    this.playerCountEl = document.getElementById('overview-player-count');
    this.maxPlayersEl = document.getElementById('overview-max-players');
    this.playerProgressEl = document.getElementById('overview-player-progress');
    this.maxPlayersLabelEl = document.getElementById('overview-max-players-label');

    this.gamemodeEl = document.getElementById('overview-gamemode');
    this.difficultyEl = document.getElementById('overview-difficulty');
    this.cheatsEl = document.getElementById('overview-cheats');
    this.levelNameEl = document.getElementById('overview-level-name');

    this.portV4El = document.getElementById('overview-port-v4');
    this.portV6El = document.getElementById('overview-port-v6');
    this.lanVisibilityEl = document.getElementById('overview-lan-visibility');
    this.onlineModeEl = document.getElementById('overview-online-mode');

    this.globalStatusPillEl = document.getElementById('global-status-pill');
    this.globalStatusTextEl = document.getElementById('global-status-text');
    this.refreshAllBtn = document.getElementById('btn-refresh-all');
  }

  private bindEvents(): void {
    if (this.refreshAllBtn) {
      this.refreshAllBtn.addEventListener('click', () => this.refreshAllData(true));
    }
  }

  private bindState(): void {
    stateStore.subscribe('serverStatus', (status) => this.renderStatus(status));
    stateStore.subscribe('settings', (settings) => this.renderSettings(settings.properties));
  }

  public async refreshAllData(showToast: boolean = false): Promise<void> {
    if (this.refreshAllBtn) {
      this.refreshAllBtn.classList.add('spinning');
    }

    try {
      const [status, players, settings] = await Promise.all([
        api.getStatus().catch(() => ({ online: false, playerCount: 0, maxPlayers: 10 })),
        api.getPlayers().catch(() => ({ online: [], banned: [], whitelist: [] })),
        api.getSettings().catch(() => ({ properties: {}, raw: '', success: true })),
      ]);

      stateStore.setServerStatus(status);
      stateStore.setPlayers(players);
      if (settings.properties) {
        stateStore.setSettingsLoaded(settings.properties, settings.raw || '');
      }

      if (showToast) {
        toast.success('Dashboard data refreshed');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Refresh failed';
      if (showToast) {
        toast.error(`Refresh error: ${msg}`);
      }
    } finally {
      if (this.refreshAllBtn) {
        this.refreshAllBtn.classList.remove('spinning');
      }
    }
  }

  public renderStatus(status: ServerStatus): void {
    // 1. Header Global Status Pill
    if (this.globalStatusPillEl && this.globalStatusTextEl) {
      if (status.online) {
        this.globalStatusPillEl.className = 'status-pill status-pill-online';
        this.globalStatusTextEl.textContent = 'ONLINE';
      } else {
        this.globalStatusPillEl.className = 'status-pill status-pill-offline';
        this.globalStatusTextEl.textContent = 'OFFLINE';
      }
    }

    // 2. Health Beacon & Hero Card
    if (this.statusBeaconEl) {
      this.statusBeaconEl.className = `status-beacon ${status.online ? 'beacon-online' : 'beacon-offline'}`;
    }
    if (this.serverNameEl) {
      this.serverNameEl.textContent = status.motd || 'Minecraft Bedrock Server';
    }
    if (this.motdEl) {
      this.motdEl.textContent = status.online ? 'Dedicated Server Active' : 'Server is offline or unreachable';
    }
    if (this.versionBadgeEl) {
      this.versionBadgeEl.textContent = status.version || 'Bedrock Dedicated';
    }
    if (this.rconStateEl) {
      if (status.online) {
        this.rconStateEl.className = 'stat-value text-emerald';
        this.rconStateEl.textContent = 'Connected (Active)';
      } else {
        this.rconStateEl.className = 'stat-value text-redstone';
        this.rconStateEl.textContent = 'Disconnected';
      }
    }

    // 3. Player Metrics
    if (this.playerCountEl) {
      this.playerCountEl.textContent = String(status.playerCount ?? 0);
    }
    if (this.maxPlayersEl) {
      this.maxPlayersEl.textContent = `/ ${status.maxPlayers || 10}`;
    }
    if (this.maxPlayersLabelEl) {
      this.maxPlayersLabelEl.textContent = `${status.maxPlayers || 10} Slots`;
    }
    if (this.playerProgressEl) {
      const max = Math.max(1, status.maxPlayers || 10);
      const cur = status.playerCount || 0;
      const pct = Math.min(100, Math.round((cur / max) * 100));
      this.playerProgressEl.style.width = `${pct}%`;
    }
  }

  public renderSettings(properties: Record<string, string>): void {
    if (!properties || Object.keys(properties).length === 0) return;

    if (this.gamemodeEl) {
      const gm = (properties['gamemode'] || 'SURVIVAL').toUpperCase();
      this.gamemodeEl.textContent = gm;
    }
    if (this.difficultyEl) {
      const diff = (properties['difficulty'] || 'EASY').toUpperCase();
      this.difficultyEl.textContent = diff;
    }
    if (this.cheatsEl) {
      const cheats = properties['allow-cheats'] === 'true' ? 'ON' : 'OFF';
      this.cheatsEl.textContent = cheats;
      this.cheatsEl.className = `badge ${cheats === 'ON' ? 'badge-gold' : 'badge-muted'}`;
    }
    if (this.levelNameEl) {
      this.levelNameEl.textContent = properties['level-name'] || 'Bedrock level';
    }

    if (this.portV4El) {
      this.portV4El.textContent = properties['server-port'] || '19132';
    }
    if (this.portV6El) {
      this.portV6El.textContent = properties['server-portv6'] || '19133';
    }
    if (this.lanVisibilityEl) {
      const lan = properties['enable-lan-visibility'] !== 'false';
      this.lanVisibilityEl.textContent = lan ? 'ENABLED' : 'DISABLED';
      this.lanVisibilityEl.className = `badge ${lan ? 'badge-emerald' : 'badge-muted'}`;
    }
    if (this.onlineModeEl) {
      const online = properties['online-mode'] !== 'false';
      this.onlineModeEl.textContent = online ? 'Xbox Live (True)' : 'Disabled (False)';
      this.onlineModeEl.className = `stat-value ${online ? 'text-emerald' : 'text-gold'}`;
    }
  }
}

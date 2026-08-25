// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — PLAYERS TAB CONTROLLER & UTILITIES
// ==========================================================================

import { stateStore } from './state.js';
import { api } from './api.js';
import { toast } from './ui/toast.js';
import { modal } from './ui/modal.js';
import { PlayerInfo, PlayersResponse } from './types.js';

/**
 * Pure function: filters player list by case-insensitive name or XUID substring.
 */
export function filterPlayersList(players: PlayerInfo[], query: string): PlayerInfo[] {
  if (!query || !query.trim()) return [...players];
  const q = query.toLowerCase().trim();
  return players.filter(
    (p) => (p.name && p.name.toLowerCase().includes(q)) || (p.xuid && p.xuid.toLowerCase().includes(q))
  );
}

/**
 * Pure function: sorts player list by name or ping.
 */
export function sortPlayersList(
  players: PlayerInfo[],
  field: 'name' | 'ping',
  ascending: boolean = true
): PlayerInfo[] {
  return [...players].sort((a, b) => {
    if (field === 'ping') {
      const pingA = a.ping ?? 999;
      const pingB = b.ping ?? 999;
      return ascending ? pingA - pingB : pingB - pingA;
    }
    const nameA = a.name.toLowerCase();
    const nameB = b.name.toLowerCase();
    return ascending ? nameA.localeCompare(nameB) : nameB.localeCompare(nameA);
  });
}

/**
 * State machine for player modal management.
 */
export class PlayerModalManager {
  private open: boolean = false;
  private targetPlayer: string | null = null;
  private modalType: 'kick' | 'ban' | 'whitelist' | null = null;

  public isOpen(): boolean {
    return this.open;
  }

  public getTargetPlayer(): string | null {
    return this.targetPlayer;
  }

  public getModalType(): 'kick' | 'ban' | 'whitelist' | null {
    return this.modalType;
  }

  public openKickModal(player: string): void {
    this.open = true;
    this.targetPlayer = player;
    this.modalType = 'kick';
  }

  public openBanModal(player: string): void {
    this.open = true;
    this.targetPlayer = player;
    this.modalType = 'ban';
  }

  public openWhitelistModal(player?: string): void {
    this.open = true;
    this.targetPlayer = player || null;
    this.modalType = 'whitelist';
  }

  public close(): void {
    this.open = false;
    this.targetPlayer = null;
    this.modalType = null;
  }
}

export class PlayersTabController {
  private onlineGridEl: HTMLElement | null = null;
  private bannedGridEl: HTMLElement | null = null;
  private whitelistGridEl: HTMLElement | null = null;

  private onlineEmptyEl: HTMLElement | null = null;
  private bannedEmptyEl: HTMLElement | null = null;
  private whitelistEmptyEl: HTMLElement | null = null;

  private onlinePaneEl: HTMLElement | null = null;
  private bannedPaneEl: HTMLElement | null = null;
  private whitelistPaneEl: HTMLElement | null = null;

  private countOnlineEl: HTMLElement | null = null;
  private countBannedEl: HTMLElement | null = null;
  private countWhitelistEl: HTMLElement | null = null;
  private navBadgeEl: HTMLElement | null = null;
  private playerStatOnlineEl: HTMLElement | null = null;
  private playerStatCapacityEl: HTMLElement | null = null;
  private playerStatPingEl: HTMLElement | null = null;
  private playerStatPingRangeEl: HTMLElement | null = null;
  private playerStatXuidEl: HTMLElement | null = null;
  private playerStatDeviceEl: HTMLElement | null = null;

  private whitelistToggle: HTMLInputElement | null = null;
  private whitelistStatusLabel: HTMLElement | null = null;

  private searchInput: HTMLInputElement | null = null;
  private openWhitelistModalBtn: HTMLElement | null = null;

  private currentSubtab: 'online' | 'banned' | 'whitelist' = 'online';
  private pollTimer: number | null = null;
  private modalMgr = new PlayerModalManager();

  // Static dialog elements
  private kickDialog: HTMLDialogElement | null = null;
  private kickPlayerNameEl: HTMLElement | null = null;
  private kickReasonInput: HTMLInputElement | null = null;
  private confirmKickBtn: HTMLElement | null = null;

  private banDialog: HTMLDialogElement | null = null;
  private banPlayerNameEl: HTMLElement | null = null;
  private banReasonInput: HTMLInputElement | null = null;
  private confirmBanBtn: HTMLElement | null = null;

  private whitelistDialog: HTMLDialogElement | null = null;
  private whitelistPlayerInput: HTMLInputElement | null = null;
  private confirmWhitelistAddBtn: HTMLElement | null = null;

  constructor() {
    this.queryElements();
    this.bindEvents();
    this.bindState();
  }

  private queryElements(): void {
    if (typeof document === 'undefined') return;

    this.onlineGridEl = document.getElementById('player-grid-online');
    this.bannedGridEl = document.getElementById('player-grid-banned');
    this.whitelistGridEl = document.getElementById('player-grid-whitelist');

    this.onlineEmptyEl = document.getElementById('player-empty-online');
    this.bannedEmptyEl = document.getElementById('player-empty-banned');
    this.whitelistEmptyEl = document.getElementById('player-empty-whitelist');

    this.onlinePaneEl = document.getElementById('player-pane-online');
    this.bannedPaneEl = document.getElementById('player-pane-banned');
    this.whitelistPaneEl = document.getElementById('player-pane-whitelist');

    this.countOnlineEl = document.getElementById('subtab-count-online');
    this.countBannedEl = document.getElementById('subtab-count-banned');
    this.countWhitelistEl = document.getElementById('subtab-count-whitelist');
    this.navBadgeEl = document.getElementById('nav-player-count-badge');
    this.playerStatOnlineEl = document.getElementById('player-stat-online');
    this.playerStatCapacityEl = document.getElementById('player-stat-capacity');
    this.playerStatPingEl = document.getElementById('player-stat-ping');
    this.playerStatPingRangeEl = document.getElementById('player-stat-ping-range');
    this.playerStatXuidEl = document.getElementById('player-stat-xuid');
    this.playerStatDeviceEl = document.getElementById('player-stat-device');

    this.whitelistToggle = document.getElementById('whitelist-master-toggle') as HTMLInputElement;
    this.whitelistStatusLabel = document.getElementById('whitelist-status-label');

    this.searchInput = document.getElementById('player-search-input') as HTMLInputElement;
    this.openWhitelistModalBtn = document.getElementById('btn-open-whitelist-modal');

    // Modals
    this.kickDialog = document.getElementById('modal-kick') as HTMLDialogElement;
    this.kickPlayerNameEl = document.getElementById('modal-kick-player-name');
    this.kickReasonInput = document.getElementById('kick-reason-input') as HTMLInputElement;
    this.confirmKickBtn = document.getElementById('btn-confirm-kick');

    this.banDialog = document.getElementById('modal-ban') as HTMLDialogElement;
    this.banPlayerNameEl = document.getElementById('modal-ban-player-name');
    this.banReasonInput = document.getElementById('ban-reason-input') as HTMLInputElement;
    this.confirmBanBtn = document.getElementById('btn-confirm-ban');

    this.whitelistDialog = document.getElementById('modal-whitelist-add') as HTMLDialogElement;
    this.whitelistPlayerInput = document.getElementById('whitelist-player-input') as HTMLInputElement;
    this.confirmWhitelistAddBtn = document.getElementById('btn-confirm-whitelist-add');
  }

  private bindEvents(): void {
    if (typeof document === 'undefined') return;

    // Subtab switching
    document.querySelectorAll('.subtab-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const subtab = (e.currentTarget as HTMLElement).dataset.subtab as 'online' | 'banned' | 'whitelist';
        this.switchSubtab(subtab);
      });
    });

    // Whitelist Master Toggle
    if (this.whitelistToggle) {
      this.whitelistToggle.addEventListener('change', async () => {
        const turnOn = this.whitelistToggle!.checked;
        try {
          await api.manageWhitelist(turnOn ? 'on' : 'off');
          toast.success(`Server allowlist ${turnOn ? 'enabled' : 'disabled'}`);
          if (this.whitelistStatusLabel) {
            this.whitelistStatusLabel.textContent = turnOn ? 'ON' : 'OFF';
            this.whitelistStatusLabel.className = `badge ${turnOn ? 'badge-emerald' : 'badge-muted'}`;
          }
          await this.fetchPlayers(false);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Action failed';
          this.whitelistToggle!.checked = !turnOn; // Revert
          toast.error(`Failed to toggle whitelist: ${msg}`);
        }
      });
    }

    // Search input
    if (this.searchInput) {
      this.searchInput.addEventListener('input', () => {
        this.render(stateStore.getState().players);
      });
    }

    // Open Whitelist Modal button
    if (this.openWhitelistModalBtn) {
      this.openWhitelistModalBtn.addEventListener('click', () => {
        this.showAddWhitelistModal();
      });
    }

    // Confirm Kick button
    if (this.confirmKickBtn) {
      this.confirmKickBtn.addEventListener('click', () => this.handleConfirmKick());
    }

    // Confirm Ban button
    if (this.confirmBanBtn) {
      this.confirmBanBtn.addEventListener('click', () => this.handleConfirmBan());
    }

    // Confirm Whitelist Add button
    if (this.confirmWhitelistAddBtn) {
      this.confirmWhitelistAddBtn.addEventListener('click', () => this.handleConfirmWhitelistAdd());
    }
  }

  private bindState(): void {
    stateStore.subscribe('players', (players) => this.render(players));
    stateStore.subscribe('activeTab', (tab) => {
      if (tab === 'players') {
        this.startPolling();
        this.fetchPlayers(false);
      } else {
        this.stopPolling();
      }
    });
  }

  public startPolling(): void {
    this.stopPolling();
    if (typeof window !== 'undefined') {
      this.pollTimer = window.setInterval(() => {
        if (stateStore.getState().activeTab === 'players' && document.visibilityState === 'visible') {
          this.fetchPlayers(false);
        }
      }, 5000);
    }
  }

  public stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public async fetchPlayers(showToast: boolean = false): Promise<void> {
    try {
      const data = await api.getPlayers();
      stateStore.setPlayers(data);
      if (showToast) toast.success('Player list updated');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error';
      if (showToast) toast.error(`Failed to fetch players: ${msg}`);
    }
  }

  public switchSubtab(subtab: 'online' | 'banned' | 'whitelist'): void {
    this.currentSubtab = subtab;

    document.querySelectorAll('.subtab-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.subtab === subtab);
    });

    if (this.onlinePaneEl) this.onlinePaneEl.classList.toggle('hidden', subtab !== 'online');
    if (this.bannedPaneEl) this.bannedPaneEl.classList.toggle('hidden', subtab !== 'banned');
    if (this.whitelistPaneEl) this.whitelistPaneEl.classList.toggle('hidden', subtab !== 'whitelist');
  }

  public render(data: PlayersResponse): void {
    // 1. Update count badges
    const onlineCount = data.onlineCount ?? data.online?.length ?? 0;
    const bannedCount = data.banned ? data.banned.length : 0;
    const whitelistCount = data.whitelist ? data.whitelist.length : 0;

    if (this.countOnlineEl) this.countOnlineEl.textContent = String(onlineCount);
    if (this.countBannedEl) this.countBannedEl.textContent = String(bannedCount);
    if (this.countWhitelistEl) this.countWhitelistEl.textContent = String(whitelistCount);
    if (this.navBadgeEl) this.navBadgeEl.textContent = String(onlineCount);

    const onlinePlayers = data.online || [];
    const pings = onlinePlayers.map((player) => player.ping).filter((ping): ping is number => Number.isFinite(ping));
    const averagePing = pings.length ? Math.round(pings.reduce((sum, ping) => sum + ping, 0) / pings.length) : null;
    const xuidCoverage = onlinePlayers.length ? Math.round((onlinePlayers.filter((player) => player.xuid).length / onlinePlayers.length) * 100) : 0;
    const deviceCoverage = onlinePlayers.length ? Math.round((onlinePlayers.filter((player) => player.device).length / onlinePlayers.length) * 100) : 0;
    if (this.playerStatOnlineEl) this.playerStatOnlineEl.textContent = String(onlineCount);
    if (this.playerStatCapacityEl) this.playerStatCapacityEl.textContent = `of ${data.maxPlayers ?? '--'} slots`;
    if (this.playerStatPingEl) this.playerStatPingEl.textContent = averagePing === null ? '--' : `${averagePing} ms`;
    if (this.playerStatPingRangeEl) this.playerStatPingRangeEl.textContent = pings.length
      ? `${Math.min(...pings)}–${Math.max(...pings)} ms observed`
      : 'No latency samples';
    if (this.playerStatXuidEl) this.playerStatXuidEl.textContent = `${xuidCoverage}%`;
    if (this.playerStatDeviceEl) this.playerStatDeviceEl.textContent = `${deviceCoverage}%`;

    // 2. Whitelist Toggle
    if (this.whitelistToggle) {
      this.whitelistToggle.checked = !!data.whitelistEnabled;
    }
    if (this.whitelistStatusLabel) {
      const on = !!data.whitelistEnabled;
      this.whitelistStatusLabel.textContent = on ? 'ON' : 'OFF';
      this.whitelistStatusLabel.className = `badge ${on ? 'badge-emerald' : 'badge-muted'}`;
    }

    // 3. Render Online Players
    const query = this.searchInput ? this.searchInput.value : '';
    const filteredOnline = filterPlayersList(data.online || [], query);

    if (this.onlineGridEl && this.onlineEmptyEl) {
      if (filteredOnline.length === 0) {
        this.onlineGridEl.innerHTML = '';
        this.onlineEmptyEl.classList.remove('hidden');
        const emptyTitle = this.onlineEmptyEl.querySelector('.empty-title');
        const emptyDesc = this.onlineEmptyEl.querySelector('.empty-desc');
        if (emptyTitle) emptyTitle.textContent = onlineCount > 0 ? `${onlineCount} Player${onlineCount === 1 ? '' : 's'} Online` : 'No Players Online';
        if (emptyDesc) emptyDesc.textContent = onlineCount > 0
          ? 'Player names are unavailable because the Bedrock server RCON connection is offline.'
          : 'The server is waiting for Bedrock players to join.';
      } else {
        this.onlineEmptyEl.classList.add('hidden');
        this.onlineGridEl.innerHTML = filteredOnline.map((p) => `
          <div class="player-card glass-card" data-player="${escapeHtml(p.name)}">
            <div class="player-avatar">👤</div>
            <div class="player-details">
              <div class="player-name">${escapeHtml(p.name)}</div>
              ${p.xuid ? `<div class="player-xuid">XUID: ${escapeHtml(p.xuid)}</div>` : ''}
              <div class="player-metrics">
                <span class="player-metric">Latency: <strong>${p.ping !== undefined ? `${p.ping} ms` : 'not reported'}</strong></span>
                <span class="player-metric">Device: <strong>${p.device ? escapeHtml(p.device) : 'not reported'}</strong></span>
                ${p.deviceModel ? `<span class="player-metric">Model: <strong>${escapeHtml(p.deviceModel)}</strong></span>` : ''}
                ${p.inputMode ? `<span class="player-metric">Input: <strong>${escapeHtml(p.inputMode)}</strong></span>` : ''}
              </div>
            </div>
            <div class="player-actions">
              <button class="btn btn-gold btn-xs action-kick" data-player="${escapeHtml(p.name)}" title="Kick Player">Kick</button>
              <button class="btn btn-danger btn-xs action-ban" data-player="${escapeHtml(p.name)}" title="Ban Player">Ban</button>
              <button class="btn btn-emerald btn-xs action-whitelist" data-player="${escapeHtml(p.name)}" title="Add to Allowlist">+ Allow</button>
            </div>
          </div>
        `).join('');

        // Wire row button events
        this.onlineGridEl.querySelectorAll('.action-kick').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const player = (e.currentTarget as HTMLElement).dataset.player!;
            this.showKickModal(player);
          });
        });

        this.onlineGridEl.querySelectorAll('.action-ban').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const player = (e.currentTarget as HTMLElement).dataset.player!;
            this.showBanModal(player);
          });
        });

        this.onlineGridEl.querySelectorAll('.action-whitelist').forEach((btn) => {
          btn.addEventListener('click', async (e) => {
            const player = (e.currentTarget as HTMLElement).dataset.player!;
            await this.quickAddWhitelist(player);
          });
        });
      }
    }

    // 4. Render Banned Players
    const bannedList = data.banned || [];
    const filteredBanned = query ? bannedList.filter((n) => n.toLowerCase().includes(query.toLowerCase())) : bannedList;

    if (this.bannedGridEl && this.bannedEmptyEl) {
      if (filteredBanned.length === 0) {
        this.bannedGridEl.innerHTML = '';
        this.bannedEmptyEl.classList.remove('hidden');
      } else {
        this.bannedEmptyEl.classList.add('hidden');
        this.bannedGridEl.innerHTML = filteredBanned.map((name) => `
          <div class="player-card glass-card" data-player="${escapeHtml(name)}">
            <div class="player-avatar redstone-avatar">🚫</div>
            <div class="player-details">
              <div class="player-name">${escapeHtml(name)}</div>
              <div class="badge badge-redstone">BANNED</div>
            </div>
            <div class="player-actions">
              <button class="btn btn-emerald btn-xs action-unban" data-player="${escapeHtml(name)}">Unban</button>
            </div>
          </div>
        `).join('');

        this.bannedGridEl.querySelectorAll('.action-unban').forEach((btn) => {
          btn.addEventListener('click', async (e) => {
            const player = (e.currentTarget as HTMLElement).dataset.player!;
            await this.handleUnban(player);
          });
        });
      }
    }

    // 5. Render Whitelist Players
    const whitelistList = data.whitelist || [];
    const filteredWhitelist = query ? whitelistList.filter((n) => n.toLowerCase().includes(query.toLowerCase())) : whitelistList;

    if (this.whitelistGridEl && this.whitelistEmptyEl) {
      if (filteredWhitelist.length === 0) {
        this.whitelistGridEl.innerHTML = '';
        this.whitelistEmptyEl.classList.remove('hidden');
      } else {
        this.whitelistEmptyEl.classList.add('hidden');
        this.whitelistGridEl.innerHTML = filteredWhitelist.map((name) => `
          <div class="player-card glass-card" data-player="${escapeHtml(name)}">
            <div class="player-avatar emerald-avatar">📜</div>
            <div class="player-details">
              <div class="player-name">${escapeHtml(name)}</div>
              <div class="badge badge-emerald">ALLOWLISTED</div>
            </div>
            <div class="player-actions">
              <button class="btn btn-outline-danger btn-xs action-whitelist-remove" data-player="${escapeHtml(name)}">Remove</button>
            </div>
          </div>
        `).join('');

        this.whitelistGridEl.querySelectorAll('.action-whitelist-remove').forEach((btn) => {
          btn.addEventListener('click', async (e) => {
            const player = (e.currentTarget as HTMLElement).dataset.player!;
            await this.handleRemoveWhitelist(player);
          });
        });
      }
    }
  }

  // --- Modal Workflows ---

  public showKickModal(player: string): void {
    this.modalMgr.openKickModal(player);
    if (this.kickPlayerNameEl) this.kickPlayerNameEl.textContent = player;
    if (this.kickReasonInput) this.kickReasonInput.value = 'Kicked by administrator';
    if (this.kickDialog && typeof this.kickDialog.showModal === 'function') {
      this.kickDialog.showModal();
    }
  }

  private async handleConfirmKick(): Promise<void> {
    const player = this.modalMgr.getTargetPlayer();
    if (!player) return;

    const reason = this.kickReasonInput ? this.kickReasonInput.value.trim() : undefined;
    try {
      if (this.confirmKickBtn) (this.confirmKickBtn as HTMLButtonElement).disabled = true;
      const res = await api.kickPlayer(player, reason);
      toast.success(res.message || `Kicked ${player}`);
      if (this.kickDialog && typeof this.kickDialog.close === 'function') {
        this.kickDialog.close();
      }
      this.modalMgr.close();
      await this.fetchPlayers(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to kick';
      toast.error(`Kick failed: ${msg}`);
    } finally {
      if (this.confirmKickBtn) (this.confirmKickBtn as HTMLButtonElement).disabled = false;
    }
  }

  public showBanModal(player: string): void {
    this.modalMgr.openBanModal(player);
    if (this.banPlayerNameEl) this.banPlayerNameEl.textContent = player;
    if (this.banReasonInput) this.banReasonInput.value = 'Banned by administrator';
    if (this.banDialog && typeof this.banDialog.showModal === 'function') {
      this.banDialog.showModal();
    }
  }

  private async handleConfirmBan(): Promise<void> {
    const player = this.modalMgr.getTargetPlayer();
    if (!player) return;

    const reason = this.banReasonInput ? this.banReasonInput.value.trim() : undefined;
    try {
      if (this.confirmBanBtn) (this.confirmBanBtn as HTMLButtonElement).disabled = true;
      const res = await api.banPlayer(player, reason);
      toast.success(res.message || `Banned ${player}`);
      if (this.banDialog && typeof this.banDialog.close === 'function') {
        this.banDialog.close();
      }
      this.modalMgr.close();
      await this.fetchPlayers(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to ban';
      toast.error(`Ban failed: ${msg}`);
    } finally {
      if (this.confirmBanBtn) (this.confirmBanBtn as HTMLButtonElement).disabled = false;
    }
  }

  public async handleUnban(player: string): Promise<void> {
    const confirmed = await modal.confirm({
      title: `Unban Player: ${player}`,
      message: `Are you sure you want to lift the ban on ${player}?`,
      confirmText: 'Unban Player',
      danger: false,
    });

    if (confirmed) {
      try {
        const res = await api.unbanPlayer(player);
        toast.success(res.message || `Unbanned ${player}`);
        await this.fetchPlayers(false);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to unban';
        toast.error(`Unban failed: ${msg}`);
      }
    }
  }

  public showAddWhitelistModal(): void {
    if (this.whitelistPlayerInput) this.whitelistPlayerInput.value = '';
    if (this.whitelistDialog && typeof this.whitelistDialog.showModal === 'function') {
      this.whitelistDialog.showModal();
      setTimeout(() => this.whitelistPlayerInput?.focus(), 50);
    }
  }

  private async handleConfirmWhitelistAdd(): Promise<void> {
    const player = this.whitelistPlayerInput ? this.whitelistPlayerInput.value.trim() : '';
    if (!player) {
      toast.warn('Please enter a player gamertag');
      return;
    }

    try {
      if (this.confirmWhitelistAddBtn) (this.confirmWhitelistAddBtn as HTMLButtonElement).disabled = true;
      const res = await api.manageWhitelist('add', player);
      toast.success(res.message || `Added ${player} to allowlist`);
      if (this.whitelistDialog && typeof this.whitelistDialog.close === 'function') {
        this.whitelistDialog.close();
      }
      await this.fetchPlayers(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to add to whitelist';
      toast.error(`Whitelist add failed: ${msg}`);
    } finally {
      if (this.confirmWhitelistAddBtn) (this.confirmWhitelistAddBtn as HTMLButtonElement).disabled = false;
    }
  }

  public async quickAddWhitelist(player: string): Promise<void> {
    try {
      const res = await api.manageWhitelist('add', player);
      toast.success(res.message || `Added ${player} to allowlist`);
      await this.fetchPlayers(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to add to allowlist';
      toast.error(`Whitelist failed: ${msg}`);
    }
  }

  public async handleRemoveWhitelist(player: string): Promise<void> {
    const confirmed = await modal.confirm({
      title: `Remove from Allowlist: ${player}`,
      message: `Are you sure you want to remove ${player} from the server allowlist?`,
      confirmText: 'Remove',
      danger: true,
    });

    if (confirmed) {
      try {
        const res = await api.manageWhitelist('remove', player);
        toast.success(res.message || `Removed ${player} from allowlist`);
        await this.fetchPlayers(false);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to remove';
        toast.error(`Remove failed: ${msg}`);
      }
    }
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

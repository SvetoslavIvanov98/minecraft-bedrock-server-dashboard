// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — SPA APPLICATION BOOTSTRAPPER
// ==========================================================================

import { stateStore } from './state.js';
import { api } from './api.js';
import { wsClient } from './websocket-client.js';
import { OverviewTabController } from './overview-tab.js';
import { PlayersTabController } from './players-tab.js';
import { ConsoleTabController } from './console-tab.js';
import { SettingsTabController } from './settings-tab.js';
import { TabId } from './types.js';

export class App {
  private overviewTab!: OverviewTabController;
  private playersTab!: PlayersTabController;
  private consoleTab!: ConsoleTabController;
  private settingsTab!: SettingsTabController;
  private globalPollInterval: number | null = null;

  public init(): void {
    // 1. Initialize Tab Controllers
    this.overviewTab = new OverviewTabController();
    this.playersTab = new PlayersTabController();
    this.consoleTab = new ConsoleTabController();
    this.settingsTab = new SettingsTabController();

    // 2. Setup SPA Hash Routing
    this.setupRouting();

    // 3. Setup Global Keyboard Shortcuts
    this.setupShortcuts();

    // 4. Connect WebSocket & Initial Data Fetch
    this.startServices();
  }

  private setupRouting(): void {
    if (typeof window === 'undefined') return;

    // Attach click listeners to all tab buttons
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tab = (e.currentTarget as HTMLElement).dataset.tab as TabId;
        if (tab) {
          window.location.hash = `#${tab}`;
        }
      });
    });

    const handleHash = () => {
      const rawHash = window.location.hash.replace(/^#/, '').toLowerCase();
      const validTabs: TabId[] = ['overview', 'players', 'console', 'settings'];
      const targetTab: TabId = validTabs.includes(rawHash as TabId) ? (rawHash as TabId) : 'overview';

      // Check unsaved settings changes guard
      if (stateStore.getState().activeTab === 'settings' && targetTab !== 'settings') {
        const { isDirty } = stateStore.getState().settings;
        if (isDirty) {
          const leave = confirm('You have unsaved changes in server settings. Leave anyway?');
          if (!leave) {
            window.location.hash = '#settings';
            return;
          }
        }
      }

      this.switchTab(targetTab);
    };

    window.addEventListener('hashchange', handleHash);
    // Initial Route
    handleHash();

    // Browser close / reload guard for unsaved settings
    window.addEventListener('beforeunload', (e) => {
      if (stateStore.getState().settings.isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  public switchTab(tabId: TabId): void {
    stateStore.setActiveTab(tabId);

    if (typeof document === 'undefined') return;

    // Update Navigation UI
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const target = (btn as HTMLElement).dataset.tab;
      btn.classList.toggle('active', target === tabId);
      btn.setAttribute('aria-selected', target === tabId ? 'true' : 'false');
    });

    // Update Active Tab Content Pane
    document.querySelectorAll('.tab-view').forEach((view) => {
      view.classList.toggle('active', view.id === `view-${tabId}`);
    });
  }

  private setupShortcuts(): void {
    if (typeof window === 'undefined') return;

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      // Focus Console input on '/'
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        window.location.hash = '#console';
        setTimeout(() => {
          document.getElementById('terminal-command-input')?.focus();
        }, 100);
      }
    });
  }

  private startServices(): void {
    // 1. Connect WebSocket
    wsClient.connect();

    // 2. Initial Server Status Fetch
    this.fetchGlobalStatus();

    // 3. Heartbeat Poller (every 5 seconds)
    if (typeof window !== 'undefined') {
      this.globalPollInterval = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          this.fetchGlobalStatus();
        }
      }, 5000);
    }
  }

  private async fetchGlobalStatus(): Promise<void> {
    try {
      const status = await api.getStatus();
      stateStore.setServerStatus(status);
    } catch {
      // Background poll failure suppressed
    }
  }
}

// Bootstrap on DOM Ready
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      const app = new App();
      app.init();
    });
  } else {
    const app = new App();
    app.init();
  }
}

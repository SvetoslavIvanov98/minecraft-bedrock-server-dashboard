// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — LIVE TERMINAL & CONSOLE CONTROLLER
// ==========================================================================

import { stateStore } from './state.js';
import { wsClient } from './websocket-client.js';
import { api } from './api.js';
import { toast } from './ui/toast.js';
import { ConsoleLogEntry } from './types.js';
import { CommandHistory, minecraftCodesToHtml, ansiToHtml } from './terminal-parser.js';

export class ConsoleTabController {
  private logContainerEl: HTMLElement | null = null;
  private commandForm: HTMLFormElement | null = null;
  private commandInput: HTMLInputElement | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private autoscrollToggle: HTMLInputElement | null = null;
  private clearBtn: HTMLElement | null = null;
  private copyBtn: HTMLElement | null = null;
  private scrollBottomBtn: HTMLElement | null = null;
  private connectionLabelEl: HTMLElement | null = null;

  private history = new CommandHistory(100);
  private isUserScrolledUp: boolean = false;
  private isSubmitting: boolean = false;

  constructor() {
    this.queryElements();
    this.bindEvents();
    this.bindState();
  }

  private queryElements(): void {
    if (typeof document === 'undefined') return;

    this.logContainerEl = document.getElementById('terminal-log-container');
    this.commandForm = document.getElementById('terminal-command-form') as HTMLFormElement;
    this.commandInput = document.getElementById('terminal-command-input') as HTMLInputElement;
    this.sendBtn = document.getElementById('btn-terminal-send') as HTMLButtonElement;
    this.autoscrollToggle = document.getElementById('terminal-autoscroll-toggle') as HTMLInputElement;
    this.clearBtn = document.getElementById('btn-terminal-clear');
    this.copyBtn = document.getElementById('btn-terminal-copy');
    this.scrollBottomBtn = document.getElementById('terminal-scroll-bottom');
    this.connectionLabelEl = document.getElementById('terminal-connection-label');
  }

  private bindEvents(): void {
    if (typeof document === 'undefined') return;

    // Command submission via Form submit
    if (this.commandForm) {
      this.commandForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handleSendCommand();
      });
    }

    // Keyboard arrow history navigation
    if (this.commandInput) {
      this.commandInput.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          const prev = this.history.navigateUp();
          if (prev) this.commandInput!.value = prev;
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          const next = this.history.navigateDown();
          this.commandInput!.value = next;
        } else if (e.key === 'Escape') {
          this.commandInput!.value = '';
          this.history.reset();
        }
      });
    }

    // Clear logs button
    if (this.clearBtn) {
      this.clearBtn.addEventListener('click', () => {
        wsClient.sendClear();
        stateStore.clearConsoleLogs();
        toast.info('Console logs cleared');
      });
    }

    // Copy logs button
    if (this.copyBtn) {
      this.copyBtn.addEventListener('click', () => this.handleCopyLogs());
    }

    // Autoscroll toggle
    if (this.autoscrollToggle) {
      this.autoscrollToggle.addEventListener('change', () => {
        stateStore.setConsoleAutoScroll(this.autoscrollToggle!.checked);
        if (this.autoscrollToggle!.checked) {
          this.scrollToBottom(true);
        }
      });
    }

    // Scroll Detection
    if (this.logContainerEl) {
      this.logContainerEl.addEventListener('scroll', () => {
        const threshold = 40;
        const atBottom =
          this.logContainerEl!.scrollHeight - this.logContainerEl!.scrollTop - this.logContainerEl!.clientHeight <=
          threshold;
        this.isUserScrolledUp = !atBottom;
        if (this.scrollBottomBtn) {
          this.scrollBottomBtn.classList.toggle('hidden', atBottom);
        }
      });
    }

    // Floating Jump to Bottom button
    if (this.scrollBottomBtn) {
      this.scrollBottomBtn.addEventListener('click', () => {
        this.scrollToBottom(true);
      });
    }
  }

  private bindState(): void {
    stateStore.subscribe('consoleLogs', () => this.renderLogs());
    stateStore.subscribe('wsStatus', (status) => {
      if (this.connectionLabelEl) {
        if (status === 'connected') {
          this.connectionLabelEl.textContent = 'BDS RCON STREAM [LIVE]';
        } else if (status === 'reconnecting') {
          this.connectionLabelEl.textContent = 'BDS RCON STREAM [RECONNECTING...]';
        } else {
          this.connectionLabelEl.textContent = 'BDS RCON STREAM [DISCONNECTED]';
        }
      }
    });

    stateStore.subscribe('activeTab', (tab) => {
      if (tab === 'console') {
        if (stateStore.getState().consoleLogs.length === 0) {
          this.hydrateInitialLogs();
        }
        setTimeout(() => this.scrollToBottom(false), 50);
      }
    });
  }

  public async hydrateInitialLogs(): Promise<void> {
    try {
      const res = await api.getConsoleLogs(100);
      if (res && Array.isArray(res.logs) && res.logs.length > 0) {
        stateStore.setConsoleLogs(res.logs);
      }
    } catch {
      // Ignored if WS stream already populated
    }
  }

  public renderLogs(): void {
    if (!this.logContainerEl || typeof document === 'undefined') return;

    const { consoleLogs, consoleFilterLevel, consoleSearchQuery } = stateStore.getState();
    const query = consoleSearchQuery.toLowerCase().trim();

    const filtered = consoleLogs.filter((entry) => {
      const matchesLevel = consoleFilterLevel === 'ALL' || entry.level === consoleFilterLevel;
      const matchesSearch =
        !query ||
        entry.message.toLowerCase().includes(query) ||
        (entry.raw && entry.raw.toLowerCase().includes(query));
      return matchesLevel && matchesSearch;
    });

    this.logContainerEl.innerHTML = '';
    const fragment = document.createDocumentFragment();

    filtered.forEach((entry) => {
      const lineEl = document.createElement('div');
      lineEl.className = `log-line log-${entry.level.toLowerCase()}`;

      const time = new Date(entry.timestamp).toLocaleTimeString();
      let formattedMsg = entry.message;
      if (formattedMsg.includes('§')) {
        formattedMsg = minecraftCodesToHtml(formattedMsg);
      } else if (formattedMsg.includes('\u001b[')) {
        formattedMsg = ansiToHtml(formattedMsg);
      } else {
        formattedMsg = escapeHtml(formattedMsg);
      }

      lineEl.innerHTML = `
        <span class="log-time">[${time}]</span>
        <span class="log-level-badge badge-${entry.level.toLowerCase()}">${entry.level}</span>
        <span class="log-message">${formattedMsg}</span>
      `;
      fragment.appendChild(lineEl);
    });

    this.logContainerEl.appendChild(fragment);

    const autoScroll = this.autoscrollToggle ? this.autoscrollToggle.checked : true;
    if (autoScroll && !this.isUserScrolledUp) {
      this.scrollToBottom(false);
    }
  }

  private async handleSendCommand(): Promise<void> {
    if (!this.commandInput) return;
    const rawCmd = this.commandInput.value.trim();
    if (!rawCmd || this.isSubmitting) return;

    this.isSubmitting = true;
    if (this.sendBtn) this.sendBtn.disabled = true;

    // Push into history
    this.history.push(rawCmd);
    this.commandInput.value = '';

    try {
      if (wsClient.isConnected()) {
        await wsClient.sendCommand(rawCmd);
      } else {
        // Fallback to REST API
        toast.info('WebSocket disconnected. Executing command via REST API fallback.');
        const result = await api.executeConsoleCommand(rawCmd);
        if (result && result.output) {
          stateStore.addConsoleLog({
            id: `cmd_${Date.now()}`,
            timestamp: Date.now(),
            level: 'COMMAND',
            message: result.output,
            raw: result.output,
          });
        }
      }
      this.scrollToBottom(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Command execution failed';
      toast.error(`Command failed: ${msg}`);
    } finally {
      this.isSubmitting = false;
      if (this.sendBtn) this.sendBtn.disabled = false;
      this.commandInput.focus();
    }
  }

  private handleCopyLogs(): void {
    const { consoleLogs } = stateStore.getState();
    const text = consoleLogs
      .map((l) => `[${new Date(l.timestamp).toLocaleTimeString()}] [${l.level}] ${l.message}`)
      .join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => toast.success('Logs copied to clipboard'))
        .catch(() => toast.error('Failed to copy logs to clipboard'));
    } else {
      toast.info('Clipboard access unavailable');
    }
  }

  public scrollToBottom(smooth: boolean = false): void {
    if (!this.logContainerEl) return;
    this.logContainerEl.scrollTo({
      top: this.logContainerEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    this.isUserScrolledUp = false;
    if (this.scrollBottomBtn) {
      this.scrollBottomBtn.classList.add('hidden');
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

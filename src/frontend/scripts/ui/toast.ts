// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — TOAST NOTIFICATIONS MANAGER
// ==========================================================================

import { ToastOptions, ToastType } from '../types.js';

export class ToastManager {
  private container: HTMLElement | null = null;
  private toastCount: number = 0;

  constructor() {
    this.ensureContainer();
  }

  private ensureContainer(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    let el = document.getElementById('toast-container');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast-container';
      el.className = 'toast-stack';
      el.setAttribute('aria-live', 'polite');
      el.setAttribute('aria-atomic', 'true');
      document.body.appendChild(el);
    }
    this.container = el;
    return el;
  }

  public show(options: ToastOptions): void {
    const container = this.ensureContainer();
    if (!container || typeof document === 'undefined') return;

    const { type, title, message, durationMs = 4000 } = options;
    const id = options.id || `toast_${++this.toastCount}`;

    const toastEl = document.createElement('div');
    toastEl.id = id;
    toastEl.className = `toast toast-${type} glass-card`;

    const iconMap: Record<ToastType, string> = {
      success: '✅',
      error: '❌',
      warning: '⚠️',
      info: 'ℹ️',
    };

    toastEl.innerHTML = `
      <div class="toast-icon">${iconMap[type]}</div>
      <div class="toast-content">
        <div class="toast-title">${escapeHtml(title)}</div>
        <div class="toast-message">${escapeHtml(message)}</div>
      </div>
      <button class="toast-close" aria-label="Close">&times;</button>
    `;

    container.appendChild(toastEl);

    let timer = window.setTimeout(() => this.dismiss(toastEl), durationMs);

    // Pause dismissal on hover
    toastEl.addEventListener('mouseenter', () => clearTimeout(timer));
    toastEl.addEventListener('mouseleave', () => {
      timer = window.setTimeout(() => this.dismiss(toastEl), 2000);
    });

    const closeBtn = toastEl.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        clearTimeout(timer);
        this.dismiss(toastEl);
      });
    }
  }

  public dismiss(toastEl: HTMLElement): void {
    if (!toastEl) return;
    toastEl.classList.add('toast-leave');
    setTimeout(() => {
      if (toastEl.parentElement) {
        toastEl.parentElement.removeChild(toastEl);
      }
    }, 300);
  }

  public success(message: string, title: string = 'Success'): void {
    this.show({ type: 'success', title, message });
  }

  public error(message: string, title: string = 'Error'): void {
    this.show({ type: 'error', title, message, durationMs: 6000 });
  }

  public warn(message: string, title: string = 'Warning'): void {
    this.show({ type: 'warning', title, message });
  }

  public info(message: string, title: string = 'Information'): void {
    this.show({ type: 'info', title, message });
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

export const toast = new ToastManager();

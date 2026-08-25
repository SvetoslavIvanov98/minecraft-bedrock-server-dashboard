// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — ACCESSIBLE MODAL CONTROLLER
// ==========================================================================

import { ModalOptions } from '../types.js';

export class ModalManager {
  private activeModal: HTMLElement | null = null;

  constructor() {
    this.bindStaticDialogs();
  }

  /**
   * Automatically wires close buttons on any static `<dialog>` elements declared in HTML.
   */
  public bindStaticDialogs(): void {
    if (typeof document === 'undefined') return;

    document.querySelectorAll('button[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const targetId = (e.currentTarget as HTMLElement).dataset.closeModal;
        if (targetId) {
          this.closeDialogById(targetId);
        }
      });
    });

    // Close when clicking on dialog backdrop
    document.querySelectorAll('dialog.modal-dialog').forEach((dialog) => {
      dialog.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target === dialog && (dialog as HTMLDialogElement).close) {
          (dialog as HTMLDialogElement).close();
        }
      });
    });
  }

  public openDialogById(id: string): void {
    if (typeof document === 'undefined') return;
    const dialog = document.getElementById(id) as HTMLDialogElement;
    if (dialog && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
  }

  public closeDialogById(id: string): void {
    if (typeof document === 'undefined') return;
    const dialog = document.getElementById(id) as HTMLDialogElement;
    if (dialog && typeof dialog.close === 'function') {
      dialog.close();
    }
  }

  /**
   * Dynamically renders and displays a custom modal overlay.
   */
  public show(options: ModalOptions): void {
    this.close(); // Close any currently open modal

    if (typeof document === 'undefined') return;

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop fade-in';

    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog glass-card';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    dialog.innerHTML = `
      <div class="modal-content">
        <div class="modal-header">
          <h3 class="modal-title">${options.title}</h3>
          <button class="modal-close-btn" aria-label="Close dialog">&times;</button>
        </div>
        <div class="modal-body">
          ${options.bodyHtml}
        </div>
        <div class="modal-footer"></div>
      </div>
    `;

    const footer = dialog.querySelector('.modal-footer') as HTMLElement;
    options.buttons.forEach((btnConfig) => {
      const btn = document.createElement('button');
      btn.className = btnConfig.className || 'btn btn-secondary';
      btn.textContent = btnConfig.label;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const shouldClose = await btnConfig.onClick(dialog);
        btn.disabled = false;
        if (shouldClose !== false) {
          this.close();
        }
      });
      footer.appendChild(btn);
    });

    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    this.activeModal = backdrop;

    // Close handlers
    const closeBtn = dialog.querySelector('.modal-close-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => this.close());
    }

    if (options.closeOnBackdropClick !== false) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) this.close();
      });
    }

    // Escape Key Listener
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.close();
        window.removeEventListener('keydown', onKeyDown);
      }
    };
    window.addEventListener('keydown', onKeyDown);
  }

  public close(): void {
    if (this.activeModal && this.activeModal.parentElement) {
      this.activeModal.classList.add('fade-out');
      const modalRef = this.activeModal;
      setTimeout(() => {
        if (modalRef.parentElement) {
          modalRef.parentElement.removeChild(modalRef);
        }
      }, 200);
      this.activeModal = null;
    }
  }

  public async confirm(options: {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
  }): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.show({
        title: options.title,
        bodyHtml: `<p>${options.message}</p>`,
        buttons: [
          {
            label: options.cancelText || 'Cancel',
            className: 'btn btn-glass',
            onClick: () => {
              resolve(false);
              return true;
            },
          },
          {
            label: options.confirmText || 'Confirm',
            className: options.danger ? 'btn btn-danger' : 'btn btn-emerald',
            onClick: () => {
              resolve(true);
              return true;
            },
          },
        ],
      });
    });
  }

  public async prompt(options: {
    title: string;
    message: string;
    placeholder?: string;
    defaultValue?: string;
    confirmText?: string;
    validator?: (value: string) => string | null;
  }): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      const bodyHtml = `
        <p>${options.message}</p>
        <div class="form-group" style="margin-top: 1rem;">
          <input type="text" id="modal-prompt-input" class="input-text input-glass" placeholder="${options.placeholder || ''}" value="${options.defaultValue || ''}" />
          <div id="modal-prompt-error" class="setting-error-text hidden"></div>
        </div>
      `;

      this.show({
        title: options.title,
        bodyHtml,
        buttons: [
          {
            label: 'Cancel',
            className: 'btn btn-glass',
            onClick: () => {
              resolve(null);
              return true;
            },
          },
          {
            label: options.confirmText || 'Submit',
            className: 'btn btn-emerald',
            onClick: () => {
              const input = document.getElementById('modal-prompt-input') as HTMLInputElement;
              const errorDiv = document.getElementById('modal-prompt-error') as HTMLElement;
              const val = input ? input.value : '';

              if (options.validator) {
                const error = options.validator(val);
                if (error) {
                  if (errorDiv) {
                    errorDiv.textContent = error;
                    errorDiv.classList.remove('hidden');
                  }
                  return false;
                }
              }
              resolve(val);
              return true;
            },
          },
        ],
      });

      // Auto-focus input
      setTimeout(() => {
        const input = document.getElementById('modal-prompt-input');
        input?.focus();
      }, 50);
    });
  }
}

export const modal = new ModalManager();

// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — SETTINGS TAB CONTROLLER
// ==========================================================================

import { stateStore } from './state.js';
import { api } from './api.js';
import { toast } from './ui/toast.js';
import { modal } from './ui/modal.js';
import { filePicker } from './file-picker.js';
import {
  parsePropertiesToDict,
  serializeDictToProperties,
  validateClientProperty,
  validateAllClientProperties,
  isPropertiesDirty,
} from './properties-sync.js';
import { BEDROCK_PROPERTIES_SCHEMA, PropertyDefinition, SetPropertiesPathResponse } from './types.js';

export class SettingsTabController {
  private visualPaneEl: HTMLElement | null = null;
  private rawPaneEl: HTMLElement | null = null;
  private visualForm: HTMLFormElement | null = null;
  private rawTextarea: HTMLTextAreaElement | null = null;

  private modeBtnVisual: HTMLElement | null = null;
  private modeBtnRaw: HTMLElement | null = null;

  private floatingBar: HTMLElement | null = null;
  private saveBtn: HTMLButtonElement | null = null;
  private resetBtn: HTMLButtonElement | null = null;
  private navUnsavedDot: HTMLElement | null = null;

  private currentPathDisplayEl: HTMLElement | null = null;
  private pathStatusBadgeEl: HTMLElement | null = null;
  private browseBtn: HTMLButtonElement | null = null;
  private allowlistBrowseBtn: HTMLButtonElement | null = null;
  private allowlistPathDisplayEl: HTMLElement | null = null;
  private allowlistStatusBadgeEl: HTMLElement | null = null;

  private currentMode: 'visual' | 'raw' = 'visual';

  constructor() {
    this.queryElements();
    this.bindEvents();
    this.bindState();
  }

  private queryElements(): void {
    if (typeof document === 'undefined') return;

    this.visualPaneEl = document.getElementById('settings-pane-visual');
    this.rawPaneEl = document.getElementById('settings-pane-raw');
    this.visualForm = document.getElementById('settings-visual-form') as HTMLFormElement;
    this.rawTextarea = document.getElementById('raw-properties-textarea') as HTMLTextAreaElement;

    this.modeBtnVisual = document.getElementById('btn-mode-visual');
    this.modeBtnRaw = document.getElementById('btn-mode-raw');

    this.floatingBar = document.getElementById('settings-floating-bar');
    this.saveBtn = document.getElementById('btn-settings-save') as HTMLButtonElement;
    this.resetBtn = document.getElementById('btn-settings-reset') as HTMLButtonElement;
    this.navUnsavedDot = document.getElementById('nav-settings-unsaved-dot');

    this.currentPathDisplayEl = document.getElementById('settings-current-path-display') ||
      document.getElementById('settings-active-path-label');
    this.pathStatusBadgeEl = document.getElementById('settings-path-status-badge');
    this.browseBtn = document.getElementById('btn-open-file-picker') as HTMLButtonElement;
    this.allowlistBrowseBtn = document.getElementById('btn-open-allowlist-picker') as HTMLButtonElement;
    this.allowlistPathDisplayEl = document.getElementById('settings-allowlist-path-display');
    this.allowlistStatusBadgeEl = document.getElementById('settings-allowlist-status-badge');
  }

  private bindEvents(): void {
    if (typeof document === 'undefined') return;

    // Mode Switcher
    if (this.modeBtnVisual) {
      this.modeBtnVisual.addEventListener('click', () => this.switchMode('visual'));
    }
    if (this.modeBtnRaw) {
      this.modeBtnRaw.addEventListener('click', () => this.switchMode('raw'));
    }

    // Raw Textarea Input Sync
    if (this.rawTextarea) {
      this.rawTextarea.addEventListener('input', () => {
        const raw = this.rawTextarea!.value;
        stateStore.updateRawSettings(raw);
      });
    }

    // Save & Discard Actions
    if (this.saveBtn) {
      this.saveBtn.addEventListener('click', () => this.handleSave());
    }
    if (this.resetBtn) {
      this.resetBtn.addEventListener('click', () => this.handleDiscard());
    }

    // File Picker Buttons
    if (this.browseBtn) {
      this.browseBtn.addEventListener('click', () => this.handleOpenFilePicker());
    }
    if (this.allowlistBrowseBtn) {
      this.allowlistBrowseBtn.addEventListener('click', () => this.handleOpenAllowlistPicker());
    }

    // Visual Form Inputs
    if (this.visualForm) {
      this.visualForm.querySelectorAll('input, select').forEach((input) => {
        input.addEventListener('input', (e) => {
          const target = e.target as HTMLInputElement | HTMLSelectElement;
          const key = target.name || target.id.replace(/^prop-/, '');
          let val = target.value;
          if (target.type === 'checkbox') {
            val = (target as HTMLInputElement).checked ? 'true' : 'false';
          }
          this.handleVisualFieldChange(key, val);
        });
      });
    }
  }

  private bindState(): void {
    stateStore.subscribe('settings', (settings) => {
      // Update Unsaved UI state
      if (this.floatingBar) {
        this.floatingBar.classList.toggle('hidden', !settings.isDirty);
      }
      if (this.navUnsavedDot) {
        this.navUnsavedDot.classList.toggle('hidden', !settings.isDirty);
      }
      if (this.saveBtn) {
        const hasErrors = Object.keys(settings.validationErrors).length > 0;
        this.saveBtn.disabled = !settings.isDirty || hasErrors;
      }
      if (this.currentPathDisplayEl && (settings.hostPath || settings.currentPath)) {
        this.currentPathDisplayEl.textContent = settings.hostPath || settings.currentPath || 'server.properties';
      }
    });

    stateStore.subscribe('activeTab', (tab) => {
      if (tab === 'settings') {
        const { properties } = stateStore.getState().settings;
        if (Object.keys(properties).length === 0) {
          this.loadSettings();
        } else {
          this.loadCurrentPath();
        }
      }
    });
  }

  public async loadSettings(): Promise<void> {
    try {
      const res = await api.getSettings();
      stateStore.setSettingsLoaded(res.properties, res.raw);
      if (this.rawTextarea) {
        this.rawTextarea.value = res.raw;
      }
      this.populateVisualForm(res.properties);
      await this.loadCurrentPath();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Load failed';
      toast.error(`Failed to load server.properties: ${msg}`);
    }
  }

  public async loadCurrentPath(): Promise<void> {
    try {
      const pathInfo = await api.getCurrentPropertiesPath();
      if (this.currentPathDisplayEl) {
        this.currentPathDisplayEl.textContent = pathInfo.hostPath || pathInfo.currentPath;
        this.currentPathDisplayEl.title = `Active File: ${pathInfo.currentPath}`;
      }
      if (this.pathStatusBadgeEl) {
        this.pathStatusBadgeEl.className = pathInfo.exists
          ? 'badge badge-emerald'
          : 'badge badge-redstone';
        this.pathStatusBadgeEl.textContent = pathInfo.exists ? 'Active' : 'Missing';
      }
    } catch {
      // Background load suppressed
    }
  }

  public handleOpenAllowlistPicker(): void {
    filePicker.open({
      acceptExtensions: ['.json'],
      onSelect: async (selectedPath: string, hostPath: string) => {
        try {
          const res = await api.setAllowlistPath(selectedPath);
          if (this.allowlistPathDisplayEl) {
            this.allowlistPathDisplayEl.textContent = res.hostPath || hostPath || selectedPath;
            this.allowlistPathDisplayEl.title = `Active File: ${res.path}`;
          }
          if (this.allowlistStatusBadgeEl) {
            this.allowlistStatusBadgeEl.className = 'badge badge-emerald';
            this.allowlistStatusBadgeEl.textContent = 'Active';
          }
          toast.success(`Allowlist file set to ${res.hostPath || hostPath}`);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Failed to set allowlist path';
          toast.error(msg);
        }
      },
    });
  }

  public handleOpenFilePicker(): void {
    const { isDirty } = stateStore.getState().settings;
    if (isDirty) {
      const discard = confirm('You have unsaved changes in the current properties. Opening another file will discard them. Continue?');
      if (!discard) return;
    }

    filePicker.open({
      initialPath: stateStore.getState().settings.currentPath,
      onSelect: async (selectedPath: string, hostPath: string) => {
        await this.handlePropertiesSwitched(selectedPath, hostPath);
      },
    });
  }

  public async handlePropertiesSwitched(selectedPath: string, hostPath?: string): Promise<void> {
    try {
      // When selected via filePicker, backend setPropertiesPath was already called or we fetch fresh settings
      const settingsRes = await api.getSettings();
      stateStore.setSettingsLoaded(settingsRes.properties, settingsRes.raw, selectedPath, hostPath);

      if (this.currentPathDisplayEl) {
        this.currentPathDisplayEl.textContent = hostPath || selectedPath;
        this.currentPathDisplayEl.title = `Active File: ${selectedPath}`;
      }

      if (this.rawTextarea) {
        this.rawTextarea.value = settingsRes.raw;
      }

      this.populateVisualForm(settingsRes.properties);
      if (this.pathStatusBadgeEl) {
        this.pathStatusBadgeEl.className = 'badge badge-emerald';
        this.pathStatusBadgeEl.textContent = 'Active';
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Switch failed';
      toast.error(`Failed to refresh after path switch: ${msg}`);
    }
  }

  public switchMode(mode: 'visual' | 'raw'): void {
    if (this.currentMode === mode) return;

    if (mode === 'raw') {
      // Synchronize form dictionary to raw textarea
      const props = stateStore.getState().settings.properties;
      const originalRaw = stateStore.getState().settings.raw || stateStore.getState().settings.originalRaw;
      const updatedRaw = serializeDictToProperties(props, originalRaw);
      if (this.rawTextarea) {
        this.rawTextarea.value = updatedRaw;
      }
      stateStore.updateRawSettings(updatedRaw);

      if (this.visualPaneEl) this.visualPaneEl.classList.add('hidden');
      if (this.rawPaneEl) this.rawPaneEl.classList.remove('hidden');
    } else {
      // Synchronize raw textarea to visual form dictionary
      const raw = this.rawTextarea ? this.rawTextarea.value : '';
      const parsed = parsePropertiesToDict(raw);
      for (const [k, v] of Object.entries(parsed)) {
        stateStore.updateSettingKey(k, v);
      }
      this.populateVisualForm(parsed);

      if (this.rawPaneEl) this.rawPaneEl.classList.add('hidden');
      if (this.visualPaneEl) this.visualPaneEl.classList.remove('hidden');
    }

    this.currentMode = mode;
    if (this.modeBtnVisual) this.modeBtnVisual.classList.toggle('active', mode === 'visual');
    if (this.modeBtnRaw) this.modeBtnRaw.classList.toggle('active', mode === 'raw');
  }

  public populateVisualForm(props: Record<string, string>): void {
    if (!this.visualForm) return;

    for (const [key, def] of Object.entries(BEDROCK_PROPERTIES_SCHEMA)) {
      const el = this.visualForm.querySelector(`[name="${key}"]`) as HTMLInputElement | HTMLSelectElement | null;
      if (!el) continue;

      const val = props[key] !== undefined ? props[key] : def.defaultValue;
      if (el.type === 'checkbox') {
        (el as HTMLInputElement).checked = val === 'true';
      } else {
        el.value = val;
      }
    }
  }

  private handleVisualFieldChange(key: string, value: string): void {
    const valResult = validateClientProperty(key, value);
    const errors = { ...stateStore.getState().settings.validationErrors };

    if (!valResult.valid && valResult.error) {
      errors[key] = valResult.error;
    } else {
      delete errors[key];
    }

    stateStore.setSettingsValidationErrors(errors);
    stateStore.updateSettingKey(key, value);

    // Apply error highlight to element
    if (this.visualForm) {
      const el = this.visualForm.querySelector(`[name="${key}"]`);
      if (el) {
        el.classList.toggle('has-error', !valResult.valid);
      }
    }
  }

  public async handleSave(): Promise<void> {
    const { properties, raw, isDirty } = stateStore.getState().settings;
    if (!isDirty) return;

    try {
      if (this.saveBtn) {
        this.saveBtn.disabled = true;
        this.saveBtn.textContent = 'Saving...';
      }

      let res;
      if (this.currentMode === 'visual') {
        const valAll = validateAllClientProperties(properties);
        if (!valAll.valid) {
          toast.error('Cannot save: please fix validation errors in the form.');
          return;
        }
        res = await api.saveSettings({ properties });
      } else {
        res = await api.saveSettings({ raw });
      }

      if (res && res.properties && res.raw) {
        stateStore.setSettingsLoaded(res.properties, res.raw);
        if (this.rawTextarea) this.rawTextarea.value = res.raw;
        this.populateVisualForm(res.properties);
      }
      toast.success('Server configuration saved successfully');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Save failed';
      toast.error(`Failed to save settings: ${msg}`);
    } finally {
      if (this.saveBtn) {
        this.saveBtn.textContent = 'Save Changes';
        this.saveBtn.disabled = !stateStore.getState().settings.isDirty;
      }
    }
  }

  public handleDiscard(): void {
    const { originalProperties, originalRaw } = stateStore.getState().settings;
    stateStore.setSettingsLoaded(originalProperties, originalRaw);
    if (this.rawTextarea) {
      this.rawTextarea.value = originalRaw;
    }
    this.populateVisualForm(originalProperties);
    toast.info('Settings changes discarded');
  }
}


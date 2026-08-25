// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — VISUAL FILE PICKER CONTROLLER
// ==========================================================================

import { api, ApiClient, ApiError } from './api.js';
import { toast } from './ui/toast.js';
import {
  FsEntry,
  FsDirectoryListing,
  BreadcrumbSegment,
  FilePickerOptions,
  SetPropertiesPathResponse,
} from './types.js';

// ==========================================================================
// 1. Pure Helper Functions (100% Deterministic & Unit Testable)
// ==========================================================================

/**
 * Escapes unsafe HTML characters to prevent XSS.
 */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Parses current path, hostPath, and drives into an array of breadcrumb segments.
 * Supports Windows absolute paths (e.g. C:\Minecraft\BDS) and POSIX paths (e.g. /etc/bedrock).
 */
export function parseBreadcrumbs(
  currentPath: string,
  hostPath: string,
  _drives: string[] = []
): BreadcrumbSegment[] {
  if (!currentPath && !hostPath) return [];

  const displayPath = hostPath || currentPath;
  const isWindows = /^[a-zA-Z]:[\\/]/.test(displayPath);
  const segments: BreadcrumbSegment[] = [];

  if (isWindows) {
    const driveLetter = displayPath.substring(0, 2).toUpperCase();
    const normalized = displayPath.replace(/\//g, '\\');
    const parts = normalized.split('\\').filter(Boolean);

    let accumulated = `${driveLetter}\\`;
    segments.push({
      name: driveLetter,
      path: accumulated,
      isDrive: true,
      isCurrent: parts.length === 1,
    });

    for (let i = 1; i < parts.length; i++) {
      accumulated = `${accumulated}${parts[i]}\\`.replace(/\\+$/, '\\');
      const isCurrent = i === parts.length - 1;
      segments.push({
        name: parts[i],
        path: isCurrent && !displayPath.endsWith('\\') ? accumulated.replace(/\\$/, '') : accumulated,
        isDrive: false,
        isCurrent,
      });
    }
  } else {
    // POSIX or container path
    const parts = displayPath.split('/').filter(Boolean);
    let accumulated = '';

    segments.push({
      name: '/',
      path: '/',
      isDrive: true,
      isCurrent: parts.length === 0,
    });

    for (let i = 0; i < parts.length; i++) {
      accumulated += `/${parts[i]}`;
      const isCurrent = i === parts.length - 1;
      segments.push({
        name: parts[i],
        path: accumulated,
        isDrive: false,
        isCurrent,
      });
    }
  }

  return segments;
}

/**
 * Filters directory entries by query string (case-insensitive name match).
 */
export function filterDirectoryEntries(entries: FsEntry[], query: string): FsEntry[] {
  if (!query || !query.trim()) return [...entries];
  const q = query.toLowerCase().trim();
  return entries.filter((entry) => entry.name.toLowerCase().includes(q));
}

/**
 * Sorts directory entries:
 * 1. Folders first (alphabetically)
 * 2. .properties files second (alphabetically)
 * 3. Other files third (alphabetically)
 */
export function sortDirectoryEntries(entries: FsEntry[]): FsEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;
    if (a.isPropertiesFile && !b.isPropertiesFile) return -1;
    if (!a.isPropertiesFile && b.isPropertiesFile) return 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

/**
 * Formats file size in bytes into human-readable string (B, KB, MB, GB).
 */
export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/**
 * Formats epoch millisecond timestamp into a localized readable date/time string.
 */
export function formatModifiedDate(ms: number): string {
  if (!ms || ms <= 0) return '—';
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ==========================================================================
// 2. In-Memory Directory Cache with TTL
// ==========================================================================

export interface CacheEntry {
  listing: FsDirectoryListing;
  timestamp: number;
}

export class DirectoryCache {
  private cache: Map<string, CacheEntry> = new Map();
  private ttlMs: number;

  constructor(ttlMs: number = 30000) {
    this.ttlMs = ttlMs;
  }

  public get(path: string): FsDirectoryListing | null {
    const entry = this.cache.get(path);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > this.ttlMs) {
      this.cache.delete(path);
      return null;
    }
    return entry.listing;
  }

  public set(path: string, listing: FsDirectoryListing): void {
    this.cache.set(path, { listing, timestamp: Date.now() });
  }

  public has(path: string): boolean {
    return this.get(path) !== null;
  }

  public delete(path: string): void {
    this.cache.delete(path);
  }

  public clear(): void {
    this.cache.clear();
  }
}

// ==========================================================================
// 3. FilePickerController Class
// ==========================================================================

export interface FilePickerControllerOptions {
  onSelect?: ((selectedPath: string, hostPath: string) => Promise<void> | void) | ((response: SetPropertiesPathResponse) => void);
  apiClient?: ApiClient;
  cacheTtlMs?: number;
}

export class FilePickerController {
  private api: ApiClient;
  private cache: DirectoryCache;
  private onSelectCallback: ((selectedPath: string, hostPath: string) => Promise<void> | void) | null = null;

  // DOM Elements
  private dialogEl: HTMLDialogElement | null = null;
  private listEl: HTMLElement | null = null;
  private breadcrumbsEl: HTMLElement | null = null;
  private drivesBarEl: HTMLElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private searchClearBtn: HTMLButtonElement | null = null;
  private loadingEl: HTMLElement | null = null;
  private errorEl: HTMLElement | null = null;
  private errorMsgEl: HTMLElement | null = null;
  private emptyEl: HTMLElement | null = null;
  private selectedPathDisplayEl: HTMLElement | null = null;
  private selectedBadgeEl: HTMLElement | null = null;
  private confirmBtn: HTMLButtonElement | null = null;
  private btnUp: HTMLButtonElement | null = null;
  private btnRefresh: HTMLButtonElement | null = null;
  private btnErrorBack: HTMLButtonElement | null = null;

  // State
  private isOpen: boolean = false;
  private currentPath: string = '';
  private currentHostPath: string = '';
  private parentPath: string | null = null;
  private drives: string[] = [];
  private rawEntries: FsEntry[] = [];
  private filteredEntries: FsEntry[] = [];
  private selectedEntry: FsEntry | null = null;
  private selectedIndex: number = -1;
  private searchQuery: string = '';
  private isLoading: boolean = false;
  private acceptExtensions: string[] = ['.properties'];

  constructor(options: FilePickerControllerOptions = {}) {
    this.api = options.apiClient ?? api;
    this.cache = new DirectoryCache(options.cacheTtlMs ?? 30000);
    if (options.onSelect) {
      this.onSelectCallback = options.onSelect as (selectedPath: string, hostPath: string) => Promise<void> | void;
    }

    this.queryElements();
    this.bindEvents();
  }

  public queryElements(): void {
    if (typeof document === 'undefined') return;

    this.dialogEl = (document.getElementById('modal-file-picker') ||
      document.getElementById('file-picker-modal')) as HTMLDialogElement;
    this.listEl = document.getElementById('file-picker-list');
    this.breadcrumbsEl = document.getElementById('file-picker-breadcrumbs');
    this.drivesBarEl = document.getElementById('file-picker-drives-bar') ||
      document.getElementById('file-picker-drives');
    this.searchInputEl = (document.getElementById('file-picker-search-input') ||
      document.getElementById('file-picker-search')) as HTMLInputElement;
    this.searchClearBtn = document.getElementById('file-picker-search-clear') as HTMLButtonElement;
    this.loadingEl = document.getElementById('file-picker-loading');
    this.errorEl = document.getElementById('file-picker-error') ||
      document.getElementById('file-picker-error-banner');
    this.errorMsgEl = document.getElementById('file-picker-error-msg') || this.errorEl;
    this.emptyEl = document.getElementById('file-picker-empty');
    this.selectedPathDisplayEl = document.getElementById('file-picker-selected-path-display') ||
      document.getElementById('file-picker-selected-path');
    this.selectedBadgeEl = document.getElementById('file-picker-selection-badge');
    this.confirmBtn = (document.getElementById('file-picker-btn-confirm') ||
      document.getElementById('btn-file-picker-select') ||
      document.getElementById('btn-apply-file-selection')) as HTMLButtonElement;
    this.btnUp = (document.getElementById('file-picker-btn-up') ||
      document.getElementById('btn-file-picker-up')) as HTMLButtonElement;
    this.btnRefresh = (document.getElementById('file-picker-btn-refresh') ||
      document.getElementById('btn-file-picker-refresh')) as HTMLButtonElement;
    this.btnErrorBack = document.getElementById('file-picker-btn-error-back') as HTMLButtonElement;
  }

  public bindEvents(): void {
    if (typeof document === 'undefined') return;

    // Navigation buttons
    this.btnUp?.addEventListener('click', () => this.navigateUp());
    this.btnRefresh?.addEventListener('click', () => this.refresh());
    this.btnErrorBack?.addEventListener('click', () => this.navigateUp());

    // Search filter
    this.searchInputEl?.addEventListener('input', (e) => {
      this.handleSearch((e.target as HTMLInputElement).value);
    });
    this.searchClearBtn?.addEventListener('click', () => {
      if (this.searchInputEl) {
        this.searchInputEl.value = '';
        this.handleSearch('');
        this.searchInputEl.focus();
      }
    });

    // Confirm button
    this.confirmBtn?.addEventListener('click', () => this.confirmSelection());

    // Keyboard navigation
    if (this.listEl) {
      this.listEl.addEventListener('keydown', (e) => this.handleListKeyDown(e));
    }
    if (this.dialogEl) {
      this.dialogEl.addEventListener('keydown', (e) => this.handleDialogKeyDown(e));
      this.dialogEl.addEventListener('close', () => {
        this.isOpen = false;
        this.clearSelection();
      });
    }
  }

  // --- Public Lifecycle ---

  public async open(optionsOrPath?: FilePickerOptions | string): Promise<void> {
    // Re-query elements in case DOM wasn't ready when singleton was constructed
    if (!this.dialogEl) {
      this.queryElements();
      this.bindEvents();
    }

    this.isOpen = true;
    if (typeof optionsOrPath === 'object' && optionsOrPath !== null) {
      if (optionsOrPath.onSelect) {
        this.onSelectCallback = optionsOrPath.onSelect;
      }
      if (optionsOrPath.acceptExtensions && optionsOrPath.acceptExtensions.length > 0) {
        this.acceptExtensions = optionsOrPath.acceptExtensions.map(e => e.toLowerCase());
      } else {
        this.acceptExtensions = ['.properties']; // reset to default each open
      }
    } else {
      this.acceptExtensions = ['.properties'];
    }

    this.clearSelection();
    if (this.searchInputEl) this.searchInputEl.value = '';
    this.searchQuery = '';

    if (this.dialogEl && typeof this.dialogEl.showModal === 'function') {
      this.dialogEl.showModal();
    }

    let initialTarget: string | undefined;
    if (typeof optionsOrPath === 'string') {
      initialTarget = optionsOrPath;
    } else if (typeof optionsOrPath === 'object' && optionsOrPath?.initialPath) {
      initialTarget = optionsOrPath.initialPath;
    } else if (!this.currentPath) {
      try {
        const pathInfo = await this.api.getCurrentPropertiesPath();
        initialTarget = pathInfo.currentPath;
      } catch {
        initialTarget = undefined;
      }
    }

    await this.navigateTo(initialTarget);
  }

  public close(): void {
    this.isOpen = false;
    this.clearSelection();
    // Re-query in case the element wasn't in DOM when the singleton was constructed
    const dialog = this.dialogEl ?? (
      typeof document !== 'undefined'
        ? (document.getElementById('modal-file-picker') as HTMLDialogElement | null)
        : null
    );
    if (dialog && typeof dialog.close === 'function') {
      this.dialogEl = dialog; // cache for next time
      dialog.close();
    }
  }

  public async navigateTo(targetPath?: string, forceRefresh: boolean = false): Promise<void> {
    this.setLoading(true);
    this.hideError();

    // Check cache
    if (!forceRefresh && targetPath) {
      const cached = this.cache.get(targetPath);
      if (cached) {
        this.applyListing(cached);
        this.setLoading(false);
        return;
      }
    }

    try {
      const data: FsDirectoryListing = await this.api.listFs(targetPath);
      this.cache.set(data.currentPath, data);
      if (data.hostPath) {
        this.cache.set(data.hostPath, data);
      }
      this.applyListing(data);
    } catch (err: unknown) {
      this.handleNavigationError(err, targetPath);
    } finally {
      this.setLoading(false);
    }
  }

  public async navigate(targetPath?: string): Promise<void> {
    return this.navigateTo(targetPath);
  }

  public async navigateUp(): Promise<void> {
    if (this.parentPath) {
      await this.navigateTo(this.parentPath);
    }
  }

  public async refresh(): Promise<void> {
    await this.navigateTo(this.currentPath, true);
  }

  private applyListing(data: FsDirectoryListing): void {
    this.currentPath = data.currentPath;
    this.currentHostPath = data.hostPath;
    this.parentPath = data.parentPath;
    this.drives = data.drives || [];
    this.rawEntries = data.entries || [];

    this.renderDrives();
    this.renderBreadcrumbs();
    this.applyFilterAndRender();

    if (this.btnUp) {
      this.btnUp.disabled = !this.parentPath || data.isRoot;
    }
  }

  private handleNavigationError(err: unknown, targetPath?: string): void {
    const errorMsg = err instanceof Error ? err.message : 'Failed to list directory';
    const status = err instanceof ApiError ? err.status : 0;
    const code = err instanceof ApiError ? err.code : '';

    if (status === 403 || code === 'EACCES' || code === 'EPERM') {
      this.showError(`Access Denied: You do not have permission to open '${targetPath || 'this directory'}'`);
    } else if (status === 404 || code === 'ENOENT') {
      this.showError(`Directory not found: '${targetPath || 'requested path'}'`);
    } else {
      this.showError(`Error (${status || 'Unknown'}): ${errorMsg}`);
    }
  }

  // --- Rendering Methods ---

  private renderDrives(): void {
    if (!this.drivesBarEl) return;
    this.drivesBarEl.innerHTML = '';

    if (this.drives.length <= 1 && this.drives[0] === '/') {
      const drivesSection = this.drivesBarEl.closest('.file-picker-drives-section');
      if (drivesSection) drivesSection.classList.add('hidden');
      return;
    }

    const drivesSection = this.drivesBarEl.closest('.file-picker-drives-section');
    if (drivesSection) drivesSection.classList.remove('hidden');

    this.drives.forEach((drive) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-drive drive-pill';
      btn.setAttribute('data-drive', drive);

      const isCurrentDrive =
        (this.currentHostPath && this.currentHostPath.toUpperCase().startsWith(drive.toUpperCase())) ||
        (this.currentPath && this.currentPath.toUpperCase().includes(`/HOST/${drive.replace(':', '').toUpperCase()}`));

      if (isCurrentDrive) btn.classList.add('active');

      btn.innerHTML = `<span class="drive-icon drive-pill-icon">💾</span> <span class="drive-name">${escapeHtml(drive)}</span>`;
      btn.addEventListener('click', () => {
        const driveTarget = drive.endsWith('\\') || drive.endsWith('/') ? drive : `${drive}\\`;
        this.navigateTo(driveTarget);
      });
      this.drivesBarEl!.appendChild(btn);
    });
  }

  private renderBreadcrumbs(): void {
    if (!this.breadcrumbsEl) return;
    this.breadcrumbsEl.innerHTML = '';

    const segments = parseBreadcrumbs(this.currentPath, this.currentHostPath, this.drives);

    segments.forEach((seg, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = 'breadcrumb-sep breadcrumb-separator';
        sep.textContent = '›';
        this.breadcrumbsEl!.appendChild(sep);
      }

      if (seg.isCurrent) {
        const current = document.createElement('span');
        current.className = 'breadcrumb-current font-mono';
        current.textContent = seg.name;
        this.breadcrumbsEl!.appendChild(current);
      } else {
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'breadcrumb-item breadcrumb-crumb font-mono';
        link.textContent = seg.name;
        link.title = seg.path;
        link.addEventListener('click', () => {
          this.navigateTo(seg.path);
        });
        this.breadcrumbsEl!.appendChild(link);
      }
    });
  }

  public handleSearch(query: string): void {
    this.searchQuery = query.trim();
    if (this.searchClearBtn) {
      this.searchClearBtn.classList.toggle('hidden', !this.searchQuery);
    }
    this.applyFilterAndRender();
  }

  private applyFilterAndRender(): void {
    const sorted = sortDirectoryEntries(this.rawEntries);
    this.filteredEntries = filterDirectoryEntries(sorted, this.searchQuery);
    this.renderList();
  }

  private renderList(): void {
    if (!this.listEl) return;
    this.listEl.innerHTML = '';

    if (this.filteredEntries.length === 0) {
      if (this.emptyEl) {
        this.emptyEl.classList.remove('hidden');
        const emptyTextEl = this.emptyEl.querySelector('.empty-text') || this.emptyEl.querySelector('p');
        if (emptyTextEl) {
          emptyTextEl.textContent = this.searchQuery
            ? 'No matching files or folders found.'
            : 'This folder is empty.';
        }
      }
      return;
    }
    if (this.emptyEl) this.emptyEl.classList.add('hidden');

    this.filteredEntries.forEach((entry, idx) => {
      const itemEl = document.createElement('li');
      itemEl.id = `file-item-${idx}`;
      itemEl.className = 'file-picker-item file-picker-row file-item';
      itemEl.setAttribute('role', 'option');
      itemEl.setAttribute('aria-selected', 'false');
      itemEl.setAttribute('tabindex', '-1');

      if (entry.isDirectory) {
        itemEl.classList.add('item-folder', 'item-directory');
      } else if (entry.isPropertiesFile) {
        itemEl.classList.add('item-properties-file');
      } else {
        itemEl.classList.add('item-file', 'item-other-file');
      }

      if (!entry.accessible) {
        itemEl.classList.add('item-restricted', 'item-inaccessible');
        itemEl.setAttribute('aria-disabled', 'true');
      }

      if (this.selectedEntry && this.selectedEntry.path === entry.path) {
        itemEl.classList.add('selected');
        itemEl.setAttribute('aria-selected', 'true');
      }

      // Icon determination
      let icon = '📄';
      if (entry.isDirectory) {
        icon = entry.accessible ? '📁' : '🔒';
      } else if (entry.isPropertiesFile) {
        icon = '⚙️';
      }

      // Size & Date formatting
      const sizeText = entry.isFile && entry.size !== undefined ? formatFileSize(entry.size) : '—';
      const dateText = formatModifiedDate(entry.modifiedAt);

      // Badges
      let badgeHtml = '';
      if (entry.isPropertiesFile) {
        badgeHtml = '<span class="badge badge-emerald badge-xs badge-properties">PROPERTIES</span>';
      } else if (!entry.accessible) {
        badgeHtml = '<span class="badge badge-redstone badge-xs badge-inaccessible">LOCKED</span>';
      }

      itemEl.innerHTML = `
        <div class="item-main file-item-name-cell">
          <span class="item-icon file-item-icon">${icon}</span>
          <span class="item-name file-item-label font-mono truncate" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</span>
          ${badgeHtml}
        </div>
        <div class="item-meta file-item-meta-cell">
          <span class="item-size font-mono cell-size">${sizeText}</span>
          <span class="item-date font-mono cell-date">${dateText}</span>
        </div>
      `;

      itemEl.addEventListener('click', () => this.handleItemClick(entry, idx));
      itemEl.addEventListener('dblclick', () => this.handleItemDoubleClick(entry));

      this.listEl!.appendChild(itemEl);
    });
  }

  private handleItemClick(entry: FsEntry, index: number): void {
    if (!entry.accessible) {
      toast.warn(`Cannot access ${entry.name}: Permission restricted.`);
      return;
    }

    this.selectIndex(index);
  }

  private async handleItemDoubleClick(entry: FsEntry): Promise<void> {
    if (!entry.accessible) {
      toast.warn(`Cannot open ${entry.name}: Permission restricted.`);
      return;
    }

    if (entry.isDirectory) {
      await this.navigateTo(entry.path);
    } else if (this.isAcceptedFile(entry)) {
      this.selectedEntry = entry;
      await this.confirmSelection();
    }
  }

  public selectIndex(index: number): void {
    if (index < 0 || index >= this.filteredEntries.length) return;

    this.selectedIndex = index;
    this.selectedEntry = this.filteredEntries[index];

    // Update list DOM selection
    const items = this.listEl?.querySelectorAll('.file-picker-item, .file-item, .file-picker-row');
    items?.forEach((el, idx) => {
      const isSel = idx === index;
      el.classList.toggle('selected', isSel);
      el.setAttribute('aria-selected', isSel ? 'true' : 'false');
      if (isSel) {
        this.listEl?.setAttribute('aria-activedescendant', el.id);
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
      }
    });

    // Update footer selection display
    if (this.selectedPathDisplayEl) {
      const targetDisplay = this.selectedEntry.hostPath || this.selectedEntry.path;
      this.selectedPathDisplayEl.textContent = targetDisplay;
      this.selectedPathDisplayEl.title = targetDisplay;
    }

    if (this.selectedBadgeEl) {
      if (this.selectedEntry.isDirectory) {
        this.selectedBadgeEl.className = 'badge badge-amethyst badge-xs';
        this.selectedBadgeEl.textContent = 'Folder';
      } else if (this.isAcceptedFile(this.selectedEntry)) {
        this.selectedBadgeEl.className = 'badge badge-emerald badge-xs';
        const extLabel = this.acceptExtensions.join('/');
        this.selectedBadgeEl.textContent = `Valid ${extLabel}`;
      } else {
        this.selectedBadgeEl.className = 'badge badge-muted badge-xs';
        this.selectedBadgeEl.textContent = 'File';
      }
    }

    // Enable confirm button only if the selected file matches accepted extensions
    if (this.confirmBtn) {
      const isAccepted = this.isAcceptedFile(this.selectedEntry);
      this.confirmBtn.disabled = !isAccepted;
    }
  }

  /** Returns true if the file's extension is in the acceptExtensions list. */
  private isAcceptedFile(entry: FsEntry): boolean {
    if (entry.isDirectory) return false;
    const lower = entry.name.toLowerCase();
    return this.acceptExtensions.some(ext => lower.endsWith(ext));
  }

  public async confirmSelection(): Promise<void> {
    if (!this.selectedEntry || this.selectedEntry.isDirectory || !this.isAcceptedFile(this.selectedEntry)) {
      toast.warn(`Please select a valid ${this.acceptExtensions.join(' or ')} file.`);
      return;
    }

    const targetPath = this.selectedEntry.path;
    const hostPath = this.selectedEntry.hostPath;

    try {
      if (this.confirmBtn) {
        this.confirmBtn.disabled = true;
        this.confirmBtn.textContent = 'Applying...';
      }

      const res = await this.api.setPropertiesPath(targetPath);

      if (this.onSelectCallback) {
        await (this.onSelectCallback as any)(res.path, res.hostPath);
      }

      toast.success(`Loaded configuration from ${res.hostPath || hostPath || targetPath}`);
      this.close();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to switch properties path';
      this.showError(msg);
      toast.error(msg);
    } finally {
      if (this.confirmBtn) {
        this.confirmBtn.disabled = false;
        this.confirmBtn.innerHTML = '<span class="btn-icon">⚡</span><span class="btn-label">Select & Load Properties</span>';
      }
    }
  }

  private handleListKeyDown(e: KeyboardEvent): void {
    if (this.filteredEntries.length === 0) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.selectIndex(Math.min(this.selectedIndex + 1, this.filteredEntries.length - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.selectIndex(Math.max(this.selectedIndex - 1, 0));
        break;
      case 'Enter':
        e.preventDefault();
        if (this.selectedEntry) {
          this.handleItemDoubleClick(this.selectedEntry);
        }
        break;
      case 'Backspace':
        if (!this.searchInputEl || document.activeElement !== this.searchInputEl) {
          e.preventDefault();
          this.navigateUp();
        }
        break;
      case 'Home':
        e.preventDefault();
        this.selectIndex(0);
        break;
      case 'End':
        e.preventDefault();
        this.selectIndex(this.filteredEntries.length - 1);
        break;
    }
  }

  private handleDialogKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    }
  }

  private clearSelection(): void {
    this.selectedEntry = null;
    this.selectedIndex = -1;
    if (this.selectedPathDisplayEl) this.selectedPathDisplayEl.textContent = 'No file selected';
    if (this.selectedBadgeEl) {
      this.selectedBadgeEl.className = 'badge badge-muted badge-xs';
      this.selectedBadgeEl.textContent = 'None';
    }
    if (this.confirmBtn) this.confirmBtn.disabled = true;
    this.listEl?.querySelectorAll('.file-picker-item, .file-item, .file-picker-row').forEach((el) => {
      el.classList.remove('selected');
      el.setAttribute('aria-selected', 'false');
    });
  }

  private setLoading(loading: boolean): void {
    this.isLoading = loading;
    if (this.loadingEl) this.loadingEl.classList.toggle('hidden', !loading);
  }

  private showError(msg: string): void {
    if (this.errorEl) this.errorEl.classList.remove('hidden');
    if (this.errorMsgEl) this.errorMsgEl.textContent = msg;
    if (this.listEl) this.listEl.innerHTML = '';
  }

  private hideError(): void {
    if (this.errorEl) this.errorEl.classList.add('hidden');
  }
}

// Aliases and Singleton Export
export { FilePickerController as FilePickerModal };
export const filePicker = new FilePickerController();

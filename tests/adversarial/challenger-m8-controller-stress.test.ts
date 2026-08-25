import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FilePickerController,
  DirectoryCache,
  parseBreadcrumbs,
  filterDirectoryEntries,
  sortDirectoryEntries,
  formatFileSize,
  formatModifiedDate,
  escapeHtml,
} from '../../src/frontend/scripts/file-picker.js';
import { SettingsTabController } from '../../src/frontend/scripts/settings-tab.js';
import { stateStore } from '../../src/frontend/scripts/state.js';
import { api, ApiClient, ApiError } from '../../src/frontend/scripts/api.js';
import { toast } from '../../src/frontend/scripts/ui/toast.js';
import {
  FsEntry,
  FsDirectoryListing,
  SettingsResponse,
  SetPropertiesPathResponse,
  BEDROCK_PROPERTIES_SCHEMA,
} from '../../src/frontend/scripts/types.js';

// ============================================================================
// 1. ROBUST LIGHTWEIGHT DOM EMULATION FOR NODE VITEST ENVIRONMENT
// ============================================================================

class MockClassList {
  private classes: Set<string> = new Set();
  private element: MockElement;

  constructor(element: MockElement) {
    this.element = element;
    if (element.className) {
      element.className.split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c));
    }
  }

  add(...tokens: string[]): void {
    tokens.forEach((t) => this.classes.add(t));
    this.sync();
  }

  remove(...tokens: string[]): void {
    tokens.forEach((t) => this.classes.delete(t));
    this.sync();
  }

  toggle(token: string, force?: boolean): boolean {
    let result: boolean;
    if (force !== undefined) {
      if (force) this.classes.add(token);
      else this.classes.delete(token);
      result = force;
    } else {
      if (this.classes.has(token)) {
        this.classes.delete(token);
        result = false;
      } else {
        this.classes.add(token);
        result = true;
      }
    }
    this.sync();
    return result;
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }

  private sync(): void {
    this.element.className = Array.from(this.classes).join(' ');
  }
}

class MockElement {
  public tagName: string;
  public id: string = '';
  public _className: string = '';
  public classList: MockClassList;
  public attributes: Map<string, string> = new Map();
  public children: MockElement[] = [];
  public parentElement: MockElement | null = null;
  public eventListeners: Map<string, Array<(e: any) => void>> = new Map();

  // Form & input properties
  public value: string = '';
  public checked: boolean = false;
  public disabled: boolean = false;
  public type: string = 'text';
  public name: string = '';
  public title: string = '';
  private _innerHTML: string = '';
  private _textContent: string = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList(this);
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val || '';
    if (this.classList) {
      (this.classList as any).classes = new Set(this._className.split(/\s+/).filter(Boolean));
    }
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(val: string) {
    this._innerHTML = val;
    this._textContent = val.replace(/<[^>]*>/g, '');
    this.children = [];
  }

  get textContent(): string {
    return this._textContent;
  }

  set textContent(val: string) {
    this._textContent = val;
    this._innerHTML = val;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'name') this.name = value;
    if (name === 'type') this.type = value;
    if (name === 'title') this.title = value;
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name === 'name') return this.name || null;
    if (name === 'type') return this.type || null;
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  appendChild<T extends MockElement>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  removeChild<T extends MockElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }

  addEventListener(event: string, handler: (e: any) => void): void {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, []);
    }
    this.eventListeners.get(event)!.push(handler);
  }

  removeEventListener(event: string, handler: (e: any) => void): void {
    const listeners = this.eventListeners.get(event);
    if (listeners) {
      const idx = listeners.indexOf(handler);
      if (idx !== -1) listeners.splice(idx, 1);
    }
  }

  dispatchEvent(event: any): boolean {
    const listeners = this.eventListeners.get(event.type);
    if (listeners) {
      listeners.forEach((fn) => fn(event));
    }
    return true;
  }

  focus(): void {
    if (global.document) {
      (global.document as any).activeElement = this;
    }
  }

  scrollIntoView(_options?: any): void {
    // Mock implementation
  }

  showModal(): void {
    this.setAttribute('open', '');
  }

  close(): void {
    this.removeAttribute('open');
    this.dispatchEvent({ type: 'close' });
  }

  closest(selector: string): MockElement | null {
    let curr: MockElement | null = this;
    while (curr) {
      if (matchesSelector(curr, selector)) return curr;
      curr = curr.parentElement;
    }
    return null;
  }

  querySelector(selector: string): MockElement | null {
    for (const child of this.children) {
      if (matchesSelector(child, selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const walk = (el: MockElement) => {
      for (const child of el.children) {
        if (matchesSelector(child, selector)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

function matchesSelector(el: MockElement, sel: string): boolean {
  sel = sel.trim();
  if (sel.startsWith('#')) return el.id === sel.substring(1);
  if (sel.startsWith('.')) return el.classList.contains(sel.substring(1));
  if (sel.startsWith('[') && sel.endsWith(']')) {
    const inside = sel.slice(1, -1);
    if (inside.includes('=')) {
      const [k, v] = inside.split('=').map((s) => s.replace(/["']/g, '').trim());
      return el.getAttribute(k) === v;
    }
    return el.hasAttribute(inside);
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

class MockDocument {
  public body: MockElement = new MockElement('BODY');
  public activeElement: MockElement | null = null;
  private elementsById: Map<string, MockElement> = new Map();

  createElement(tag: string): MockElement {
    return new MockElement(tag);
  }

  getElementById(id: string): MockElement | null {
    return this.elementsById.get(id) ?? this.body.querySelector(`#${id}`);
  }

  querySelector(selector: string): MockElement | null {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.body.querySelectorAll(selector);
  }

  registerElement(id: string, el: MockElement): void {
    el.id = id;
    this.elementsById.set(id, el);
    this.body.appendChild(el);
  }

  clear(): void {
    this.elementsById.clear();
    this.body = new MockElement('BODY');
    this.activeElement = null;
  }
}

// Global DOM setup helper
function setupMockDomEnvironment(): MockDocument {
  const doc = new MockDocument();
  const confirmMock = vi.fn().mockReturnValue(true);
  (global as any).document = doc;
  (global as any).confirm = confirmMock;
  (global as any).window = {
    location: { hash: '' },
    confirm: confirmMock,
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  (global as any).HTMLElement = MockElement;
  (global as any).HTMLDialogElement = MockElement;
  (global as any).HTMLInputElement = MockElement;
  (global as any).HTMLButtonElement = MockElement;
  (global as any).HTMLTextAreaElement = MockElement;
  (global as any).HTMLSelectElement = MockElement;
  (global as any).HTMLFormElement = MockElement;
  return doc;
}

function buildFilePickerDomStructure(doc: MockDocument): {
  dialog: MockElement;
  list: MockElement;
  breadcrumbs: MockElement;
  drivesBar: MockElement;
  searchInput: MockElement;
  searchClearBtn: MockElement;
  loading: MockElement;
  error: MockElement;
  errorMsg: MockElement;
  empty: MockElement;
  selectedPathDisplay: MockElement;
  selectedBadge: MockElement;
  confirmBtn: MockElement;
  btnUp: MockElement;
  btnRefresh: MockElement;
  btnErrorBack: MockElement;
} {
  const dialog = doc.createElement('dialog');
  dialog.id = 'modal-file-picker';

  const drivesSection = doc.createElement('div');
  drivesSection.className = 'file-picker-drives-section';
  const drivesBar = doc.createElement('div');
  drivesBar.id = 'file-picker-drives-bar';
  drivesSection.appendChild(drivesBar);
  dialog.appendChild(drivesSection);

  const btnUp = doc.createElement('button');
  btnUp.id = 'file-picker-btn-up';
  dialog.appendChild(btnUp);

  const breadcrumbs = doc.createElement('nav');
  breadcrumbs.id = 'file-picker-breadcrumbs';
  dialog.appendChild(breadcrumbs);

  const btnRefresh = doc.createElement('button');
  btnRefresh.id = 'file-picker-btn-refresh';
  dialog.appendChild(btnRefresh);

  const searchInput = doc.createElement('input');
  searchInput.id = 'file-picker-search-input';
  dialog.appendChild(searchInput);

  const searchClearBtn = doc.createElement('button');
  searchClearBtn.id = 'file-picker-search-clear';
  dialog.appendChild(searchClearBtn);

  const loading = doc.createElement('div');
  loading.id = 'file-picker-loading';
  loading.classList.add('hidden');
  dialog.appendChild(loading);

  const error = doc.createElement('div');
  error.id = 'file-picker-error';
  error.classList.add('hidden');
  const errorMsg = doc.createElement('span');
  errorMsg.id = 'file-picker-error-msg';
  error.appendChild(errorMsg);
  const btnErrorBack = doc.createElement('button');
  btnErrorBack.id = 'file-picker-btn-error-back';
  error.appendChild(btnErrorBack);
  dialog.appendChild(error);

  const empty = doc.createElement('div');
  empty.id = 'file-picker-empty';
  empty.classList.add('hidden');
  const emptyText = doc.createElement('span');
  emptyText.className = 'empty-text';
  empty.appendChild(emptyText);
  dialog.appendChild(empty);

  const list = doc.createElement('ul');
  list.id = 'file-picker-list';
  dialog.appendChild(list);

  const selectedPathDisplay = doc.createElement('code');
  selectedPathDisplay.id = 'file-picker-selected-path-display';
  dialog.appendChild(selectedPathDisplay);

  const selectedBadge = doc.createElement('span');
  selectedBadge.id = 'file-picker-selection-badge';
  dialog.appendChild(selectedBadge);

  const confirmBtn = doc.createElement('button');
  confirmBtn.id = 'file-picker-btn-confirm';
  confirmBtn.disabled = true;
  dialog.appendChild(confirmBtn);

  doc.body.appendChild(dialog);
  doc.registerElement('modal-file-picker', dialog);
  doc.registerElement('file-picker-drives-bar', drivesBar);
  doc.registerElement('file-picker-btn-up', btnUp);
  doc.registerElement('file-picker-breadcrumbs', breadcrumbs);
  doc.registerElement('file-picker-btn-refresh', btnRefresh);
  doc.registerElement('file-picker-search-input', searchInput);
  doc.registerElement('file-picker-search-clear', searchClearBtn);
  doc.registerElement('file-picker-loading', loading);
  doc.registerElement('file-picker-error', error);
  doc.registerElement('file-picker-error-msg', errorMsg);
  doc.registerElement('file-picker-btn-error-back', btnErrorBack);
  doc.registerElement('file-picker-empty', empty);
  doc.registerElement('file-picker-list', list);
  doc.registerElement('file-picker-selected-path-display', selectedPathDisplay);
  doc.registerElement('file-picker-selection-badge', selectedBadge);
  doc.registerElement('file-picker-btn-confirm', confirmBtn);

  return {
    dialog,
    list,
    breadcrumbs,
    drivesBar,
    searchInput,
    searchClearBtn,
    loading,
    error,
    errorMsg,
    empty,
    selectedPathDisplay,
    selectedBadge,
    confirmBtn,
    btnUp,
    btnRefresh,
    btnErrorBack,
  };
}

function buildSettingsTabDomStructure(doc: MockDocument): {
  visualPane: MockElement;
  rawPane: MockElement;
  visualForm: MockElement;
  rawTextarea: MockElement;
  modeBtnVisual: MockElement;
  modeBtnRaw: MockElement;
  floatingBar: MockElement;
  saveBtn: MockElement;
  resetBtn: MockElement;
  navUnsavedDot: MockElement;
  currentPathDisplay: MockElement;
  pathStatusBadge: MockElement;
  browseBtn: MockElement;
} {
  const visualPane = doc.createElement('div');
  visualPane.id = 'settings-pane-visual';

  const visualForm = doc.createElement('form');
  visualForm.id = 'settings-visual-form';

  // Add schema inputs
  for (const [key, def] of Object.entries(BEDROCK_PROPERTIES_SCHEMA)) {
    if (def.type === 'boolean') {
      const input = doc.createElement('input');
      input.type = 'checkbox';
      input.name = key;
      input.id = `prop-${key}`;
      visualForm.appendChild(input);
    } else if (def.type === 'enum') {
      const select = doc.createElement('select');
      select.name = key;
      select.id = `prop-${key}`;
      visualForm.appendChild(select);
    } else {
      const input = doc.createElement('input');
      input.type = def.type === 'integer' || def.type === 'float' ? 'number' : 'text';
      input.name = key;
      input.id = `prop-${key}`;
      visualForm.appendChild(input);
    }
  }
  visualPane.appendChild(visualForm);
  doc.body.appendChild(visualPane);

  const rawPane = doc.createElement('div');
  rawPane.id = 'settings-pane-raw';
  rawPane.classList.add('hidden');
  const rawTextarea = doc.createElement('textarea');
  rawTextarea.id = 'raw-properties-textarea';
  rawPane.appendChild(rawTextarea);
  doc.body.appendChild(rawPane);

  const modeBtnVisual = doc.createElement('button');
  modeBtnVisual.id = 'btn-mode-visual';
  modeBtnVisual.classList.add('active');
  doc.body.appendChild(modeBtnVisual);

  const modeBtnRaw = doc.createElement('button');
  modeBtnRaw.id = 'btn-mode-raw';
  doc.body.appendChild(modeBtnRaw);

  const floatingBar = doc.createElement('div');
  floatingBar.id = 'settings-floating-bar';
  floatingBar.classList.add('hidden');
  doc.body.appendChild(floatingBar);

  const saveBtn = doc.createElement('button');
  saveBtn.id = 'btn-settings-save';
  saveBtn.disabled = true;
  doc.body.appendChild(saveBtn);

  const resetBtn = doc.createElement('button');
  resetBtn.id = 'btn-settings-reset';
  doc.body.appendChild(resetBtn);

  const navUnsavedDot = doc.createElement('span');
  navUnsavedDot.id = 'nav-settings-unsaved-dot';
  navUnsavedDot.classList.add('hidden');
  doc.body.appendChild(navUnsavedDot);

  const currentPathDisplay = doc.createElement('code');
  currentPathDisplay.id = 'settings-current-path-display';
  currentPathDisplay.textContent = 'server.properties';
  doc.body.appendChild(currentPathDisplay);

  const pathStatusBadge = doc.createElement('span');
  pathStatusBadge.id = 'settings-path-status-badge';
  pathStatusBadge.className = 'badge badge-emerald';
  doc.body.appendChild(pathStatusBadge);

  const browseBtn = doc.createElement('button');
  browseBtn.id = 'btn-open-file-picker';
  doc.body.appendChild(browseBtn);

  doc.registerElement('settings-pane-visual', visualPane);
  doc.registerElement('settings-pane-raw', rawPane);
  doc.registerElement('settings-visual-form', visualForm);
  doc.registerElement('raw-properties-textarea', rawTextarea);
  doc.registerElement('btn-mode-visual', modeBtnVisual);
  doc.registerElement('btn-mode-raw', modeBtnRaw);
  doc.registerElement('settings-floating-bar', floatingBar);
  doc.registerElement('btn-settings-save', saveBtn);
  doc.registerElement('btn-settings-reset', resetBtn);
  doc.registerElement('nav-settings-unsaved-dot', navUnsavedDot);
  doc.registerElement('settings-current-path-display', currentPathDisplay);
  doc.registerElement('settings-path-status-badge', pathStatusBadge);
  doc.registerElement('btn-open-file-picker', browseBtn);

  return {
    visualPane,
    rawPane,
    visualForm,
    rawTextarea,
    modeBtnVisual,
    modeBtnRaw,
    floatingBar,
    saveBtn,
    resetBtn,
    navUnsavedDot,
    currentPathDisplay,
    pathStatusBadge,
    browseBtn,
  };
}

// Sample listing generator helper
function createSampleListing(options: {
  path: string;
  hostPath?: string;
  parentPath?: string | null;
  drives?: string[];
  fileCount?: number;
  dirCount?: number;
}): FsDirectoryListing {
  const currentPath = options.path;
  const hostPath = options.hostPath || options.path;
  const entries: FsEntry[] = [];

  const dirCount = options.dirCount ?? 3;
  for (let i = 1; i <= dirCount; i++) {
    entries.push({
      name: `folder_${i}`,
      path: `${currentPath}/folder_${i}`,
      hostPath: `${hostPath}\\folder_${i}`,
      isDirectory: true,
      isFile: false,
      isPropertiesFile: false,
      size: 0,
      modifiedAt: 1700000000000 + i * 1000,
      accessible: true,
    });
  }

  // Properties files
  entries.push({
    name: 'server.properties',
    path: `${currentPath}/server.properties`,
    hostPath: `${hostPath}\\server.properties`,
    isDirectory: false,
    isFile: true,
    isPropertiesFile: true,
    size: 1536,
    modifiedAt: 1700000005000,
    accessible: true,
  });
  entries.push({
    name: 'bedrock_backup.properties',
    path: `${currentPath}/bedrock_backup.properties`,
    hostPath: `${hostPath}\\bedrock_backup.properties`,
    isDirectory: false,
    isFile: true,
    isPropertiesFile: true,
    size: 1200,
    modifiedAt: 1700000006000,
    accessible: true,
  });

  // Non-properties files
  const fileCount = options.fileCount ?? 3;
  for (let i = 1; i <= fileCount; i++) {
    entries.push({
      name: `file_${i}.exe`,
      path: `${currentPath}/file_${i}.exe`,
      hostPath: `${hostPath}\\file_${i}.exe`,
      isDirectory: false,
      isFile: true,
      isPropertiesFile: false,
      size: 1024 * i * 50,
      modifiedAt: 1700000007000 + i * 1000,
      accessible: true,
    });
  }

  // Locked/inaccessible directory
  entries.push({
    name: 'System Volume Information',
    path: `${currentPath}/System Volume Information`,
    hostPath: `${hostPath}\\System Volume Information`,
    isDirectory: true,
    isFile: false,
    isPropertiesFile: false,
    size: 0,
    modifiedAt: 0,
    accessible: false,
    error: 'Access Denied',
  });

  return {
    success: true,
    currentPath,
    hostPath,
    parentPath: options.parentPath !== undefined ? options.parentPath : '/host/C',
    parentHostPath: 'C:\\',
    isRoot: false,
    drives: options.drives || ['C:', 'D:'],
    entries,
    summary: {
      totalEntries: entries.length,
      directoryCount: dirCount + 1,
      fileCount: fileCount + 2,
      propertiesFileCount: 2,
    },
  };
}

// ============================================================================
// 2. ADVERSARIAL TEST SUITE
// ============================================================================

describe('Adversarial Challenge M8: FilePickerController, DOM Events & Dynamic Settings Hot-Reload', () => {
  let doc: MockDocument;
  let mockApi: ApiClient;

  beforeEach(() => {
    doc = setupMockDomEnvironment();
    mockApi = new ApiClient('/api');
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // SUITE 1: RAPID CONCURRENT NAVIGATION & ASYNC RACE CONDITIONS
  // --------------------------------------------------------------------------
  describe('Suite 1: Rapid Concurrent Navigation & Async Race Conditions', () => {
    it('1.1: Handles 50 rapid concurrent navigateTo() calls with variable latency without unhandled errors', async () => {
      buildFilePickerDomStructure(doc);

      // Mock listFs with variable randomized latency simulating erratic network delays
      vi.spyOn(mockApi, 'listFs').mockImplementation(async (targetPath?: string) => {
        const delay = Math.floor(Math.random() * 25) + 5;
        await new Promise((r) => setTimeout(r, delay));
        const p = targetPath || 'C:\\Server';
        return createSampleListing({ path: p, hostPath: p });
      });

      const controller = new FilePickerController({ apiClient: mockApi });

      // Launch 50 concurrent navigation requests
      const promises: Promise<void>[] = [];
      for (let i = 0; i < 50; i++) {
        promises.push(controller.navigateTo(`C:\\Server\\Folder_${i}`));
      }

      await expect(Promise.all(promises)).resolves.toBeDefined();
      expect(mockApi.listFs).toHaveBeenCalledTimes(50);
    });

    it('1.2: Calling close() while navigation is in flight preserves clean selection state', async () => {
      buildFilePickerDomStructure(doc);

      let resolveApi!: (val: FsDirectoryListing) => void;
      vi.spyOn(mockApi, 'listFs').mockReturnValue(
        new Promise((resolve) => {
          resolveApi = resolve;
        })
      );

      const controller = new FilePickerController({ apiClient: mockApi });
      const navPromise = controller.navigateTo('C:\\Minecraft\\Server');

      // Close modal before API resolves
      controller.close();
      expect((controller as any).isOpen).toBe(false);
      expect((controller as any).selectedEntry).toBeNull();
      expect((controller as any).selectedIndex).toBe(-1);

      // Complete API resolution
      resolveApi(createSampleListing({ path: 'C:\\Minecraft\\Server' }));
      await navPromise;

      // Selection state must remain clean and not corrupt
      expect((controller as any).selectedEntry).toBeNull();
      expect((controller as any).selectedIndex).toBe(-1);
    });

    it('1.3: DirectoryCache manages high concurrency, hit rates, and force refresh', async () => {
      const cache = new DirectoryCache(500); // 500ms TTL
      const listing = createSampleListing({ path: 'C:\\BDS' });

      // Concurrent cache set and get
      const cachePromises = Array.from({ length: 100 }, async (_, idx) => {
        if (idx % 2 === 0) {
          cache.set(`C:\\BDS_${idx}`, listing);
          return cache.has(`C:\\BDS_${idx}`);
        } else {
          return cache.get('C:\\BDS_0') !== null;
        }
      });

      const results = await Promise.all(cachePromises);
      expect(results.length).toBe(100);
      expect(results[0]).toBe(true);

      // Verify clear
      cache.clear();
      expect(cache.get('C:\\BDS_0')).toBeNull();
    });

    it('1.4: DirectoryCache handles 1,000 unique paths with TTL invalidation under stress', async () => {
      const shortTtlCache = new DirectoryCache(20); // 20ms TTL
      const sample = createSampleListing({ path: 'C:\\Temp' });

      for (let i = 0; i < 1000; i++) {
        shortTtlCache.set(`C:\\Path_${i}`, sample);
      }

      expect(shortTtlCache.has('C:\\Path_500')).toBe(true);

      // Wait for TTL expiration
      await new Promise((r) => setTimeout(r, 35));

      expect(shortTtlCache.get('C:\\Path_500')).toBeNull();
      expect(shortTtlCache.has('C:\\Path_500')).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 2: COMPREHENSIVE API FAULT INJECTION & ERROR RECOVERY
  // --------------------------------------------------------------------------
  describe('Suite 2: API Fault Injection & Error Recovery (403, 404, 400, 500, Network Abort)', () => {
    it('2.1: Handles HTTP 403 Access Denied (EACCES) gracefully without throwing', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const err = new ApiError('Access Denied', 403, undefined, 'EACCES', '/host/C/System', 'C:\\System');
      vi.spyOn(mockApi, 'listFs').mockRejectedValue(err);

      const controller = new FilePickerController({ apiClient: mockApi });
      await expect(controller.navigateTo('C:\\System')).resolves.not.toThrow();

      // Verify UI state
      expect(dom.error.classList.contains('hidden')).toBe(false);
      expect(dom.errorMsg.textContent).toContain('Access Denied: You do not have permission');
      expect(dom.loading.classList.contains('hidden')).toBe(true);
      expect(dom.list.children.length).toBe(0);
    });

    it('2.2: Handles HTTP 404 Not Found (ENOENT) gracefully without throwing', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const err = new ApiError('Not found', 404, undefined, 'ENOENT', '/host/C/Ghost', 'C:\\Ghost');
      vi.spyOn(mockApi, 'listFs').mockRejectedValue(err);

      const controller = new FilePickerController({ apiClient: mockApi });
      await expect(controller.navigateTo('C:\\Ghost')).resolves.not.toThrow();

      // Verify UI state
      expect(dom.error.classList.contains('hidden')).toBe(false);
      expect(dom.errorMsg.textContent).toContain('Directory not found');
      expect(dom.loading.classList.contains('hidden')).toBe(true);
    });

    it('2.3: Handles HTTP 400 Invalid Path without throwing uncaught exceptions', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const err = new ApiError('Invalid path requested: Path traversal detected', 400);
      vi.spyOn(mockApi, 'listFs').mockRejectedValue(err);

      const controller = new FilePickerController({ apiClient: mockApi });
      await expect(controller.navigateTo('C:\\..\\..\\Windows')).resolves.not.toThrow();

      expect(dom.error.classList.contains('hidden')).toBe(false);
      expect(dom.errorMsg.textContent).toContain('Error (400)');
      expect(dom.loading.classList.contains('hidden')).toBe(true);
    });

    it('2.4: Handles HTTP 500 Internal Server Failure cleanly', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const err = new ApiError('Internal filesystem scan failed: I/O device error', 500);
      vi.spyOn(mockApi, 'listFs').mockRejectedValue(err);

      const controller = new FilePickerController({ apiClient: mockApi });
      await expect(controller.navigateTo('D:\\BrokenDrive')).resolves.not.toThrow();

      expect(dom.error.classList.contains('hidden')).toBe(false);
      expect(dom.errorMsg.textContent).toContain('Error (500)');
      expect(dom.loading.classList.contains('hidden')).toBe(true);
    });

    it('2.5: Handles sudden Network Abort / Fetch TypeError gracefully', async () => {
      const dom = buildFilePickerDomStructure(doc);

      vi.spyOn(mockApi, 'listFs').mockRejectedValue(new TypeError('Failed to fetch: Network disconnected'));

      const controller = new FilePickerController({ apiClient: mockApi });
      await expect(controller.navigateTo('C:\\Server')).resolves.not.toThrow();

      expect(dom.error.classList.contains('hidden')).toBe(false);
      expect(dom.errorMsg.textContent).toContain('Failed to fetch: Network disconnected');
      expect(dom.loading.classList.contains('hidden')).toBe(true);
    });

    it('2.6: Recovers cleanly from error state when navigating to a subsequent valid directory', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const mockList = vi.spyOn(mockApi, 'listFs');

      // 1. First attempt fails with 403
      mockList.mockRejectedValueOnce(new ApiError('Permission Denied', 403));

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Protected');

      expect(dom.error.classList.contains('hidden')).toBe(false);

      // 2. Second attempt succeeds
      const validListing = createSampleListing({ path: 'C:\\Accessible' });
      mockList.mockResolvedValueOnce(validListing);

      await controller.navigateTo('C:\\Accessible');

      expect(dom.error.classList.contains('hidden')).toBe(true);
      expect(dom.list.children.length).toBeGreaterThan(0);
      expect(dom.loading.classList.contains('hidden')).toBe(true);
    });

    it('2.7: Error Back button triggers navigateUp() to return to safe directory', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Accessible', parentPath: 'C:\\' });
      const mockList = vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Accessible');

      const navigateUpSpy = vi.spyOn(controller, 'navigateUp');

      // Simulate clicking Error Back button
      dom.btnErrorBack.dispatchEvent({ type: 'click' });
      expect(navigateUpSpy).toHaveBeenCalled();
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 3: FILE SELECTION VALIDATION MATRIX & INACCESSIBLE ENTRIES
  // --------------------------------------------------------------------------
  describe('Suite 3: File Selection Validation Matrix & Inaccessible Entries', () => {
    it('3.1: Selecting a valid .properties file enables confirm button and sets emerald badge', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      // Find index of server.properties in filtered entries
      const propIndex = (controller as any).filteredEntries.findIndex(
        (e: FsEntry) => e.name === 'server.properties'
      );
      expect(propIndex).toBeGreaterThanOrEqual(0);

      controller.selectIndex(propIndex);

      expect(dom.confirmBtn.disabled).toBe(false);
      expect(dom.selectedBadge.textContent).toBe('Valid .properties');
      expect(dom.selectedBadge.className).toContain('badge-emerald');
      expect(dom.selectedPathDisplay.textContent).toContain('server.properties');
    });

    it('3.2: Selecting a non-.properties file keeps confirm button disabled and sets muted badge', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      // Find non-properties file (.exe)
      const exeIndex = (controller as any).filteredEntries.findIndex(
        (e: FsEntry) => e.isFile && !e.isPropertiesFile
      );
      expect(exeIndex).toBeGreaterThanOrEqual(0);

      controller.selectIndex(exeIndex);

      expect(dom.confirmBtn.disabled).toBe(true);
      expect(dom.selectedBadge.textContent).toBe('File');
      expect(dom.selectedBadge.className).toContain('badge-muted');

      // Attempting to confirm must be rejected without calling API
      const toastWarnSpy = vi.spyOn(toast, 'warn');
      const setPathSpy = vi.spyOn(mockApi, 'setPropertiesPath');

      await controller.confirmSelection();

      expect(toastWarnSpy).toHaveBeenCalledWith('Please select a valid .properties file.');
      expect(setPathSpy).not.toHaveBeenCalled();
    });

    it('3.3: Selecting a directory sets Folder badge and double clicking navigates into it', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      const dirIndex = (controller as any).filteredEntries.findIndex((e: FsEntry) => e.isDirectory && e.accessible);
      expect(dirIndex).toBeGreaterThanOrEqual(0);

      controller.selectIndex(dirIndex);

      expect(dom.confirmBtn.disabled).toBe(true);
      expect(dom.selectedBadge.textContent).toBe('Folder');
      expect(dom.selectedBadge.className).toContain('badge-amethyst');

      // Double-click on directory
      const navSpy = vi.spyOn(controller, 'navigateTo');
      const targetDir = (controller as any).filteredEntries[dirIndex];
      await (controller as any).handleItemDoubleClick(targetDir);

      expect(navSpy).toHaveBeenCalledWith(targetDir.path);
    });

    it('3.4: Inaccessible / locked entries cannot be selected or double-clicked', async () => {
      buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      const lockedEntry = (controller as any).filteredEntries.find((e: FsEntry) => !e.accessible);
      expect(lockedEntry).toBeDefined();

      const toastWarnSpy = vi.spyOn(toast, 'warn');
      const selectSpy = vi.spyOn(controller, 'selectIndex');
      const navSpy = vi.spyOn(controller, 'navigateTo');

      // Single click on locked item
      (controller as any).handleItemClick(lockedEntry, 0);
      expect(toastWarnSpy).toHaveBeenCalledWith(expect.stringContaining('Permission restricted'));
      expect(selectSpy).not.toHaveBeenCalled();

      // Double click on locked item
      await (controller as any).handleItemDoubleClick(lockedEntry);
      expect(toastWarnSpy).toHaveBeenCalledTimes(2);
      expect(navSpy).not.toHaveBeenCalled();
    });

    it('3.5: confirmSelection() successfully dispatches setPropertiesPath and invokes onSelect', async () => {
      buildFilePickerDomStructure(doc);

      const onSelectCallback = vi.fn();
      const mockResult: SetPropertiesPathResponse = {
        success: true,
        message: 'Properties path updated',
        path: '/host/C/BDS/custom.properties',
        hostPath: 'C:\\BDS\\custom.properties',
        properties: { 'server-name': 'Adversarial Server' },
        raw: 'server-name=Adversarial Server\n',
      };

      vi.spyOn(mockApi, 'setPropertiesPath').mockResolvedValue(mockResult);
      const toastSuccessSpy = vi.spyOn(toast, 'success');

      const controller = new FilePickerController({
        apiClient: mockApi,
        onSelect: onSelectCallback,
      });

      (controller as any).selectedEntry = {
        name: 'custom.properties',
        path: '/host/C/BDS/custom.properties',
        hostPath: 'C:\\BDS\\custom.properties',
        isPropertiesFile: true,
        isDirectory: false,
        isFile: true,
        accessible: true,
      };

      await controller.confirmSelection();

      expect(mockApi.setPropertiesPath).toHaveBeenCalledWith('/host/C/BDS/custom.properties');
      expect(onSelectCallback).toHaveBeenCalledWith('/host/C/BDS/custom.properties', 'C:\\BDS\\custom.properties');
      expect(toastSuccessSpy).toHaveBeenCalledWith(expect.stringContaining('C:\\BDS\\custom.properties'));
    });

    it('3.6: confirmSelection() failure triggers error toast and keeps modal open for retry', async () => {
      const dom = buildFilePickerDomStructure(doc);

      vi.spyOn(mockApi, 'setPropertiesPath').mockRejectedValue(new Error('Disk write protected'));
      const toastErrorSpy = vi.spyOn(toast, 'error');

      const controller = new FilePickerController({ apiClient: mockApi });
      (controller as any).selectedEntry = {
        name: 'server.properties',
        path: 'C:\\Server\\server.properties',
        isPropertiesFile: true,
        accessible: true,
      };

      await controller.confirmSelection();

      expect(toastErrorSpy).toHaveBeenCalledWith('Disk write protected');
      expect(dom.error.classList.contains('hidden')).toBe(false);
      expect(dom.confirmBtn.disabled).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 4: KEYBOARD NAVIGATION & SEARCH FILTERING EDGE CASES
  // --------------------------------------------------------------------------
  describe('Suite 4: Keyboard Navigation & Search Filtering Edge Cases', () => {
    it('4.1: Keyboard navigation (ArrowDown, ArrowUp, Home, End) cycles through entries', async () => {
      buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      const total = (controller as any).filteredEntries.length;
      expect(total).toBeGreaterThan(3);

      // Start at 0
      controller.selectIndex(0);
      expect((controller as any).selectedIndex).toBe(0);

      // ArrowDown
      (controller as any).handleListKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
      expect((controller as any).selectedIndex).toBe(1);

      // End
      (controller as any).handleListKeyDown({ key: 'End', preventDefault: vi.fn() });
      expect((controller as any).selectedIndex).toBe(total - 1);

      // ArrowDown at bottom stays at bottom
      (controller as any).handleListKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
      expect((controller as any).selectedIndex).toBe(total - 1);

      // Home
      (controller as any).handleListKeyDown({ key: 'Home', preventDefault: vi.fn() });
      expect((controller as any).selectedIndex).toBe(0);

      // ArrowUp at top stays at top
      (controller as any).handleListKeyDown({ key: 'ArrowUp', preventDefault: vi.fn() });
      expect((controller as any).selectedIndex).toBe(0);
    });

    it('4.2: Enter key on selected entry triggers double-click action', async () => {
      buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      controller.selectIndex(0);
      const dblClickSpy = vi.spyOn(controller as any, 'handleItemDoubleClick');

      (controller as any).handleListKeyDown({ key: 'Enter', preventDefault: vi.fn() });
      expect(dblClickSpy).toHaveBeenCalledWith((controller as any).filteredEntries[0]);
    });

    it('4.3: Backspace key triggers navigateUp() when search input is not active', async () => {
      buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      const upSpy = vi.spyOn(controller, 'navigateUp');
      (controller as any).handleListKeyDown({ key: 'Backspace', preventDefault: vi.fn() });

      expect(upSpy).toHaveBeenCalled();
    });

    it('4.4: Escape key closes file picker modal', async () => {
      buildFilePickerDomStructure(doc);

      const controller = new FilePickerController({ apiClient: mockApi });
      const closeSpy = vi.spyOn(controller, 'close');

      (controller as any).handleDialogKeyDown({ key: 'Escape', preventDefault: vi.fn() });
      expect(closeSpy).toHaveBeenCalled();
    });

    it('4.5: Search filter fuzzing: regex metacharacters, unicode, whitespace & clear', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const listing = createSampleListing({ path: 'C:\\Server' });
      // Inject tricky named entries
      listing.entries.push(
        { name: 'test[1].properties', path: 'C:\\Server\\test[1].properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 100, modifiedAt: 1, accessible: true },
        { name: 'server.*.properties', path: 'C:\\Server\\server.*.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 100, modifiedAt: 1, accessible: true },
        { name: '🎮_bedrock_server.properties', path: 'C:\\Server\\🎮_bedrock_server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 100, modifiedAt: 1, accessible: true }
      );
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\Server');

      // 1. Filter with regex bracket metacharacter '['
      controller.handleSearch('[');
      expect((controller as any).filteredEntries.length).toBe(1);
      expect((controller as any).filteredEntries[0].name).toBe('test[1].properties');

      // 2. Filter with asterisk '*'
      controller.handleSearch('.*');
      expect((controller as any).filteredEntries.length).toBe(1);
      expect((controller as any).filteredEntries[0].name).toBe('server.*.properties');

      // 3. Filter with emoji '🎮'
      controller.handleSearch('🎮');
      expect((controller as any).filteredEntries.length).toBe(1);
      expect((controller as any).filteredEntries[0].name).toBe('🎮_bedrock_server.properties');

      // 4. Non-matching query triggers empty state message
      controller.handleSearch('non_existent_file_xyz_123');
      expect((controller as any).filteredEntries.length).toBe(0);
      expect(dom.empty.classList.contains('hidden')).toBe(false);
      expect(dom.empty.querySelector('.empty-text')?.textContent).toContain('No matching files');

      // 5. Clear search query
      controller.handleSearch('');
      expect((controller as any).filteredEntries.length).toBe(listing.entries.length);
      expect(dom.empty.classList.contains('hidden')).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 5: SETTINGS TAB HOT-RELOAD STATE SYNCHRONIZATION
  // --------------------------------------------------------------------------
  describe('Suite 5: Settings Tab Hot-Reload State Synchronization', () => {
    it('5.1: Hot-reloads properties on path switch: fetches fresh settings and updates form + raw textarea', async () => {
      const settingsDom = buildSettingsTabDomStructure(doc);

      const mockSettingsData: SettingsResponse = {
        success: true,
        properties: {
          'server-name': 'Hot Reloaded BDS',
          'gamemode': 'creative',
          'difficulty': 'hard',
          'server-port': '19135',
          'max-players': '25',
        },
        raw: '# Hot Reloaded Raw\nserver-name=Hot Reloaded BDS\ngamemode=creative\ndifficulty=hard\nserver-port=19135\nmax-players=25\n',
      };

      vi.spyOn(api, 'getSettings').mockResolvedValue(mockSettingsData);

      const controller = new SettingsTabController();
      await controller.handlePropertiesSwitched('/host/C/BDS/server.properties', 'C:\\BDS\\server.properties');

      // 1. Verify StateStore updated
      const state = stateStore.getState().settings;
      expect(state.properties['server-name']).toBe('Hot Reloaded BDS');
      expect(state.properties['gamemode']).toBe('creative');
      expect(state.isDirty).toBe(false);

      // 2. Verify Visual Form inputs populated
      const serverNameInput = settingsDom.visualForm.querySelector('[name="server-name"]') as MockElement;
      expect(serverNameInput.value).toBe('Hot Reloaded BDS');

      // 3. Verify Raw Textarea updated
      expect(settingsDom.rawTextarea.value).toContain('Hot Reloaded Raw');

      // 4. Verify Active Path Display
      expect(settingsDom.currentPathDisplay.textContent).toBe('C:\\BDS\\server.properties');
      expect(settingsDom.pathStatusBadge.textContent).toBe('Active');

      // 5. Verify Unsaved indicator is hidden
      expect(settingsDom.floatingBar.classList.contains('hidden')).toBe(true);
    });

    it('5.2: Bidirectional synchronization between Visual Form and Raw Textarea on mode switch', () => {
      const settingsDom = buildSettingsTabDomStructure(doc);

      // Initialize with base state
      stateStore.setSettingsLoaded(
        { 'server-name': 'Initial', 'max-players': '10' },
        '# Header\nserver-name=Initial\nmax-players=10\n'
      );

      const controller = new SettingsTabController();
      controller.populateVisualForm({ 'server-name': 'Initial', 'max-players': '10' });

      // Modify visual state
      stateStore.updateSettingKey('server-name', 'Modified in Visual');

      // Switch to Raw mode
      controller.switchMode('raw');
      expect(settingsDom.visualPane.classList.contains('hidden')).toBe(true);
      expect(settingsDom.rawPane.classList.contains('hidden')).toBe(false);
      expect(settingsDom.rawTextarea.value).toContain('server-name=Modified in Visual');

      // Modify in Raw textarea
      settingsDom.rawTextarea.value = '# Header\nserver-name=Modified in Raw\nmax-players=50\n';

      // Switch back to Visual mode
      controller.switchMode('visual');
      expect(settingsDom.rawPane.classList.contains('hidden')).toBe(true);
      expect(settingsDom.visualPane.classList.contains('hidden')).toBe(false);

      const serverNameInput = settingsDom.visualForm.querySelector('[name="server-name"]') as MockElement;
      expect(serverNameInput.value).toBe('Modified in Raw');
      const maxPlayersInput = settingsDom.visualForm.querySelector('[name="max-players"]') as MockElement;
      expect(maxPlayersInput.value).toBe('50');
    });

    it('5.3: Discarding changes restores originalProperties and resets dirty UI indicators', () => {
      const settingsDom = buildSettingsTabDomStructure(doc);

      const origProps = { 'server-name': 'Original Server', 'max-players': '10' };
      const origRaw = 'server-name=Original Server\nmax-players=10\n';
      stateStore.setSettingsLoaded(origProps, origRaw);

      const controller = new SettingsTabController();
      controller.populateVisualForm(origProps);

      // Make dirty
      stateStore.updateSettingKey('server-name', 'Dirty Change');
      expect(stateStore.getState().settings.isDirty).toBe(true);
      expect(settingsDom.floatingBar.classList.contains('hidden')).toBe(false);

      // Discard
      controller.handleDiscard();

      expect(stateStore.getState().settings.isDirty).toBe(false);
      expect(stateStore.getState().settings.properties['server-name']).toBe('Original Server');
      expect(settingsDom.floatingBar.classList.contains('hidden')).toBe(true);
    });

    it('5.4: Visual form validation prevents saving invalid properties and marks error inputs', async () => {
      const settingsDom = buildSettingsTabDomStructure(doc);

      const controller = new SettingsTabController();

      // Enter invalid port (out of range 70000)
      (controller as any).handleVisualFieldChange('server-port', '70000');

      expect(stateStore.getState().settings.validationErrors['server-port']).toBeDefined();
      expect(settingsDom.saveBtn.disabled).toBe(true);

      const toastErrorSpy = vi.spyOn(toast, 'error');
      const saveSpy = vi.spyOn(api, 'saveSettings');

      // Attempt save in visual mode
      await controller.handleSave();

      expect(toastErrorSpy).toHaveBeenCalledWith(expect.stringContaining('fix validation errors'));
      expect(saveSpy).not.toHaveBeenCalled();

      // Fix port
      (controller as any).handleVisualFieldChange('server-port', '19132');
      expect(stateStore.getState().settings.validationErrors['server-port']).toBeUndefined();
    });

    it('5.5: Save action successfully dispatches saveSettings and clears dirty state', async () => {
      const settingsDom = buildSettingsTabDomStructure(doc);

      stateStore.setSettingsLoaded(
        { 'server-name': 'Original', 'max-players': '10' },
        'server-name=Original\nmax-players=10\n'
      );

      const controller = new SettingsTabController();
      controller.populateVisualForm({ 'server-name': 'Original', 'max-players': '10' });

      // Change property
      stateStore.updateSettingKey('server-name', 'Saved Server');
      expect(stateStore.getState().settings.isDirty).toBe(true);

      vi.spyOn(api, 'saveSettings').mockResolvedValue({
        success: true,
        message: 'Settings saved',
        properties: { 'server-name': 'Saved Server', 'max-players': '10' },
        raw: 'server-name=Saved Server\nmax-players=10\n',
      });
      const toastSuccessSpy = vi.spyOn(toast, 'success');

      await controller.handleSave();

      expect(api.saveSettings).toHaveBeenCalledWith({
        properties: expect.objectContaining({ 'server-name': 'Saved Server' }),
      });
      expect(stateStore.getState().settings.isDirty).toBe(false);
      expect(toastSuccessSpy).toHaveBeenCalledWith(expect.stringContaining('saved successfully'));
    });

    it('5.6: Opening file picker when dirty prompts user confirmation', () => {
      buildSettingsTabDomStructure(doc);
      buildFilePickerDomStructure(doc);

      stateStore.setSettingsLoaded(
        { 'server-name': 'Original' },
        'server-name=Original\n'
      );
      stateStore.updateSettingKey('server-name', 'Unsaved Changes');

      const controller = new SettingsTabController();

      // Case A: User cancels prompt
      (global.window as any).confirm.mockReturnValueOnce(false);
      (global as any).confirm.mockReturnValueOnce(false);
      const openSpy = vi.spyOn((controller as any), 'handleOpenFilePicker');

      controller.handleOpenFilePicker();
      expect(global.confirm).toHaveBeenCalled();
    });

    it('5.7: Tab activation to settings triggers settings load when properties are empty', async () => {
      buildSettingsTabDomStructure(doc);

      // Clear properties in store
      stateStore.setSettingsLoaded({}, '');

      const loadSpy = vi.spyOn(api, 'getSettings').mockResolvedValue({
        success: true,
        properties: { 'server-name': 'Auto Loaded' },
        raw: 'server-name=Auto Loaded\n',
      });

      const controller = new SettingsTabController();
      const loadSettingsSpy = vi.spyOn(controller, 'loadSettings');

      // Trigger tab change to 'settings'
      stateStore.setActiveTab('settings');

      expect(loadSettingsSpy).toHaveBeenCalled();
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 6: PURE HELPER BOUNDARY FUZZING & XSS SANITIZATION
  // --------------------------------------------------------------------------
  describe('Suite 6: Pure Helper Boundary Fuzzing & XSS Sanitization', () => {
    it('6.1: escapeHtml() neutralizes malicious XSS payloads in directory and file names', () => {
      const maliciousNames = [
        '<script>alert("XSS")</script>',
        '<img src="x" onerror="stealCookies()">',
        '" onfocus="alert(1)" autofocus="',
        '\' OR \'1\'=\'1',
        '&<>"\'',
      ];

      for (const name of maliciousNames) {
        const escaped = escapeHtml(name);
        expect(escaped).not.toContain('<script>');
        expect(escaped).not.toContain('<img');
        expect(escaped).not.toContain('" onfocus');
        expect(escaped).not.toContain('&<');
      }
    });

    it('6.2: parseBreadcrumbs() handles POSIX root, subpaths, and Windows edge cases', () => {
      // POSIX root
      const posixRoot = parseBreadcrumbs('/', '/');
      expect(posixRoot.length).toBe(1);
      expect(posixRoot[0]).toEqual({ name: '/', path: '/', isDrive: true, isCurrent: true });

      // POSIX deep path
      const posixDeep = parseBreadcrumbs('/var/log/minecraft/bds', '/var/log/minecraft/bds');
      expect(posixDeep.length).toBe(5);
      expect(posixDeep[4].name).toBe('bds');
      expect(posixDeep[4].isCurrent).toBe(true);

      // Windows path without trailing slash
      const winNoTrail = parseBreadcrumbs('/host/D/Games/BDS', 'D:\\Games\\BDS', ['D:']);
      expect(winNoTrail.length).toBe(3);
      expect(winNoTrail[0].name).toBe('D:');
      expect(winNoTrail[2].name).toBe('BDS');
      expect(winNoTrail[2].isCurrent).toBe(true);

      // Empty strings
      expect(parseBreadcrumbs('', '')).toEqual([]);
    });

    it('6.3: sortDirectoryEntries() applies numeric natural sorting (e.g. folder_2 before folder_10)', () => {
      const entries: FsEntry[] = [
        { name: 'folder_10', path: '/folder_10', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 0, accessible: true },
        { name: 'folder_2', path: '/folder_2', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 0, accessible: true },
        { name: 'folder_1', path: '/folder_1', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 0, accessible: true },
        { name: 'b_server.properties', path: '/b_server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 100, modifiedAt: 0, accessible: true },
        { name: 'a_server.properties', path: '/a_server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 100, modifiedAt: 0, accessible: true },
        { name: 'z_other.txt', path: '/z_other.txt', isDirectory: false, isFile: true, isPropertiesFile: false, size: 100, modifiedAt: 0, accessible: true },
        { name: 'a_other.txt', path: '/a_other.txt', isDirectory: false, isFile: true, isPropertiesFile: false, size: 100, modifiedAt: 0, accessible: true },
      ];

      const sorted = sortDirectoryEntries(entries);
      expect(sorted.map((e) => e.name)).toEqual([
        'folder_1',
        'folder_2',
        'folder_10',
        'a_server.properties',
        'b_server.properties',
        'a_other.txt',
        'z_other.txt',
      ]);
    });

    it('6.4: formatFileSize() and formatModifiedDate() boundary checks', () => {
      expect(formatFileSize(0)).toBe('0 B');
      expect(formatFileSize(-100)).toBe('0 B');
      expect(formatFileSize(1023)).toBe('1023 B');
      expect(formatFileSize(1024)).toBe('1.0 KB');
      expect(formatFileSize(1048576 * 5)).toBe('5.0 MB');
      expect(formatFileSize(1073741824 * 2.5)).toBe('2.5 GB');

      expect(formatModifiedDate(0)).toBe('—');
      expect(formatModifiedDate(-1)).toBe('—');
      expect(formatModifiedDate(NaN)).toBe('—');
      expect(formatModifiedDate(1700000000000)).not.toBe('—');
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 7: MULTI-DRIVE SWITCHING & ROOT BOUNDARY BEHAVIOR
  // --------------------------------------------------------------------------
  describe('Suite 7: Multi-Drive Switching & Root Boundary Behavior', () => {
    it('7.1: Renders drive selector pills for multi-drive systems and dispatches drive navigation', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const listing = createSampleListing({
        path: '/host/C',
        hostPath: 'C:\\',
        drives: ['C:', 'D:', 'E:'],
      });
      vi.spyOn(mockApi, 'listFs').mockResolvedValue(listing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\');

      // Verify drive pills rendered
      expect(dom.drivesBar.children.length).toBe(3);

      const navSpy = vi.spyOn(controller, 'navigateTo');

      // Simulate clicking on D: drive pill
      const driveDPill = dom.drivesBar.children.find((c) => c.getAttribute('data-drive') === 'D:');
      expect(driveDPill).toBeDefined();

      driveDPill!.dispatchEvent({ type: 'click' });
      expect(navSpy).toHaveBeenCalledWith('D:\\');
    });

    it('7.2: Disables btnUp when isRoot is true or parentPath is null', async () => {
      const dom = buildFilePickerDomStructure(doc);

      const rootListing: FsDirectoryListing = {
        success: true,
        currentPath: 'C:\\',
        hostPath: 'C:\\',
        parentPath: null,
        parentHostPath: null,
        isRoot: true,
        drives: ['C:'],
        entries: [],
        summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 },
      };

      vi.spyOn(mockApi, 'listFs').mockResolvedValue(rootListing);

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.navigateTo('C:\\');

      expect(dom.btnUp.disabled).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // SUITE 8: MODAL LIFECYCLE & MULTI-OPEN STATE ISOLATION
  // --------------------------------------------------------------------------
  describe('Suite 8: Modal Lifecycle & Multi-Open State Isolation', () => {
    it('8.1: Re-opening modal queries current properties path when initialPath is omitted', async () => {
      buildFilePickerDomStructure(doc);

      vi.spyOn(mockApi, 'getCurrentPropertiesPath').mockResolvedValue({
        success: true,
        currentPath: '/host/C/BDS/server.properties',
        hostPath: 'C:\\BDS\\server.properties',
        exists: true,
      });

      const listSpy = vi.spyOn(mockApi, 'listFs').mockResolvedValue(
        createSampleListing({ path: '/host/C/BDS' })
      );

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.open();

      expect(listSpy).toHaveBeenCalledWith('/host/C/BDS/server.properties');
    });

    it('8.2: Opening modal with explicit path navigates directly to requested target', async () => {
      buildFilePickerDomStructure(doc);

      const listSpy = vi.spyOn(mockApi, 'listFs').mockResolvedValue(
        createSampleListing({ path: 'D:\\CustomServer' })
      );

      const controller = new FilePickerController({ apiClient: mockApi });
      await controller.open('D:\\CustomServer');

      expect(listSpy).toHaveBeenCalledWith('D:\\CustomServer');
    });
  });
});


import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseBreadcrumbs,
  filterDirectoryEntries,
  sortDirectoryEntries,
  formatFileSize,
  formatModifiedDate,
  escapeHtml,
  DirectoryCache,
  FilePickerController,
} from '../../../src/frontend/scripts/file-picker.js';
import { ApiClient, ApiError } from '../../../src/frontend/scripts/api.js';
import { FsEntry, FsDirectoryListing } from '../../../src/frontend/scripts/types.js';

describe('Frontend File Picker - Pure Utilities', () => {
  const sampleEntries: FsEntry[] = [
    { name: 'worlds', path: 'C:\\Server\\worlds', hostPath: 'C:\\Server\\worlds', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true },
    { name: 'server.properties', path: 'C:\\Server\\server.properties', hostPath: 'C:\\Server\\server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 1536, modifiedAt: 1700000000000, accessible: true },
    { name: 'backup.properties', path: 'C:\\Server\\backup.properties', hostPath: 'C:\\Server\\backup.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 1200, modifiedAt: 1700000000000, accessible: true },
    { name: 'bedrock_server.exe', path: 'C:\\Server\\bedrock_server.exe', hostPath: 'C:\\Server\\bedrock_server.exe', isDirectory: false, isFile: true, isPropertiesFile: false, size: 25000000, modifiedAt: 1700000000000, accessible: true },
    { name: 'System Volume Information', path: 'C:\\System Volume Information', hostPath: 'C:\\System Volume Information', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 0, accessible: false, error: 'Access Denied' }
  ];

  it('escapeHtml(): escapes special HTML characters', () => {
    expect(escapeHtml('<b>"Test" & \'Demo\'</b>')).toBe('&lt;b&gt;&quot;Test&quot; &amp; &#039;Demo&#039;&lt;/b&gt;');
  });

  it('parseBreadcrumbs(): parses Windows paths into clickable segments', () => {
    const crumbs = parseBreadcrumbs('/host/C/Minecraft/BDS', 'C:\\Minecraft\\BDS', ['C:', 'D:']);
    expect(crumbs.length).toBe(3);
    expect(crumbs[0]).toEqual({ name: 'C:', path: 'C:\\', isDrive: true, isCurrent: false });
    expect(crumbs[1]).toEqual({ name: 'Minecraft', path: 'C:\\Minecraft\\', isDrive: false, isCurrent: false });
    expect(crumbs[2]).toEqual({ name: 'BDS', path: 'C:\\Minecraft\\BDS', isDrive: false, isCurrent: true });
  });

  it('parseBreadcrumbs(): handles Windows root drive', () => {
    const crumbs = parseBreadcrumbs('/host/C', 'C:\\', ['C:', 'D:']);
    expect(crumbs.length).toBe(1);
    expect(crumbs[0]).toEqual({ name: 'C:', path: 'C:\\', isDrive: true, isCurrent: true });
  });

  it('parseBreadcrumbs(): handles POSIX root and subdirectories', () => {
    const crumbs = parseBreadcrumbs('/etc/bedrock', '/etc/bedrock', ['/']);
    expect(crumbs.length).toBe(3);
    expect(crumbs[0].name).toBe('/');
    expect(crumbs[1].name).toBe('etc');
    expect(crumbs[2].name).toBe('bedrock');
    expect(crumbs[2].isCurrent).toBe(true);
  });

  it('parseBreadcrumbs(): returns empty array if paths are empty', () => {
    expect(parseBreadcrumbs('', '')).toEqual([]);
  });

  it('filterDirectoryEntries(): filters by case-insensitive name match', () => {
    const filtered = filterDirectoryEntries(sampleEntries, 'prop');
    expect(filtered.length).toBe(2);
    expect(filtered.map(e => e.name)).toEqual(['server.properties', 'backup.properties']);
  });

  it('filterDirectoryEntries(): returns all items when query is empty or whitespace', () => {
    expect(filterDirectoryEntries(sampleEntries, '').length).toBe(5);
    expect(filterDirectoryEntries(sampleEntries, '   ').length).toBe(5);
  });

  it('sortDirectoryEntries(): orders directories first, properties files second, other files third', () => {
    const sorted = sortDirectoryEntries(sampleEntries);
    expect(sorted[0].isDirectory).toBe(true);
    expect(sorted[1].isDirectory).toBe(true);
    expect(sorted[2].isPropertiesFile).toBe(true);
    expect(sorted[3].isPropertiesFile).toBe(true);
    expect(sorted[4].name).toBe('bedrock_server.exe');
  });

  it('formatFileSize(): formats bytes to human-readable strings', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(-10)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1048576)).toBe('1.0 MB');
    expect(formatFileSize(1073741824)).toBe('1.0 GB');
  });

  it('formatModifiedDate(): formats timestamp into readable string or placeholder', () => {
    expect(formatModifiedDate(0)).toBe('—');
    expect(formatModifiedDate(-1)).toBe('—');
    expect(formatModifiedDate(1700000000000)).not.toBe('—');
  });
});

describe('Frontend DirectoryCache Store', () => {
  it('stores, retrieves, and checks cached listings within TTL', () => {
    const cache = new DirectoryCache(1000); // 1s TTL
    const mockListing: FsDirectoryListing = {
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

    cache.set('C:\\', mockListing);
    expect(cache.has('C:\\')).toBe(true);
    expect(cache.get('C:\\')).toBe(mockListing);
  });

  it('expires entries after TTL elapsed', async () => {
    const cache = new DirectoryCache(30); // 30ms TTL
    const mockListing = { success: true, currentPath: 'C:\\' } as any;

    cache.set('C:\\', mockListing);
    expect(cache.get('C:\\')).toBe(mockListing);

    await new Promise((r) => setTimeout(r, 45));
    expect(cache.get('C:\\')).toBeNull();
    expect(cache.has('C:\\')).toBe(false);
  });

  it('delete(): removes specified path from cache', () => {
    const cache = new DirectoryCache();
    cache.set('C:\\', { success: true } as any);
    expect(cache.has('C:\\')).toBe(true);
    cache.delete('C:\\');
    expect(cache.has('C:\\')).toBe(false);
  });

  it('clear(): wipes all cached directory listings', () => {
    const cache = new DirectoryCache();
    cache.set('C:\\', { success: true } as any);
    cache.set('D:\\', { success: true } as any);
    cache.clear();
    expect(cache.get('C:\\')).toBeNull();
    expect(cache.get('D:\\')).toBeNull();
  });
});

describe('Frontend FilePickerController Logic & State Machine', () => {
  let mockApiClient: ApiClient;

  beforeEach(() => {
    mockApiClient = new ApiClient('/api');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('navigateTo(): queries API, caches result, and updates state', async () => {
    const mockListing: FsDirectoryListing = {
      success: true,
      currentPath: '/host/C/BDS',
      hostPath: 'C:\\BDS',
      parentPath: '/host/C',
      parentHostPath: 'C:\\',
      isRoot: false,
      drives: ['C:', 'D:'],
      entries: [
        { name: 'server.properties', path: '/host/C/BDS/server.properties', hostPath: 'C:\\BDS\\server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 500, modifiedAt: 1700000000000, accessible: true },
        { name: 'worlds', path: '/host/C/BDS/worlds', hostPath: 'C:\\BDS\\worlds', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true }
      ],
      summary: { totalEntries: 2, directoryCount: 1, fileCount: 1, propertiesFileCount: 1 }
    };

    const spy = vi.spyOn(mockApiClient, 'listFs').mockResolvedValue(mockListing);

    const controller = new FilePickerController({ apiClient: mockApiClient });
    await controller.navigateTo('C:\\BDS');

    expect(spy).toHaveBeenCalledWith('C:\\BDS');

    // Second navigation should hit cache
    await controller.navigateTo('C:\\BDS');
    expect(spy).toHaveBeenCalledTimes(1);

    // Force refresh should bypass cache
    await controller.navigateTo('C:\\BDS', true);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('navigateTo(): handles 403 Access Denied without throwing unhandled exceptions', async () => {
    const apiError = new ApiError('Access Denied', 403, undefined, 'EACCES', '/host/C/System', 'C:\\System');
    vi.spyOn(mockApiClient, 'listFs').mockRejectedValue(apiError);

    const controller = new FilePickerController({ apiClient: mockApiClient });
    await expect(controller.navigateTo('C:\\System')).resolves.not.toThrow();
  });

  it('navigateTo(): handles 404 ENOENT without throwing unhandled exceptions', async () => {
    const apiError = new ApiError('Not found', 404, undefined, 'ENOENT', '/host/C/Missing', 'C:\\Missing');
    vi.spyOn(mockApiClient, 'listFs').mockRejectedValue(apiError);

    const controller = new FilePickerController({ apiClient: mockApiClient });
    await expect(controller.navigateTo('C:\\Missing')).resolves.not.toThrow();
  });

  it('navigateUp(): navigates to parentPath when available', async () => {
    const mockListing: FsDirectoryListing = {
      success: true,
      currentPath: '/host/C/BDS',
      hostPath: 'C:\\BDS',
      parentPath: '/host/C',
      parentHostPath: 'C:\\',
      isRoot: false,
      drives: ['C:'],
      entries: [],
      summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 }
    };

    const spy = vi.spyOn(mockApiClient, 'listFs').mockResolvedValue(mockListing);

    const controller = new FilePickerController({ apiClient: mockApiClient });
    await controller.navigateTo('C:\\BDS');
    await controller.navigateUp();

    expect(spy).toHaveBeenCalledWith('/host/C');
  });

  it('confirmSelection(): dispatches setPropertiesPath and invokes onSelect callback', async () => {
    const mockResult = {
      success: true as const,
      message: 'Updated',
      path: '/host/C/BDS/server.properties',
      hostPath: 'C:\\BDS\\server.properties',
      properties: { 'server-name': 'Test' },
      raw: 'server-name=Test'
    };

    vi.spyOn(mockApiClient, 'setPropertiesPath').mockResolvedValue(mockResult);
    const onSelectSpy = vi.fn();

    const controller = new FilePickerController({
      apiClient: mockApiClient,
      onSelect: onSelectSpy,
    });

    (controller as any).selectedEntry = {
      name: 'server.properties',
      path: '/host/C/BDS/server.properties',
      hostPath: 'C:\\BDS\\server.properties',
      isPropertiesFile: true,
      isDirectory: false,
      isFile: true,
      accessible: true
    };

    await controller.confirmSelection();

    expect(mockApiClient.setPropertiesPath).toHaveBeenCalledWith('/host/C/BDS/server.properties');
    expect(onSelectSpy).toHaveBeenCalledWith('/host/C/BDS/server.properties', 'C:\\BDS\\server.properties');
  });

  it('confirmSelection(): does nothing when no valid properties file is selected', async () => {
    const spy = vi.spyOn(mockApiClient, 'setPropertiesPath');

    const controller = new FilePickerController({ apiClient: mockApiClient });
    (controller as any).selectedEntry = {
      name: 'worlds',
      path: '/host/C/BDS/worlds',
      hostPath: 'C:\\BDS\\worlds',
      isPropertiesFile: false,
      isDirectory: true,
      isFile: false,
      accessible: true
    };

    await controller.confirmSelection();
    expect(spy).not.toHaveBeenCalled();
  });

  it('open(): queries current properties path when initialPath is not supplied', async () => {
    vi.spyOn(mockApiClient, 'getCurrentPropertiesPath').mockResolvedValue({
      success: true,
      currentPath: '/host/C/BedrockServer/server.properties',
      hostPath: 'C:\\BedrockServer\\server.properties',
      exists: true,
    });

    const listSpy = vi.spyOn(mockApiClient, 'listFs').mockResolvedValue({
      success: true,
      currentPath: '/host/C/BedrockServer',
      hostPath: 'C:\\BedrockServer',
      parentPath: '/host/C',
      parentHostPath: 'C:\\',
      isRoot: false,
      drives: ['C:'],
      entries: [],
      summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 },
    });

    const controller = new FilePickerController({ apiClient: mockApiClient });
    await controller.open();

    expect(listSpy).toHaveBeenCalledWith('/host/C/BedrockServer/server.properties');
  });

  it('close(): resets selection state', () => {
    const controller = new FilePickerController({ apiClient: mockApiClient });
    (controller as any).selectedEntry = { name: 'test.properties', isPropertiesFile: true };
    (controller as any).selectedIndex = 2;

    controller.close();
    expect((controller as any).selectedEntry).toBeNull();
    expect((controller as any).selectedIndex).toBe(-1);
  });
});

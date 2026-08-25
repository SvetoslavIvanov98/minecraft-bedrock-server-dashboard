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
} from '../../src/frontend/scripts/file-picker.js';
import { ApiClient, ApiError } from '../../src/frontend/scripts/api.js';
import { FsEntry, FsDirectoryListing } from '../../src/frontend/scripts/types.js';

describe('Milestone 8 Challenger: Frontend File Picker Adversarial & Stress Suite', () => {
  // =========================================================================
  // 1. PURE UTILITY FUNCTIONS FUZZING & BOUNDARY CONDITIONS
  // =========================================================================
  describe('1. Pure Helper Functions Fuzzing & Stress', () => {
    describe('1.1 parseBreadcrumbs() Path Fuzzing', () => {
      it('handles null, undefined, and empty string arguments without throwing', () => {
        expect(parseBreadcrumbs('', '')).toEqual([]);
        expect(parseBreadcrumbs(null as any, null as any)).toEqual([]);
        expect(parseBreadcrumbs(undefined as any, undefined as any)).toEqual([]);
        expect(parseBreadcrumbs('', undefined as any)).toEqual([]);
        expect(parseBreadcrumbs(undefined as any, '')).toEqual([]);
      });

      it('parses deeply nested Windows paths (50+ subfolders) accurately', () => {
        const parts = Array.from({ length: 60 }, (_, i) => `folder_${i}`);
        const fullWinPath = `C:\\${parts.join('\\')}`;
        const crumbs = parseBreadcrumbs(fullWinPath, fullWinPath, ['C:']);

        expect(crumbs).toHaveLength(61);
        expect(crumbs[0]).toEqual({
          name: 'C:',
          path: 'C:\\',
          isDrive: true,
          isCurrent: false,
        });
        expect(crumbs[60].name).toBe('folder_59');
        expect(crumbs[60].isCurrent).toBe(true);
        expect(crumbs[60].path).toBe(fullWinPath);
      });

      it('parses deeply nested POSIX paths (50+ subfolders) accurately', () => {
        const parts = Array.from({ length: 50 }, (_, i) => `dir_${i}`);
        const fullPosixPath = `/${parts.join('/')}`;
        const crumbs = parseBreadcrumbs(fullPosixPath, fullPosixPath, ['/']);

        expect(crumbs).toHaveLength(51);
        expect(crumbs[0]).toEqual({
          name: '/',
          path: '/',
          isDrive: true,
          isCurrent: false,
        });
        expect(crumbs[50].name).toBe('dir_49');
        expect(crumbs[50].isCurrent).toBe(true);
        expect(crumbs[50].path).toBe(fullPosixPath);
      });

      it('handles Windows paths with mixed forward and backslashes', () => {
        const mixed = 'D:/Servers\\Minecraft/Bedrock\\worlds';
        const crumbs = parseBreadcrumbs(mixed, mixed, ['D:']);

        expect(crumbs).toHaveLength(5);
        expect(crumbs[0]).toEqual({ name: 'D:', path: 'D:\\', isDrive: true, isCurrent: false });
        expect(crumbs[1]).toEqual({ name: 'Servers', path: 'D:\\Servers\\', isDrive: false, isCurrent: false });
        expect(crumbs[2]).toEqual({ name: 'Minecraft', path: 'D:\\Servers\\Minecraft\\', isDrive: false, isCurrent: false });
        expect(crumbs[3]).toEqual({ name: 'Bedrock', path: 'D:\\Servers\\Minecraft\\Bedrock\\', isDrive: false, isCurrent: false });
        expect(crumbs[4]).toEqual({ name: 'worlds', path: 'D:\\Servers\\Minecraft\\Bedrock\\worlds', isDrive: false, isCurrent: true });
      });

      it('handles redundant and consecutive slashes without creating blank crumbs', () => {
        const redundantWin = 'C:\\\\\\Games\\\\\\BDS\\\\\\worlds';
        const crumbs = parseBreadcrumbs(redundantWin, redundantWin, ['C:']);

        expect(crumbs).toHaveLength(4);
        expect(crumbs.map((c) => c.name)).toEqual(['C:', 'Games', 'BDS', 'worlds']);
        expect(crumbs.some((c) => c.name === '')).toBe(false);

        const redundantPosix = '////var////bedrock////worlds////';
        const posixCrumbs = parseBreadcrumbs(redundantPosix, redundantPosix, ['/']);
        expect(posixCrumbs).toHaveLength(4);
        expect(posixCrumbs.map((c) => c.name)).toEqual(['/', 'var', 'bedrock', 'worlds']);
      });

      it('preserves multi-byte Unicode characters, spaces, and emojis in path segments', () => {
        const unicodePath = 'E:\\Minecraft 🎮\\Сервер 2026\\Мир #1 (Survival)\\server.properties';
        const crumbs = parseBreadcrumbs(unicodePath, unicodePath, ['E:']);

        expect(crumbs).toHaveLength(5);
        expect(crumbs[0].name).toBe('E:');
        expect(crumbs[1].name).toBe('Minecraft 🎮');
        expect(crumbs[2].name).toBe('Сервер 2026');
        expect(crumbs[3].name).toBe('Мир #1 (Survival)');
        expect(crumbs[4].name).toBe('server.properties');
        expect(crumbs[4].isCurrent).toBe(true);
      });

      it('prefers hostPath over currentPath for display purposes when both exist', () => {
        const currentPath = '/host/C/BedrockServer/server.properties';
        const hostPath = 'C:\\BedrockServer\\server.properties';
        const crumbs = parseBreadcrumbs(currentPath, hostPath, ['C:']);

        expect(crumbs).toHaveLength(3);
        expect(crumbs[0]).toEqual({ name: 'C:', path: 'C:\\', isDrive: true, isCurrent: false });
        expect(crumbs[1]).toEqual({ name: 'BedrockServer', path: 'C:\\BedrockServer\\', isDrive: false, isCurrent: false });
        expect(crumbs[2]).toEqual({ name: 'server.properties', path: 'C:\\BedrockServer\\server.properties', isDrive: false, isCurrent: true });
      });

      it('handles root paths correctly for both Windows and POSIX', () => {
        const winRoot = parseBreadcrumbs('C:\\', 'C:\\');
        expect(winRoot).toHaveLength(1);
        expect(winRoot[0]).toEqual({ name: 'C:', path: 'C:\\', isDrive: true, isCurrent: true });

        const posixRoot = parseBreadcrumbs('/', '/');
        expect(posixRoot).toHaveLength(1);
        expect(posixRoot[0]).toEqual({ name: '/', path: '/', isDrive: true, isCurrent: true });
      });
    });

    describe('1.2 filterDirectoryEntries() Search & Regex Robustness', () => {
      const mockEntries: FsEntry[] = [
        { name: 'server.properties', path: '/s/server.properties', hostPath: 'C:\\s\\server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 1024, modifiedAt: 1700000000000, accessible: true },
        { name: 'server.properties.bak', path: '/s/server.properties.bak', hostPath: 'C:\\s\\server.properties.bak', isDirectory: false, isFile: true, isPropertiesFile: false, size: 1024, modifiedAt: 1700000000000, accessible: true },
        { name: 'bedrock_server.exe', path: '/s/bedrock_server.exe', hostPath: 'C:\\s\\bedrock_server.exe', isDirectory: false, isFile: true, isPropertiesFile: false, size: 25000000, modifiedAt: 1700000000000, accessible: true },
        { name: 'worlds', path: '/s/worlds', hostPath: 'C:\\s\\worlds', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true },
        { name: 'World [Backup] (2026)', path: '/s/World [Backup] (2026)', hostPath: 'C:\\s\\World [Backup] (2026)', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true },
        { name: 'allowlist.json', path: '/s/allowlist.json', hostPath: 'C:\\s\\allowlist.json', isDirectory: false, isFile: true, isPropertiesFile: false, size: 50, modifiedAt: 1700000000000, accessible: true },
        { name: 'permissions.json', path: '/s/permissions.json', hostPath: 'C:\\s\\permissions.json', isDirectory: false, isFile: true, isPropertiesFile: false, size: 120, modifiedAt: 1700000000000, accessible: true },
        { name: 'Мир_Сервера', path: '/s/Мир_Сервера', hostPath: 'C:\\s\\Мир_Сервера', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true },
        { name: 'special+file$name^.txt', path: '/s/special+file$name^.txt', hostPath: 'C:\\s\\special+file$name^.txt', isDirectory: false, isFile: true, isPropertiesFile: false, size: 10, modifiedAt: 1700000000000, accessible: true },
      ];

      it('safely handles regex metacharacters without throwing regex syntax errors', () => {
        const regexQueries = [
          '.*',
          '[Backup]',
          '(2026)',
          '^server',
          '.properties$',
          'special+file',
          '$name^',
          '\\d+',
          '{1,3}',
          '???',
          '+++',
          '***',
          '([a-z]+)',
        ];

        for (const query of regexQueries) {
          expect(() => filterDirectoryEntries(mockEntries, query)).not.toThrow();
        }

        // Exact match with bracket
        const bracketFiltered = filterDirectoryEntries(mockEntries, '[backup]');
        expect(bracketFiltered).toHaveLength(1);
        expect(bracketFiltered[0].name).toBe('World [Backup] (2026)');

        // Exact match with plus/dollar/caret
        const specialFiltered = filterDirectoryEntries(mockEntries, '+file$');
        expect(specialFiltered).toHaveLength(1);
        expect(specialFiltered[0].name).toBe('special+file$name^.txt');
      });

      it('performs case-insensitive filtering across Latin and Unicode strings', () => {
        expect(filterDirectoryEntries(mockEntries, 'SERVER')).toHaveLength(3);
        expect(filterDirectoryEntries(mockEntries, 'SeRvEr.PrOpErTiEs')).toHaveLength(2);
        expect(filterDirectoryEntries(mockEntries, 'МИР')).toHaveLength(1);
        expect(filterDirectoryEntries(mockEntries, 'мир_сервера')).toHaveLength(1);
      });

      it('handles empty, whitespace-only, null, and undefined queries gracefully', () => {
        expect(filterDirectoryEntries(mockEntries, '')).toHaveLength(mockEntries.length);
        expect(filterDirectoryEntries(mockEntries, '   \t  ')).toHaveLength(mockEntries.length);
        expect(filterDirectoryEntries(mockEntries, null as any)).toHaveLength(mockEntries.length);
        expect(filterDirectoryEntries(mockEntries, undefined as any)).toHaveLength(mockEntries.length);
      });

      it('stress test: filters 5,000 entries efficiently without noticeable lag', () => {
        const largeEntryList: FsEntry[] = Array.from({ length: 5000 }, (_, i) => ({
          name: `item_${i % 2 === 0 ? 'server_config' : 'world_chunk'}_${i}.dat`,
          path: `/path/item_${i}.dat`,
          hostPath: `C:\\path\\item_${i}.dat`,
          isDirectory: i % 5 === 0,
          isFile: i % 5 !== 0,
          isPropertiesFile: i % 100 === 0,
          size: i * 1024,
          modifiedAt: 1700000000000 + i,
          accessible: true,
        }));

        const startTime = Date.now();
        const results = filterDirectoryEntries(largeEntryList, 'server_config_42');
        const elapsed = Date.now() - startTime;

        expect(elapsed).toBeLessThan(100);
        expect(results.length).toBeGreaterThan(0);
        expect(results.every((r) => r.name.includes('server_config_42'))).toBe(true);
      });
    });

    describe('1.3 sortDirectoryEntries() Hierarchical & Collation Stress', () => {
      it('strictly enforces 3-tier hierarchy: Folders first, Properties files second, Other files third', () => {
        const mixedEntries: FsEntry[] = [
          { name: 'z_other.log', path: '/z_other.log', isDirectory: false, isFile: true, isPropertiesFile: false, accessible: true },
          { name: 'a_other.txt', path: '/a_other.txt', isDirectory: false, isFile: true, isPropertiesFile: false, accessible: true },
          { name: 'z_folder', path: '/z_folder', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
          { name: 'a_folder', path: '/a_folder', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
          { name: 'z_config.properties', path: '/z_config.properties', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
          { name: 'a_config.properties', path: '/a_config.properties', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
          { name: 'locked_folder', path: '/locked_folder', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: false },
        ];

        const sorted = sortDirectoryEntries(mixedEntries);

        // Folders: indices 0..2
        expect(sorted[0].isDirectory).toBe(true);
        expect(sorted[1].isDirectory).toBe(true);
        expect(sorted[2].isDirectory).toBe(true);
        expect(sorted.slice(0, 3).map((e) => e.name)).toEqual(['a_folder', 'locked_folder', 'z_folder']);

        // Properties files: indices 3..4
        expect(sorted[3].isPropertiesFile).toBe(true);
        expect(sorted[4].isPropertiesFile).toBe(true);
        expect(sorted.slice(3, 5).map((e) => e.name)).toEqual(['a_config.properties', 'z_config.properties']);

        // Other files: indices 5..6
        expect(sorted[5].isDirectory).toBe(false);
        expect(sorted[5].isPropertiesFile).toBe(false);
        expect(sorted[6].isDirectory).toBe(false);
        expect(sorted[6].isPropertiesFile).toBe(false);
        expect(sorted.slice(5, 7).map((e) => e.name)).toEqual(['a_other.txt', 'z_other.log']);
      });

      it('applies natural numeric collation sorting within tiers (e.g. folder2 before folder10)', () => {
        const numberedEntries: FsEntry[] = [
          { name: 'folder10', path: '/f10', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
          { name: 'folder2', path: '/f2', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
          { name: 'folder1', path: '/f1', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
          { name: 'server10.properties', path: '/s10', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
          { name: 'server2.properties', path: '/s2', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
          { name: 'server1.properties', path: '/s1', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
        ];

        const sorted = sortDirectoryEntries(numberedEntries);

        expect(sorted.map((e) => e.name)).toEqual([
          'folder1',
          'folder2',
          'folder10',
          'server1.properties',
          'server2.properties',
          'server10.properties',
        ]);
      });

      it('does not mutate the original input array (pure function immutability)', () => {
        const original: FsEntry[] = [
          { name: 'b.txt', path: '/b.txt', isDirectory: false, isFile: true, isPropertiesFile: false, accessible: true },
          { name: 'a.txt', path: '/a.txt', isDirectory: false, isFile: true, isPropertiesFile: false, accessible: true },
        ];

        const originalNames = original.map((e) => e.name);
        const sorted = sortDirectoryEntries(original);

        expect(sorted.map((e) => e.name)).toEqual(['a.txt', 'b.txt']);
        expect(original.map((e) => e.name)).toEqual(originalNames);
      });
    });

    describe('1.4 formatFileSize() Extreme Numbers & Boundaries', () => {
      it('handles zero, negative numbers, NaN, and falsy values by returning "0 B"', () => {
        expect(formatFileSize(0)).toBe('0 B');
        expect(formatFileSize(-1)).toBe('0 B');
        expect(formatFileSize(-999999)).toBe('0 B');
        expect(formatFileSize(-Infinity)).toBe('0 B');
        expect(formatFileSize(NaN)).toBe('0 B');
        expect(formatFileSize(null as any)).toBe('0 B');
        expect(formatFileSize(undefined as any)).toBe('0 B');
      });

      it('formats byte boundaries accurately with appropriate units and decimals', () => {
        expect(formatFileSize(1)).toBe('1 B');
        expect(formatFileSize(512)).toBe('512 B');
        expect(formatFileSize(1023)).toBe('1023 B');
        expect(formatFileSize(1024)).toBe('1.0 KB');
        expect(formatFileSize(1536)).toBe('1.5 KB');
        expect(formatFileSize(1048576)).toBe('1.0 MB'); // 1 MB
        expect(formatFileSize(26214400)).toBe('25.0 MB'); // 25 MB
        expect(formatFileSize(1073741824)).toBe('1.0 GB'); // 1 GB
        expect(formatFileSize(5368709120)).toBe('5.0 GB'); // 5 GB
        expect(formatFileSize(1099511627776)).toBe('1.0 TB'); // 1 TB
      });
    });

    describe('1.5 formatModifiedDate() Boundary & NaN Stress', () => {
      it('returns placeholder "—" for 0, negative numbers, NaN, null, and undefined', () => {
        expect(formatModifiedDate(0)).toBe('—');
        expect(formatModifiedDate(-1)).toBe('—');
        expect(formatModifiedDate(-1700000000000)).toBe('—');
        expect(formatModifiedDate(NaN)).toBe('—');
        expect(formatModifiedDate(null as any)).toBe('—');
        expect(formatModifiedDate(undefined as any)).toBe('—');
      });

      it('formats valid epoch timestamps into non-empty localized strings', () => {
        const formatted = formatModifiedDate(1700000000000);
        expect(typeof formatted).toBe('string');
        expect(formatted).not.toBe('—');
        expect(formatted.length).toBeGreaterThan(5);

        const currentFormatted = formatModifiedDate(Date.now());
        expect(typeof currentFormatted).toBe('string');
        expect(currentFormatted).not.toBe('—');
      });
    });

    describe('1.6 escapeHtml() XSS Payload Escaping', () => {
      it('escapes dangerous HTML tags and attribute injection characters', () => {
        const xssPayloads = [
          '<script>alert("XSS")</script>',
          '"><img src=x onerror=alert(1)>',
          '<svg/onload=alert(document.domain)>',
          '\' onmouseover=\'alert(1)',
          'test & "demo" < > \' special',
        ];

        for (const payload of xssPayloads) {
          const escaped = escapeHtml(payload);
          expect(escaped).not.toContain('<script>');
          expect(escaped).not.toContain('<img');
          expect(escaped).not.toContain('<svg');
          expect(escaped).not.toContain('"');
          expect(escaped).not.toContain('\'');
        }
      });
    });
  });

  // =========================================================================
  // 2. DIRECTORY CACHE ADVERSARIAL & STRESS TESTING
  // =========================================================================
  describe('2. DirectoryCache Store Lifecycle & Stress', () => {
    it('accurately expires cached entries after TTL window passes', () => {
      vi.useFakeTimers();
      try {
        const cache = new DirectoryCache(1000); // 1000ms TTL
        const mockListing: FsDirectoryListing = {
          success: true,
          currentPath: 'C:\\BDS',
          hostPath: 'C:\\BDS',
          parentPath: 'C:\\',
          parentHostPath: 'C:\\',
          isRoot: false,
          drives: ['C:'],
          entries: [],
          summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 },
        };

        cache.set('C:\\BDS', mockListing);
        expect(cache.has('C:\\BDS')).toBe(true);
        expect(cache.get('C:\\BDS')).toBe(mockListing);

        // Advance time partially (500ms) - still valid
        vi.advanceTimersByTime(500);
        expect(cache.has('C:\\BDS')).toBe(true);
        expect(cache.get('C:\\BDS')).toBe(mockListing);

        // Advance time past TTL (another 600ms -> 1100ms total) - expired
        vi.advanceTimersByTime(600);
        expect(cache.has('C:\\BDS')).toBe(false);
        expect(cache.get('C:\\BDS')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('refreshes timestamp when setting an existing key, extending its lifetime', () => {
      vi.useFakeTimers();
      try {
        const cache = new DirectoryCache(1000); // 1000ms TTL
        const mock1: any = { success: true, version: 1 };
        const mock2: any = { success: true, version: 2 };

        cache.set('C:\\BDS', mock1);

        // Advance 600ms (before expiry)
        vi.advanceTimersByTime(600);
        expect(cache.get('C:\\BDS')).toEqual(mock1);

        // Refresh entry with new data
        cache.set('C:\\BDS', mock2);

        // Advance another 600ms (total 1200ms from start, but only 600ms from mock2 set)
        vi.advanceTimersByTime(600);
        expect(cache.get('C:\\BDS')).toEqual(mock2);

        // Advance another 500ms (1100ms from mock2 set) - now expired
        vi.advanceTimersByTime(500);
        expect(cache.get('C:\\BDS')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('STRESS TEST: rapid burst churn with 1,000 unique paths', () => {
      const cache = new DirectoryCache(60000);
      const BURST_COUNT = 1000;

      const startTime = Date.now();
      for (let i = 0; i < BURST_COUNT; i++) {
        const mockListing: FsDirectoryListing = {
          success: true,
          currentPath: `C:\\Servers\\Instance_${i}`,
          hostPath: `C:\\Servers\\Instance_${i}`,
          parentPath: 'C:\\Servers',
          parentHostPath: 'C:\\Servers',
          isRoot: false,
          drives: ['C:'],
          entries: [],
          summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 },
        };
        cache.set(`C:\\Servers\\Instance_${i}`, mockListing);
      }

      const writeElapsed = Date.now() - startTime;
      expect(writeElapsed).toBeLessThan(100);

      // Read verification
      for (let i = 0; i < BURST_COUNT; i += 50) {
        expect(cache.has(`C:\\Servers\\Instance_${i}`)).toBe(true);
        expect(cache.get(`C:\\Servers\\Instance_${i}`)?.currentPath).toBe(`C:\\Servers\\Instance_${i}`);
      }

      // Selective deletion
      for (let i = 0; i < BURST_COUNT; i += 2) {
        cache.delete(`C:\\Servers\\Instance_${i}`);
      }

      // Verify half are deleted, half remain
      for (let i = 0; i < 20; i++) {
        if (i % 2 === 0) {
          expect(cache.has(`C:\\Servers\\Instance_${i}`)).toBe(false);
        } else {
          expect(cache.has(`C:\\Servers\\Instance_${i}`)).toBe(true);
        }
      }

      // Clear all
      cache.clear();
      expect(cache.get('C:\\Servers\\Instance_1')).toBeNull();
    });
  });

  // =========================================================================
  // 3. FILE PICKER CONTROLLER STATE MACHINE & API INTERACTION
  // =========================================================================
  describe('3. FilePickerController State Machine & Resiliency', () => {
    let mockApiClient: ApiClient;

    beforeEach(() => {
      mockApiClient = new ApiClient('/api');
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('navigateTo() caches directory listings and honors forceRefresh parameter', async () => {
      const mockListing: FsDirectoryListing = {
        success: true,
        currentPath: '/host/C/BedrockServer',
        hostPath: 'C:\\BedrockServer',
        parentPath: '/host/C',
        parentHostPath: 'C:\\',
        isRoot: false,
        drives: ['C:', 'D:'],
        entries: [
          { name: 'server.properties', path: '/host/C/BedrockServer/server.properties', hostPath: 'C:\\BedrockServer\\server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, size: 500, modifiedAt: 1700000000000, accessible: true },
          { name: 'worlds', path: '/host/C/BedrockServer/worlds', hostPath: 'C:\\BedrockServer\\worlds', isDirectory: true, isFile: false, isPropertiesFile: false, size: 0, modifiedAt: 1700000000000, accessible: true },
        ],
        summary: { totalEntries: 2, directoryCount: 1, fileCount: 1, propertiesFileCount: 1 },
      };

      const listSpy = vi.spyOn(mockApiClient, 'listFs').mockResolvedValue(mockListing);

      const controller = new FilePickerController({ apiClient: mockApiClient });

      // Initial navigation: calls API
      await controller.navigateTo('C:\\BedrockServer');
      expect(listSpy).toHaveBeenCalledTimes(1);

      // Repeat navigation to same path: served from cache
      await controller.navigateTo('C:\\BedrockServer');
      expect(listSpy).toHaveBeenCalledTimes(1);

      // Navigation by hostPath alias: served from cache
      await controller.navigateTo('/host/C/BedrockServer');
      expect(listSpy).toHaveBeenCalledTimes(1);

      // Force refresh: bypasses cache and re-queries API
      await controller.navigateTo('C:\\BedrockServer', true);
      expect(listSpy).toHaveBeenCalledTimes(2);
    });

    it('navigateTo() handles 403 Access Denied without throwing uncaught exceptions', async () => {
      const apiError = new ApiError('Access Denied', 403, undefined, 'EACCES', '/host/C/System', 'C:\\System');
      vi.spyOn(mockApiClient, 'listFs').mockRejectedValue(apiError);

      const controller = new FilePickerController({ apiClient: mockApiClient });
      await expect(controller.navigateTo('C:\\System')).resolves.not.toThrow();
    });

    it('navigateTo() handles 404 ENOENT without throwing uncaught exceptions', async () => {
      const apiError = new ApiError('Directory not found', 404, undefined, 'ENOENT', '/host/C/Ghost', 'C:\\Ghost');
      vi.spyOn(mockApiClient, 'listFs').mockRejectedValue(apiError);

      const controller = new FilePickerController({ apiClient: mockApiClient });
      await expect(controller.navigateTo('C:\\Ghost')).resolves.not.toThrow();
    });

    it('navigateTo() handles 500 Internal Error / generic network failure gracefully', async () => {
      vi.spyOn(mockApiClient, 'listFs').mockRejectedValue(new Error('Network disconnected'));

      const controller = new FilePickerController({ apiClient: mockApiClient });
      await expect(controller.navigateTo('C:\\BDS')).resolves.not.toThrow();
    });

    it('navigateUp() navigates to parentPath when available and does nothing when at root', async () => {
      const mockSubListing: FsDirectoryListing = {
        success: true,
        currentPath: '/host/C/BDS/worlds',
        hostPath: 'C:\\BDS\\worlds',
        parentPath: '/host/C/BDS',
        parentHostPath: 'C:\\BDS',
        isRoot: false,
        drives: ['C:'],
        entries: [],
        summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 },
      };

      const mockParentListing: FsDirectoryListing = {
        success: true,
        currentPath: '/host/C/BDS',
        hostPath: 'C:\\BDS',
        parentPath: '/host/C',
        parentHostPath: 'C:\\',
        isRoot: false,
        drives: ['C:'],
        entries: [],
        summary: { totalEntries: 0, directoryCount: 0, fileCount: 0, propertiesFileCount: 0 },
      };

      const listSpy = vi.spyOn(mockApiClient, 'listFs')
        .mockResolvedValueOnce(mockSubListing)
        .mockResolvedValueOnce(mockParentListing);

      const controller = new FilePickerController({ apiClient: mockApiClient });
      await controller.navigateTo('/host/C/BDS/worlds');
      expect(listSpy).toHaveBeenNthCalledWith(1, '/host/C/BDS/worlds');

      await controller.navigateUp();
      expect(listSpy).toHaveBeenNthCalledWith(2, '/host/C/BDS');
    });

    it('confirmSelection() succeeds for valid .properties file and updates configuration', async () => {
      const mockResult = {
        success: true as const,
        message: 'Properties path updated successfully',
        path: '/host/C/BDS/server.properties',
        hostPath: 'C:\\BDS\\server.properties',
        properties: { 'server-name': 'Challenger BDS' },
        raw: 'server-name=Challenger BDS\n',
      };

      const setSpy = vi.spyOn(mockApiClient, 'setPropertiesPath').mockResolvedValue(mockResult);
      const onSelectCallback = vi.fn();

      const controller = new FilePickerController({
        apiClient: mockApiClient,
        onSelect: onSelectCallback,
      });

      // Set valid properties entry
      (controller as any).selectedEntry = {
        name: 'server.properties',
        path: '/host/C/BDS/server.properties',
        hostPath: 'C:\\BDS\\server.properties',
        isPropertiesFile: true,
        isDirectory: false,
        isFile: true,
        accessible: true,
      };

      await controller.confirmSelection();

      expect(setSpy).toHaveBeenCalledWith('/host/C/BDS/server.properties');
      expect(onSelectCallback).toHaveBeenCalledWith('/host/C/BDS/server.properties', 'C:\\BDS\\server.properties');
    });

    it('confirmSelection() rejects attempts to confirm folders or non-properties files', async () => {
      const setSpy = vi.spyOn(mockApiClient, 'setPropertiesPath');
      const onSelectCallback = vi.fn();

      const controller = new FilePickerController({
        apiClient: mockApiClient,
        onSelect: onSelectCallback,
      });

      // Attempt 1: Folder
      (controller as any).selectedEntry = {
        name: 'worlds',
        path: '/host/C/BDS/worlds',
        hostPath: 'C:\\BDS\\worlds',
        isPropertiesFile: false,
        isDirectory: true,
        isFile: false,
        accessible: true,
      };
      await controller.confirmSelection();
      expect(setSpy).not.toHaveBeenCalled();
      expect(onSelectCallback).not.toHaveBeenCalled();

      // Attempt 2: Executable file
      (controller as any).selectedEntry = {
        name: 'bedrock_server.exe',
        path: '/host/C/BDS/bedrock_server.exe',
        hostPath: 'C:\\BDS\\bedrock_server.exe',
        isPropertiesFile: false,
        isDirectory: false,
        isFile: true,
        accessible: true,
      };
      await controller.confirmSelection();
      expect(setSpy).not.toHaveBeenCalled();
      expect(onSelectCallback).not.toHaveBeenCalled();

      // Attempt 3: null selection
      (controller as any).selectedEntry = null;
      await controller.confirmSelection();
      expect(setSpy).not.toHaveBeenCalled();
      expect(onSelectCallback).not.toHaveBeenCalled();
    });

    it('confirmSelection() handles API failure during path update without unhandled rejection', async () => {
      vi.spyOn(mockApiClient, 'setPropertiesPath').mockRejectedValue(new Error('Permission denied writing config'));

      const controller = new FilePickerController({ apiClient: mockApiClient });
      (controller as any).selectedEntry = {
        name: 'server.properties',
        path: '/host/C/BDS/server.properties',
        hostPath: 'C:\\BDS\\server.properties',
        isPropertiesFile: true,
        isDirectory: false,
        isFile: true,
        accessible: true,
      };

      await expect(controller.confirmSelection()).resolves.not.toThrow();
    });

    it('handleSearch() updates searchQuery and filters rawEntries correctly', () => {
      const controller = new FilePickerController({ apiClient: mockApiClient });

      (controller as any).rawEntries = [
        { name: 'server.properties', path: '/s/server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
        { name: 'worlds', path: '/s/worlds', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
        { name: 'bedrock_server.exe', path: '/s/bedrock_server.exe', isDirectory: false, isFile: true, isPropertiesFile: false, accessible: true },
      ];

      controller.handleSearch('world');
      expect((controller as any).filteredEntries).toHaveLength(1);
      expect((controller as any).filteredEntries[0].name).toBe('worlds');

      controller.handleSearch('   ');
      expect((controller as any).filteredEntries).toHaveLength(3);
    });

    it('selectIndex() bounds checking and selection assignment', () => {
      const controller = new FilePickerController({ apiClient: mockApiClient });

      (controller as any).filteredEntries = [
        { name: 'server.properties', path: '/s/server.properties', isDirectory: false, isFile: true, isPropertiesFile: true, accessible: true },
        { name: 'worlds', path: '/s/worlds', isDirectory: true, isFile: false, isPropertiesFile: false, accessible: true },
      ];

      // Valid index
      controller.selectIndex(0);
      expect((controller as any).selectedIndex).toBe(0);
      expect((controller as any).selectedEntry?.name).toBe('server.properties');

      // Negative index (ignored)
      controller.selectIndex(-5);
      expect((controller as any).selectedIndex).toBe(0);

      // Out of range index (ignored)
      controller.selectIndex(100);
      expect((controller as any).selectedIndex).toBe(0);
    });
  });
});

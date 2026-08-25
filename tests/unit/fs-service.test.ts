import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  FsService,
  FsError,
  FsAccessDeniedError,
  FsNotFoundError,
  FsNotDirectoryError,
  FsInvalidPathError,
} from '../../src/backend/services/fs-service.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';

describe('FsService Unit Tests', () => {
  let tempDir: string;
  let fsService: FsService;
  let propertiesService: PropertiesService;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fs-unit-test-'));
    fsService = new FsService({ isContainer: false });
    propertiesService = new PropertiesService();
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  describe('Path Sanitization & Error Handling', () => {
    it('sanitizes normal paths and trims whitespace', () => {
      expect(fsService.sanitizePath('  C:\\Games\\BDS  ')).toBe('C:\\Games\\BDS');
      expect(fsService.sanitizePath('  /host/C/Games  ')).toBe('/host/C/Games');
    });

    it('rejects paths containing null bytes with FsInvalidPathError', () => {
      expect(() => fsService.sanitizePath('C:\\Games\\\0evil.properties')).toThrowError(FsInvalidPathError);
      expect(() => fsService.sanitizePath('C:\\Games\\%00evil.properties')).toThrowError(FsInvalidPathError);
    });

    it('strips Windows extended path prefixes', () => {
      expect(fsService.sanitizePath('\\\\?\\C:\\Games\\BDS')).toBe('C:\\Games\\BDS');
      expect(fsService.sanitizePath('\\\\.\\C:\\Games\\BDS')).toBe('C:\\Games\\BDS');
    });

    it('normalizes leading slash before Windows drive letters', () => {
      expect(fsService.sanitizePath('/C:/Games/BDS')).toBe('C:/Games/BDS');
    });

    it('handles empty or non-string inputs safely', () => {
      expect(fsService.sanitizePath('')).toBe('');
      expect(fsService.sanitizePath(null as any)).toBe('');
      expect(fsService.sanitizePath(undefined as any)).toBe('');
    });
  });

  describe('Path Mapping: Host <-> Container Translation', () => {
    it('translates Windows host path to container path in container mode', () => {
      const containerFs = new FsService({ hostMountDir: '/host', isContainer: true });
      expect(containerFs.toLocalPath('C:\\Games\\BDS\\server.properties')).toBe('/host/C/Games/BDS/server.properties');
      expect(containerFs.toLocalPath('D:/Minecraft/bedrock')).toBe('/host/D/Minecraft/bedrock');
      expect(containerFs.toLocalPath('C:')).toBe('/host/C');
      expect(containerFs.toLocalPath('C:\\')).toBe('/host/C');
      expect(containerFs.toLocalPath('c:/')).toBe('/host/C');
    });

    it('sandboxes traversal attempts so .. cannot escape drive mount in container mode', () => {
      const containerFs = new FsService({ hostMountDir: '/host', isContainer: true });
      expect(containerFs.toLocalPath('C:\\Games\\..\\..\\..\\Windows')).toBe('/host/C/Windows');
      expect(containerFs.toLocalPath('/host/C/../../../../etc/passwd')).toBe('/host/C/etc/passwd');
    });

    it('translates container path to host path for display and BDS configuration', () => {
      const containerFs = new FsService({ hostMountDir: '/host', isContainer: true });
      expect(containerFs.toHostPath('/host/C/Games/BDS/server.properties')).toBe('C:\\Games\\BDS\\server.properties');
      expect(containerFs.toHostPath('/host/D/Minecraft/bedrock')).toBe('D:\\Minecraft\\bedrock');
      expect(containerFs.toHostPath('/host/C')).toBe('C:\\');
      expect(containerFs.toHostPath('/host/C/')).toBe('C:\\');
    });

    it('formats Windows drive paths cleanly on Windows platform', () => {
      const winFs = new FsService({ isContainer: false, platform: 'win32' });
      expect(winFs.toLocalPath('C:\\Games\\BDS\\server.properties')).toBe('C:\\Games\\BDS\\server.properties');
      expect(winFs.toLocalPath('/host/C/Games/BDS')).toBe('C:\\Games\\BDS');
      expect(winFs.toHostPath('C:/Games/BDS')).toBe('C:\\Games\\BDS');
    });

    it('handles native POSIX paths correctly', () => {
      const posixFs = new FsService({ isContainer: false, platform: 'linux' });
      expect(posixFs.toLocalPath('/var/minecraft/server.properties')).toBe('/var/minecraft/server.properties');
      expect(posixFs.toHostPath('/var/minecraft/server.properties')).toBe('/var/minecraft/server.properties');
    });
  });

  describe('Parent Path & Root Path Detection', () => {
    it('calculates parent path correctly across directories', () => {
      const containerFs = new FsService({ hostMountDir: '/host', isContainer: true });
      expect(containerFs.getParentPath('/host/C/Games/BDS')).toBe('/host/C/Games');
      expect(containerFs.getParentPath('/host/C/Games')).toBe('/host/C');

      const winFs = new FsService({ isContainer: false, platform: 'win32' });
      expect(winFs.getParentPath('C:\\Games\\BDS')).toBe('C:\\Games');
      expect(winFs.getParentPath('C:\\Games')).toBe('C:\\');
    });

    it('returns null or boundary when at drive or filesystem root', () => {
      const containerFs = new FsService({ hostMountDir: '/host', isContainer: true });
      expect(containerFs.getParentPath('/host')).toBeNull();
      expect(containerFs.getParentPath('/')).toBeNull();
      expect(containerFs.getParentPath('C:\\')).toBeNull();
      expect(containerFs.getParentPath('C:')).toBeNull();

      expect(containerFs.isRootPath('C:')).toBe(true);
      expect(containerFs.isRootPath('C:\\')).toBe(true);
      expect(containerFs.isRootPath('/host/C')).toBe(true);
      expect(containerFs.isRootPath('/host')).toBe(true);
      expect(containerFs.isRootPath('/')).toBe(true);
      expect(containerFs.isRootPath('/host/C/Games')).toBe(false);
    });
  });

  describe('Drive Enumeration', () => {
    it('enumerates mounted container drives from host mount directory', async () => {
      const simulatedHostDir = path.join(tempDir, 'host');
      await fs.mkdir(path.join(simulatedHostDir, 'C'), { recursive: true });
      await fs.mkdir(path.join(simulatedHostDir, 'D'), { recursive: true });

      const containerFs = new FsService({
        hostMountDir: simulatedHostDir,
        isContainer: true,
      });

      const drives = await containerFs.getDrives();
      expect(drives).toEqual(['C:', 'D:']);
    });

    it('returns fallback drives if host mount directory is empty or missing', async () => {
      const missingHostDir = path.join(tempDir, 'nonexistent_host');
      const containerFs = new FsService({
        hostMountDir: missingHostDir,
        isContainer: true,
      });

      const drives = await containerFs.getDrives();
      expect(drives).toEqual(['C:', 'D:']);
    });

    it('returns available drives on Windows platform', async () => {
      const winFs = new FsService({ isContainer: false, platform: 'win32' });
      const drives = await winFs.getDrives();
      expect(Array.isArray(drives)).toBe(true);
      expect(drives.length).toBeGreaterThanOrEqual(1);
      expect(drives[0]).toMatch(/^[A-Z]:$/);
    });

    it('returns root drive on POSIX platform', async () => {
      const linuxFs = new FsService({ isContainer: false, platform: 'linux' });
      const drives = await linuxFs.getDrives();
      expect(drives).toEqual(['/']);
    });
  });

  describe('Directory Listing & Natural Sorting', () => {
    it('lists directory with folders first and natural alphabetical sorting', async () => {
      // Create directories with numeric names
      await fs.mkdir(path.join(tempDir, 'world_10'));
      await fs.mkdir(path.join(tempDir, 'world_2'));
      await fs.mkdir(path.join(tempDir, 'world_1'));
      await fs.mkdir(path.join(tempDir, 'logs'));

      // Create files
      await fs.writeFile(path.join(tempDir, 'allowlist.json'), '[]');
      await fs.writeFile(path.join(tempDir, 'server.properties'), 'server-name=BDS');
      await fs.writeFile(path.join(tempDir, 'bedrock_server.exe'), 'binary');
      await fs.writeFile(path.join(tempDir, 'SERVER.PROPERTIES.bak'), 'bak');

      const result = await fsService.listDirectory(tempDir);

      expect(result.success).toBe(true);
      expect(result.summary.totalEntries).toBe(8);
      expect(result.summary.directoryCount).toBe(4);
      expect(result.summary.fileCount).toBe(4);
      expect(result.summary.propertiesFileCount).toBe(1);

      // Verify directory entries come first, sorted naturally: logs, world_1, world_2, world_10
      const dirNames = result.entries.filter((e) => e.isDirectory).map((e) => e.name);
      expect(dirNames).toEqual(['logs', 'world_1', 'world_2', 'world_10']);

      // Verify file entries come next, sorted naturally
      const fileNames = result.entries.filter((e) => e.isFile).map((e) => e.name);
      expect(fileNames).toEqual(['allowlist.json', 'bedrock_server.exe', 'server.properties', 'SERVER.PROPERTIES.bak']);
    });

    it('identifies case-insensitive .properties files accurately', async () => {
      await fs.writeFile(path.join(tempDir, 'server.properties'), 'server-name=1');
      await fs.writeFile(path.join(tempDir, 'CUSTOM.PROPERTIES'), 'server-name=2');
      await fs.writeFile(path.join(tempDir, 'test.properties.txt'), 'text');
      await fs.mkdir(path.join(tempDir, 'folder.properties'));

      const result = await fsService.listDirectory(tempDir);

      const serverProp = result.entries.find((e) => e.name === 'server.properties');
      const customProp = result.entries.find((e) => e.name === 'CUSTOM.PROPERTIES');
      const txtFile = result.entries.find((e) => e.name === 'test.properties.txt');
      const folderProp = result.entries.find((e) => e.name === 'folder.properties');

      expect(serverProp?.isPropertiesFile).toBe(true);
      expect(customProp?.isPropertiesFile).toBe(true);
      expect(txtFile?.isPropertiesFile).toBe(false);
      expect(folderProp?.isPropertiesFile).toBe(false);
      expect(folderProp?.isDirectory).toBe(true);
    });

    it('extracts metadata including size and modifiedAt', async () => {
      const filePath = path.join(tempDir, 'server.properties');
      const content = 'server-name=TestServer\nmax-players=10\n';
      await fs.writeFile(filePath, content, 'utf-8');

      const result = await fsService.listDirectory(tempDir);
      const entry = result.entries.find((e) => e.name === 'server.properties');

      expect(entry).toBeDefined();
      expect(entry?.size).toBe(Buffer.byteLength(content, 'utf-8'));
      expect(entry?.modifiedAt).toBeGreaterThan(0);
      expect(entry?.accessible).toBe(true);
      expect(entry?.extension).toBe('.properties');
    });

    it('throws FsNotFoundError (404) when target directory does not exist', async () => {
      const missingPath = path.join(tempDir, 'nonexistent_subfolder');
      await expect(fsService.listDirectory(missingPath)).rejects.toThrowError(FsNotFoundError);

      try {
        await fsService.listDirectory(missingPath);
      } catch (err: any) {
        expect(err.statusCode).toBe(404);
        expect(err.code).toBe('ENOENT');
      }
    });

    it('throws FsNotDirectoryError (400) when target path is a regular file', async () => {
      const filePath = path.join(tempDir, 'test.txt');
      await fs.writeFile(filePath, 'hello');

      await expect(fsService.listDirectory(filePath)).rejects.toThrowError(FsNotDirectoryError);

      try {
        await fsService.listDirectory(filePath);
      } catch (err: any) {
        expect(err.statusCode).toBe(400);
        expect(err.code).toBe('ENOTDIR');
      }
    });

    it('isolates single-file stat failure with accessible: false without failing directory listing', async () => {
      await fs.writeFile(path.join(tempDir, 'normal_file.txt'), 'readable');
      await fs.writeFile(path.join(tempDir, 'locked_file.sys'), 'locked');

      const mockFs: typeof fs = {
        ...fs,
        stat: async (targetPath: any, options?: any) => {
          if (String(targetPath).includes('locked_file.sys')) {
            const err: any = new Error('Permission denied');
            err.code = 'EACCES';
            throw err;
          }
          return fs.stat(targetPath, options);
        },
      };

      const resilientFsService = new FsService({ isContainer: false, fsPromises: mockFs });
      const result = await resilientFsService.listDirectory(tempDir);
      expect(result.success).toBe(true);
      expect(result.entries.length).toBe(2);

      const normalEntry = result.entries.find((e) => e.name === 'normal_file.txt');
      const lockedEntry = result.entries.find((e) => e.name === 'locked_file.sys');

      expect(normalEntry?.accessible).toBe(true);
      expect(lockedEntry?.accessible).toBe(false);
      expect(lockedEntry?.error).toBe('EACCES');
    });

    it('throws FsAccessDeniedError (403) when target directory readdir throws EACCES', async () => {
      const mockFs: typeof fs = {
        ...fs,
        readdir: (async () => {
          const err: any = new Error('Permission denied');
          err.code = 'EACCES';
          throw err;
        }) as any,
      };

      const restrictedFsService = new FsService({ isContainer: false, fsPromises: mockFs });
      await expect(restrictedFsService.listDirectory(tempDir)).rejects.toThrowError(FsAccessDeniedError);
    });
  });

  describe('Current Path Info & Properties Validation', () => {
    it('returns current path info with exists: true for existing file', async () => {
      const propPath = path.join(tempDir, 'server.properties');
      await fs.writeFile(propPath, 'server-name=MyServer');

      const info = await fsService.getCurrentPathInfo(propPath);
      expect(info.success).toBe(true);
      expect(info.exists).toBe(true);
      expect(info.currentPath).toBe(propPath.replace(/\\/g, '/'));
    });

    it('returns current path info with exists: false for non-existent file', async () => {
      const propPath = path.join(tempDir, 'missing.properties');
      const info = await fsService.getCurrentPathInfo(propPath);
      expect(info.success).toBe(true);
      expect(info.exists).toBe(false);
    });

    it('validates and loads valid properties file', async () => {
      const propPath = path.join(tempDir, 'server.properties');
      await fs.writeFile(propPath, 'server-name=Valid Server\nmax-players=20\n');

      const res = await fsService.validateAndLoadProperties(propPath, propertiesService);
      expect(res.success).toBe(true);
      expect(res.properties['server-name']).toBe('Valid Server');
      expect(res.properties['max-players']).toBe('20');
      expect(res.raw).toContain('server-name=Valid Server');
    });

    it('rejects target path with IS_DIRECTORY (400) if it points to a folder', async () => {
      const folderPath = path.join(tempDir, 'some_folder');
      await fs.mkdir(folderPath);

      await expect(fsService.validateAndLoadProperties(folderPath, propertiesService)).rejects.toThrow();

      try {
        await fsService.validateAndLoadProperties(folderPath, propertiesService);
      } catch (err: any) {
        expect(err.statusCode).toBe(400);
        expect(err.code).toBe('IS_DIRECTORY');
      }
    });

    it('rejects empty or missing path with INVALID_PATH (400)', async () => {
      await expect(fsService.validateAndLoadProperties('', propertiesService)).rejects.toThrowError(FsInvalidPathError);
      await expect(fsService.validateAndLoadProperties('   ', propertiesService)).rejects.toThrowError(FsInvalidPathError);
    });
  });

  describe('Win32 & Node.js Error Code Mapping (UNKNOWN, ENODEV, EINVAL, EBADF, ENOSYS)', () => {
    it.each(['UNKNOWN', 'ENODEV', 'ENOSYS'])(
      'maps listDirectory stat error code %s on unmounted/non-existent drives to FsNotFoundError (404)',
      async (errorCode) => {
        const mockFs: typeof fs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`System error ${errorCode}`);
            err.code = errorCode;
            throw err;
          },
        };

        const service = new FsService({ isContainer: false, fsPromises: mockFs });
        try {
          await service.listDirectory('Z:\\NonExistentDrive');
          expect.fail('Should have thrown FsNotFoundError');
        } catch (err: any) {
          expect(err).toBeInstanceOf(FsNotFoundError);
          expect(err.statusCode).toBe(404);
          expect(err.code).toBe(errorCode);
        }
      }
    );

    it.each(['EINVAL', 'EBADF'])(
      'maps listDirectory stat error code %s to FsInvalidPathError (400)',
      async (errorCode) => {
        const mockFs: typeof fs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`System error ${errorCode}`);
            err.code = errorCode;
            throw err;
          },
        };

        const service = new FsService({ isContainer: false, fsPromises: mockFs });
        try {
          await service.listDirectory('Z:\\Invalid::Path');
          expect.fail('Should have thrown FsInvalidPathError');
        } catch (err: any) {
          expect(err).toBeInstanceOf(FsInvalidPathError);
          expect(err.statusCode).toBe(400);
          expect(err.code).toBe(errorCode);
        }
      }
    );

    it.each(['UNKNOWN', 'ENODEV', 'ENOSYS'])(
      'maps listDirectory readdir error code %s to FsNotFoundError (404)',
      async (errorCode) => {
        const mockFs: typeof fs = {
          ...fs,
          stat: async () => ({ isDirectory: () => true, isFile: () => false } as any),
          readdir: async () => {
            const err: any = new Error(`System error ${errorCode}`);
            err.code = errorCode;
            throw err;
          },
        };

        const service = new FsService({ isContainer: false, fsPromises: mockFs });
        try {
          await service.listDirectory(tempDir);
          expect.fail('Should have thrown FsNotFoundError');
        } catch (err: any) {
          expect(err).toBeInstanceOf(FsNotFoundError);
          expect(err.statusCode).toBe(404);
          expect(err.code).toBe(errorCode);
        }
      }
    );

    it.each(['EINVAL', 'EBADF'])(
      'maps listDirectory readdir error code %s to FsInvalidPathError (400)',
      async (errorCode) => {
        const mockFs: typeof fs = {
          ...fs,
          stat: async () => ({ isDirectory: () => true, isFile: () => false } as any),
          readdir: async () => {
            const err: any = new Error(`System error ${errorCode}`);
            err.code = errorCode;
            throw err;
          },
        };

        const service = new FsService({ isContainer: false, fsPromises: mockFs });
        try {
          await service.listDirectory(tempDir);
          expect.fail('Should have thrown FsInvalidPathError');
        } catch (err: any) {
          expect(err).toBeInstanceOf(FsInvalidPathError);
          expect(err.statusCode).toBe(400);
          expect(err.code).toBe(errorCode);
        }
      }
    );

    it('extractEntryMetadata cleanly captures Win32 error codes without throwing unhandled rejections', async () => {
      const mockDirents = [
        { name: 'device_busy.sys', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
        { name: 'unmounted_device.dat', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
      ];

      const mockFs: typeof fs = {
        ...fs,
        stat: async (targetPath: any) => {
          if (String(targetPath).includes('device_busy.sys')) {
            const err: any = new Error('Device busy');
            err.code = 'EBUSY';
            throw err;
          }
          if (String(targetPath).includes('unmounted_device.dat')) {
            const err: any = new Error('No such device');
            err.code = 'ENODEV';
            throw err;
          }
          return fs.stat(targetPath);
        },
        readdir: async () => mockDirents as any,
      };

      const service = new FsService({ isContainer: false, fsPromises: mockFs });
      const result = await service.listDirectory(tempDir);

      expect(result.success).toBe(true);
      expect(result.entries.length).toBe(2);

      const busyEntry = result.entries.find((e) => e.name === 'device_busy.sys');
      const nodevEntry = result.entries.find((e) => e.name === 'unmounted_device.dat');

      expect(busyEntry?.accessible).toBe(false);
      expect(busyEntry?.error).toBe('EBUSY');

      expect(nodevEntry?.accessible).toBe(false);
      expect(nodevEntry?.error).toBe('ENODEV');
    });

    it.each(['UNKNOWN', 'ENODEV', 'ENOSYS'])(
      'maps validateAndLoadProperties stat error code %s to FsNotFoundError (404)',
      async (errorCode) => {
        const mockFs: typeof fs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`System error ${errorCode}`);
            err.code = errorCode;
            throw err;
          },
        };

        const service = new FsService({ isContainer: false, fsPromises: mockFs });
        try {
          await service.validateAndLoadProperties('Z:\\server.properties', propertiesService);
          expect.fail('Should have thrown FsNotFoundError');
        } catch (err: any) {
          expect(err).toBeInstanceOf(FsNotFoundError);
          expect(err.statusCode).toBe(404);
          expect(err.code).toBe(errorCode);
        }
      }
    );

    it.each(['EINVAL', 'EBADF'])(
      'maps validateAndLoadProperties stat error code %s to FsInvalidPathError (400)',
      async (errorCode) => {
        const mockFs: typeof fs = {
          ...fs,
          stat: async () => {
            const err: any = new Error(`System error ${errorCode}`);
            err.code = errorCode;
            throw err;
          },
        };

        const service = new FsService({ isContainer: false, fsPromises: mockFs });
        try {
          await service.validateAndLoadProperties('Z:\\invalid::properties', propertiesService);
          expect.fail('Should have thrown FsInvalidPathError');
        } catch (err: any) {
          expect(err).toBeInstanceOf(FsInvalidPathError);
          expect(err.statusCode).toBe(400);
          expect(err.code).toBe(errorCode);
        }
      }
    );
  });
});

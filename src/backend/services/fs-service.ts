import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { PropertiesService } from './properties-service.js';

/**
 * Metadata entry for a file or directory on the host or container filesystem.
 */
export interface FsEntry {
  /** Name of the file or directory */
  name: string;
  /** Internal / container runtime absolute path (e.g. "/host/C/Games/BDS/server.properties") */
  path: string;
  /** Host-equivalent display path (e.g. "C:\Games\BDS\server.properties") */
  hostPath: string;
  /** Whether the entry is a directory (or symlink pointing to a directory) */
  isDirectory: boolean;
  /** Whether the entry is a regular file */
  isFile: boolean;
  /** Whether the entry is a symbolic link */
  isSymbolicLink?: boolean;
  /** Whether the entry is a .properties file (case-insensitive) */
  isPropertiesFile: boolean;
  /** File size in bytes (0 for directories or unreadable entries) */
  size: number;
  /** Last modification timestamp in milliseconds (mtimeMs, 0 if unreadable) */
  modifiedAt: number;
  /** Whether the item could be successfully read/stat'd */
  accessible: boolean;
  /** File extension including leading dot (e.g. ".properties", or "" for directories) */
  extension?: string;
  /** Diagnostic error code/message if metadata extraction was restricted */
  error?: string;
}

/**
 * Summary metrics of a directory listing.
 */
export interface FsDirectorySummary {
  totalEntries: number;
  directoryCount: number;
  fileCount: number;
  propertiesFileCount: number;
}

/**
 * Result structure returned by listDirectory.
 */
export interface FsDirectoryListing {
  success: true;
  currentPath: string;
  hostPath: string;
  parentPath: string | null;
  parentHostPath: string | null;
  isRoot: boolean;
  drives: string[];
  entries: FsEntry[];
  summary: FsDirectorySummary;
}

/**
 * Result structure for current active server properties path info.
 */
export interface CurrentPathResponse {
  success: true;
  currentPath: string;
  hostPath: string;
  exists: boolean;
}

/**
 * Result structure for setting a new properties path.
 */
export interface SetPropertiesPathResponse {
  success: true;
  message: string;
  path: string;
  hostPath: string;
  properties: Record<string, string>;
  raw: string;
}

/**
 * Base custom error class for filesystem operations with HTTP status code mapping.
 */
export class FsError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly path: string;
  public readonly hostPath?: string;

  constructor(
    message: string,
    code: string,
    statusCode: number,
    filePath: string,
    hostPath?: string
  ) {
    super(message);
    this.name = 'FsError';
    this.code = code;
    this.statusCode = statusCode;
    this.path = filePath;
    this.hostPath = hostPath;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Error thrown when permission is denied accessing a directory or file (HTTP 403).
 */
export class FsAccessDeniedError extends FsError {
  constructor(filePath: string, hostPath?: string, originalError?: string) {
    super(
      `Access Denied: You do not have permission to access '${hostPath || filePath}'${
        originalError ? ` (${originalError})` : ''
      }`,
      'EACCES',
      403,
      filePath,
      hostPath
    );
    this.name = 'FsAccessDeniedError';
  }
}

/**
 * Error thrown when a target directory or file does not exist (HTTP 404).
 */
export class FsNotFoundError extends FsError {
  constructor(filePath: string, hostPath?: string, code = 'ENOENT') {
    super(
      `Directory or file not found: '${hostPath || filePath}'`,
      code,
      404,
      filePath,
      hostPath
    );
    this.name = 'FsNotFoundError';
  }
}

/**
 * Error thrown when an operation expecting a directory encounters a regular file (HTTP 400).
 */
export class FsNotDirectoryError extends FsError {
  constructor(filePath: string, hostPath?: string) {
    super(
      `Path is a file, not a directory: '${hostPath || filePath}'`,
      'ENOTDIR',
      400,
      filePath,
      hostPath
    );
    this.name = 'FsNotDirectoryError';
  }
}

/**
 * Error thrown when a path string contains null bytes or illegal format (HTTP 400).
 */
export class FsInvalidPathError extends FsError {
  constructor(filePath: string, reason: string, code = 'INVALID_PATH') {
    super(
      `Invalid path '${filePath}': ${reason}`,
      code,
      400,
      filePath
    );
    this.name = 'FsInvalidPathError';
  }
}

/**
 * Configuration options for FsService.
 */
export interface FsServiceOptions {
  /** Root directory for container host mounts (default: '/host') */
  hostMountDir?: string;
  /** Whether the service is executing inside a container environment with host mounts */
  isContainer?: boolean;
  /** Override platform (e.g. 'win32', 'linux') for testing */
  platform?: NodeJS.Platform;
  /** Default directory path if none requested */
  defaultPath?: string;
  /** Optional custom/mock fs promises implementation for unit testing */
  fsPromises?: typeof fs;
}

/**
 * Service providing path mapping, drive enumeration, directory traversal,
 * error-resilient metadata extraction, and dynamic server.properties validation.
 */
export class FsService {
  private hostMountDir: string;
  private isContainerCached?: boolean;
  private customPlatform?: NodeJS.Platform;
  private defaultPath?: string;
  private fs: typeof fs;

  constructor(options: FsServiceOptions = {}) {
    this.hostMountDir = options.hostMountDir || '/host';
    this.isContainerCached = options.isContainer;
    this.customPlatform = options.platform;
    this.defaultPath = options.defaultPath;
    this.fs = options.fsPromises ?? fs;
  }

  /**
   * Detects whether running inside a Docker container with host mounts available.
   */
  public isContainer(): boolean {
    if (this.isContainerCached !== undefined) {
      return this.isContainerCached;
    }
    try {
      if (fsSync.existsSync(this.hostMountDir)) {
        const stat = fsSync.statSync(this.hostMountDir);
        this.isContainerCached = stat.isDirectory();
        return this.isContainerCached;
      }
    } catch {
      // Fallback
    }
    this.isContainerCached = process.env.DOCKER_CONTAINER === 'true' || process.env.CONTAINER_MODE === 'true';
    return this.isContainerCached;
  }

  /**
   * Gets the operating platform.
   */
  public getPlatform(): NodeJS.Platform {
    return this.customPlatform ?? process.platform;
  }

  /**
   * Sanitizes input path string: strips null bytes, control characters, trims whitespace.
   * Throws FsInvalidPathError on null bytes.
   */
  public sanitizePath(rawPath: string): string {
    if (rawPath === undefined || rawPath === null || typeof rawPath !== 'string') {
      return '';
    }

    if (rawPath.includes('\0') || /%00/i.test(rawPath)) {
      throw new FsInvalidPathError(rawPath, 'Path contains forbidden null bytes');
    }

    // Strip unprintable control characters (\x01-\x1F, \x7F)
    let cleaned = rawPath.replace(/[\x01-\x1F\x7F]/g, '').trim();

    // Strip Windows extended path prefixes (\\?\, \\.\)
    cleaned = cleaned.replace(/^\\\\[?.]\\/, '');

    // Normalize URL-decoded leading slash before Windows drive (e.g. "/C:/Games" -> "C:/Games")
    cleaned = cleaned.replace(/^\/([a-zA-Z]:)/, '$1');

    return cleaned;
  }

  /**
   * Translates any client input path (Windows host path, container path, relative path)
   * to the local filesystem path that Node.js fs APIs should access.
   */
  public toLocalPath(inputPath: string): string {
    const cleaned = this.sanitizePath(inputPath);
    if (!cleaned) {
      return this.defaultPath || process.cwd();
    }

    const isContainer = this.isContainer();
    const isWin32 = this.getPlatform() === 'win32';
    const hostMountDir = this.hostMountDir;

    // --- Case 1: Windows Drive Format (e.g. "C:\Games\BDS", "d:/servers", "C:", "C:\") ---
    const winDriveMatch = cleaned.match(/^([a-zA-Z]):(?:[\\/](.*))?$/);
    if (winDriveMatch) {
      const driveLetter = winDriveMatch[1].toUpperCase();
      const relativeSubPath = winDriveMatch[2] || '';

      if (isContainer) {
        // Sandboxed normalization: ensure '..' cannot escape drive root
        const posixSubPath = relativeSubPath.replace(/\\/g, '/');
        const normalizedSub = path.posix.normalize('/' + posixSubPath);
        const cleanSub = normalizedSub === '/' ? '' : normalizedSub;
        return path.posix.join(hostMountDir, driveLetter, cleanSub);
      } else if (isWin32) {
        const winSub = relativeSubPath.replace(/\//g, '\\');
        return path.win32.normalize(`${driveLetter}:\\${winSub}`);
      } else {
        // POSIX without host mount
        const posixSub = relativeSubPath.replace(/\\/g, '/');
        return path.posix.normalize(`/${driveLetter}/${posixSub}`);
      }
    }

    // --- Case 2: Container Host Format (e.g. "/host/C/Games", "/host/D", "/host/c/") ---
    const escapedMount = hostMountDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hostMountRegex = new RegExp(`^${escapedMount}\\/([a-zA-Z])(?:[\\/](.*))?$`, 'i');
    const hostMountMatch = cleaned.replace(/\\/g, '/').match(hostMountRegex);
    if (hostMountMatch) {
      const driveLetter = hostMountMatch[1].toUpperCase();
      const relativeSubPath = hostMountMatch[2] || '';

      if (isContainer) {
        const normalizedSub = path.posix.normalize('/' + relativeSubPath);
        const cleanSub = normalizedSub === '/' ? '' : normalizedSub;
        return path.posix.join(hostMountDir, driveLetter, cleanSub);
      } else if (isWin32) {
        const winSub = relativeSubPath.replace(/\//g, '\\');
        return path.win32.normalize(`${driveLetter}:\\${winSub}`);
      } else {
        return path.posix.normalize(cleaned.replace(/\\/g, '/'));
      }
    }

    // --- Case 3: Absolute POSIX Path (e.g. "/app/data", "/var/minecraft") ---
    if (cleaned.startsWith('/')) {
      return path.posix.normalize(cleaned.replace(/\\/g, '/'));
    }

    // --- Case 4: Relative Path ---
    return path.resolve(process.cwd(), cleaned);
  }

  /**
   * Alias for toLocalPath for backwards and container compatibility.
   */
  public toContainerPath(inputPath: string): string {
    return this.toLocalPath(inputPath);
  }

  /**
   * Translates an internal filesystem path into the host path formatted for UI display and BDS configs.
   * (e.g. "/host/C/Games/BDS/server.properties" -> "C:\Games\BDS\server.properties")
   */
  public toHostPath(internalFsPath: string): string {
    const cleaned = this.sanitizePath(internalFsPath);
    if (!cleaned) return '';

    const hostMountDir = this.hostMountDir;
    const posixClean = cleaned.replace(/\\/g, '/');

    // --- Case 1: Internal Container Host Mount Path (e.g. "/host/C/Games/BDS") ---
    const escapedMount = hostMountDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hostMountRegex = new RegExp(`^${escapedMount}\\/([a-zA-Z])(?:[\\/](.*))?$`, 'i');
    const hostMountMatch = posixClean.match(hostMountRegex);
    if (hostMountMatch) {
      const driveLetter = hostMountMatch[1].toUpperCase();
      const subPath = hostMountMatch[2] || '';
      const winSub = subPath ? subPath.replace(/\//g, '\\') : '';
      return winSub ? `${driveLetter}:\\${winSub}` : `${driveLetter}:\\`;
    }

    // --- Case 2: Direct Container /host Root ---
    if (posixClean === hostMountDir || posixClean === `${hostMountDir}/`) {
      return hostMountDir;
    }

    // --- Case 3: Native Windows Drive Path ---
    const winDriveMatch = cleaned.match(/^([a-zA-Z]):(?:[\\/](.*))?$/);
    if (winDriveMatch) {
      const driveLetter = winDriveMatch[1].toUpperCase();
      const subPath = winDriveMatch[2] || '';
      const winSub = subPath ? subPath.replace(/\//g, '\\') : '';
      return winSub ? `${driveLetter}:\\${winSub}` : `${driveLetter}:\\`;
    }

    // --- Case 4: Standard POSIX / Relative Path ---
    return posixClean;
  }

  /**
   * Calculates the parent directory path, returning null if already at filesystem or drive root.
   */
  public getParentPath(currentPath: string): string | null {
    const cleaned = this.sanitizePath(currentPath);
    if (!cleaned) return null;

    const hostMountDir = this.hostMountDir;
    const posixClean = cleaned.replace(/\\/g, '/').replace(/\/+$/, '');

    // --- Check if at Container Drive Root: /host/C or /host/C/ ---
    const escapedMount = hostMountDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const containerDriveRootRegex = new RegExp(`^${escapedMount}\\/([a-zA-Z])$`, 'i');
    if (containerDriveRootRegex.test(posixClean)) {
      return this.toHostPath(hostMountDir); // Or null if host mount is considered root
    }

    // --- Check if at Container /host Root or POSIX root ---
    if (posixClean === hostMountDir || posixClean === '' || posixClean === '/') {
      return null;
    }

    // --- Check if at Windows Drive Root: C:, C:\, C:/ ---
    if (/^[a-zA-Z]:[\\/]?$/i.test(cleaned)) {
      return null;
    }

    // --- Inside Container Host Path: /host/C/Games/BDS -> /host/C/Games ---
    const containerSubRegex = new RegExp(`^(${escapedMount}\\/[a-zA-Z])(?:[\\/](.+))?$`, 'i');
    const containerMatch = posixClean.match(containerSubRegex);
    if (containerMatch) {
      const driveBase = containerMatch[1];
      const sub = containerMatch[2];
      if (!sub || sub === '/') {
        return null;
      }
      const parentSub = path.posix.dirname('/' + sub);
      if (parentSub === '/' || parentSub === '.') {
        return driveBase;
      }
      return `${driveBase}${parentSub}`;
    }

    // --- Inside Windows Path: C:\Games\BDS -> C:\Games ---
    const winMatch = cleaned.match(/^([a-zA-Z]):[\\/](.+)$/);
    if (winMatch) {
      const driveLetter = winMatch[1].toUpperCase();
      const sub = winMatch[2].replace(/\//g, '\\').replace(/\\+$/, '');
      const parentSub = path.win32.dirname(`${driveLetter}:\\${sub}`);
      return parentSub;
    }

    // --- Standard POSIX Path ---
    const parent = path.posix.dirname(posixClean);
    return parent === posixClean ? null : parent;
  }

  /**
   * Checks whether a path is a root path (drive root or filesystem root).
   */
  public isRootPath(targetPath: string): boolean {
    const cleaned = this.sanitizePath(targetPath);
    if (!cleaned) return false;

    const hostMountDir = this.hostMountDir;
    const posixClean = cleaned.replace(/\\/g, '/');

    if (/^[a-zA-Z]:[\\/]?$/i.test(cleaned)) return true;

    const escapedMount = hostMountDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const containerDriveRegex = new RegExp(`^${escapedMount}\\/[a-zA-Z]\\/?$`, 'i');
    if (containerDriveRegex.test(posixClean)) return true;

    if (posixClean === '/' || posixClean === hostMountDir || posixClean === `${hostMountDir}/`) return true;

    return false;
  }

  /**
   * Enumerates available storage drives (e.g. ['C:', 'D:'] or ['/']).
   */
  public async getDrives(): Promise<string[]> {
    const isContainer = this.isContainer();
    const isWin32 = this.getPlatform() === 'win32';
    const hostMountDir = this.hostMountDir;

    // 1. Container Mode: Scan /host directory
    if (isContainer) {
      try {
        if (fsSync.existsSync(hostMountDir)) {
          const entries = await this.fs.readdir(hostMountDir, { withFileTypes: true });
          const drives: string[] = [];

          for (const entry of entries) {
            if (entry.isDirectory()) {
              const name = entry.name.toUpperCase();
              if (/^[A-Z]$/.test(name)) {
                drives.push(`${name}:`);
              } else {
                drives.push(entry.name);
              }
            }
          }

          if (drives.length > 0) {
            return drives.sort();
          }
        }
      } catch {
        // Fallback to default mapped drives
      }
      return ['C:', 'D:'];
    }

    // 2. Native Windows Mode: Rapid probe of local drive letters
    if (isWin32) {
      const letters = ['C', 'D', 'E', 'F', 'G'];
      const detected: string[] = [];
      for (const letter of letters) {
        try {
          if (fsSync.existsSync(`${letter}:\\`)) {
            detected.push(`${letter}:`);
          }
        } catch {
          // Inaccessible
        }
      }

      const cwdDrive = process.cwd().slice(0, 2).toUpperCase();
      if (/^[A-Z]:$/.test(cwdDrive) && !detected.includes(cwdDrive)) {
        detected.unshift(cwdDrive);
      }

      return detected.length > 0 ? detected.sort() : ['C:'];
    }

    // 3. Native POSIX Mode
    return ['/'];
  }

  /**
   * Alias for getDrives.
   */
  public async getAvailableDrives(): Promise<string[]> {
    return this.getDrives();
  }

  /**
   * Traverses and lists the contents of a directory with full permission resilience,
   * metadata extraction, and natural alphabetical sorting (directories first).
   */
  public async listDirectory(requestedPath?: string): Promise<FsDirectoryListing> {
    const drives = await this.getDrives();
    let localPath = requestedPath ? this.toLocalPath(requestedPath) : '';

    if (!localPath || localPath === '.') {
      if (this.defaultPath) {
        localPath = this.toLocalPath(this.defaultPath);
      } else if (this.isContainer() && fsSync.existsSync(this.hostMountDir)) {
        localPath = this.hostMountDir;
      } else if (this.getPlatform() === 'win32') {
        localPath = drives[0] ? `${drives[0]}\\` : 'C:\\';
      } else {
        localPath = '/';
      }
    }

    const hostPath = this.toHostPath(localPath);

    // 1. Verify existence and directory status of target directory
    let stat: fsSync.Stats;
    try {
      stat = await this.fs.stat(localPath);
    } catch (err: any) {
      const code = err?.code;
      if (code === 'ENOENT' || code === 'ENODEV' || code === 'UNKNOWN' || code === 'ENOSYS') {
        throw new FsNotFoundError(localPath, hostPath, code || 'ENOENT');
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new FsAccessDeniedError(localPath, hostPath, err.message);
      }
      if (code === 'EINVAL' || code === 'EBADF') {
        throw new FsInvalidPathError(localPath, err.message || 'Invalid path argument', code);
      }
      if (code === 'ENOTDIR') {
        throw new FsNotDirectoryError(localPath, hostPath);
      }
      throw err;
    }

    if (!stat.isDirectory()) {
      throw new FsNotDirectoryError(localPath, hostPath);
    }

    // 2. Read directory entries with withFileTypes: true
    let dirents: import('node:fs').Dirent[];
    try {
      dirents = await this.fs.readdir(localPath, { withFileTypes: true });
    } catch (err: any) {
      const code = err?.code;
      if (code === 'ENOENT' || code === 'ENODEV' || code === 'UNKNOWN' || code === 'ENOSYS') {
        throw new FsNotFoundError(localPath, hostPath, code || 'ENOENT');
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new FsAccessDeniedError(localPath, hostPath, err.message);
      }
      if (code === 'EINVAL' || code === 'EBADF') {
        throw new FsInvalidPathError(localPath, err.message || 'Invalid path argument', code);
      }
      if (code === 'ENOTDIR') {
        throw new FsNotDirectoryError(localPath, hostPath);
      }
      throw err;
    }

    // 3. Extract metadata per entry with isolated error handling & batching
    const entries = await this.processEntriesInBatches(dirents, localPath, hostPath);

    // 4. Sort entries: Directories first, then natural alphabetical
    const sortedEntries = this.sortEntries(entries);

    // 5. Calculate parent paths & isRoot
    const isRoot = this.isRootPath(localPath);
    const parentPath = isRoot ? null : this.getParentPath(localPath);
    const parentHostPath = parentPath ? this.toHostPath(parentPath) : null;

    // 6. Summary metrics
    const directoryCount = sortedEntries.filter((e) => e.isDirectory).length;
    const fileCount = sortedEntries.filter((e) => e.isFile).length;
    const propertiesFileCount = sortedEntries.filter((e) => e.isPropertiesFile).length;

    return {
      success: true,
      currentPath: localPath.replace(/\\/g, '/'),
      hostPath,
      parentPath: parentPath ? parentPath.replace(/\\/g, '/') : null,
      parentHostPath,
      isRoot,
      drives,
      entries: sortedEntries,
      summary: {
        totalEntries: sortedEntries.length,
        directoryCount,
        fileCount,
        propertiesFileCount,
      },
    };
  }

  /**
   * Safely extracts metadata for a single Dirent entry without throwing.
   */
  private async extractEntryMetadata(
    dirent: import('node:fs').Dirent,
    dirLocalPath: string,
    dirHostPath: string
  ): Promise<FsEntry> {
    const name = dirent?.name ?? '';
    const itemLocalPath = path.join(dirLocalPath, name);
    const itemHostPath = this.joinHostPath(dirHostPath, name);

    let isDir = false;
    let isFile = false;
    let isSymlink = false;
    try {
      isDir = typeof dirent?.isDirectory === 'function' ? dirent.isDirectory() : false;
      isFile = typeof dirent?.isFile === 'function' ? dirent.isFile() : false;
      isSymlink = typeof dirent?.isSymbolicLink === 'function' ? dirent.isSymbolicLink() : false;
    } catch {
      // Dirent method invocation failed
    }

    const ext = isFile ? path.extname(name).toLowerCase() : '';
    let size = 0;
    let modifiedAt = 0;
    let accessible = true;
    let error: string | undefined;

    try {
      if (isSymlink || isFile || isDir) {
        const stat = await this.fs.stat(itemLocalPath);
        isDir = stat.isDirectory();
        isFile = stat.isFile();
        size = isDir ? 0 : stat.size;
        modifiedAt = stat.mtimeMs;
      }
    } catch (err: any) {
      accessible = false;
      error = err?.code || (err instanceof Error ? err.message : String(err)) || 'Access error';
    }

    const isPropertiesFile = isFile && name.toLowerCase().endsWith('.properties');

    return {
      name,
      path: itemLocalPath.replace(/\\/g, '/'),
      hostPath: itemHostPath,
      isDirectory: isDir,
      isFile,
      isSymbolicLink: isSymlink,
      isPropertiesFile,
      size,
      modifiedAt: Math.round(modifiedAt),
      accessible,
      extension: ext,
      error,
    };
  }

  /**
   * Processes entries in chunks to prevent libuv thread pool starvation.
   */
  private async processEntriesInBatches(
    dirents: import('node:fs').Dirent[],
    dirLocalPath: string,
    dirHostPath: string,
    batchSize = 50
  ): Promise<FsEntry[]> {
    const results: FsEntry[] = [];
    for (let i = 0; i < dirents.length; i += batchSize) {
      const batch = dirents.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map((d) => this.extractEntryMetadata(d, dirLocalPath, dirHostPath))
      );
      results.push(...batchResults);
    }
    return results;
  }

  /**
   * Sorts FsEntries: directories first, then case-insensitive natural alphabetical order.
   */
  public sortEntries(entries: FsEntry[]): FsEntry[] {
    return entries.slice().sort((a, b) => {
      // 1. Directories come before regular files
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;

      // 2. Case-insensitive natural numeric sort
      const naturalCompare = a.name.localeCompare(b.name, undefined, {
        numeric: true,
        sensitivity: 'base',
      });

      if (naturalCompare !== 0) {
        return naturalCompare;
      }

      // 3. Exact case tie-breaker
      return a.name.localeCompare(b.name);
    });
  }

  /**
   * Retrieves info for the currently active server properties path.
   */
  public async getCurrentPathInfo(activePropertiesPath: string): Promise<CurrentPathResponse> {
    const localPath = this.toLocalPath(activePropertiesPath);
    let exists = false;
    try {
      await this.fs.access(localPath, fsSync.constants.F_OK);
      exists = true;
    } catch {
      // File does not exist
    }

    return {
      success: true,
      currentPath: localPath.replace(/\\/g, '/'),
      hostPath: this.toHostPath(localPath),
      exists,
    };
  }

  /**
   * Validates and loads properties from a new target path without modifying active config.
   */
  public async validateAndLoadProperties(
    inputPath: string,
    propertiesService: PropertiesService
  ): Promise<SetPropertiesPathResponse> {
    if (!inputPath || typeof inputPath !== 'string' || !inputPath.trim()) {
      throw new FsInvalidPathError(String(inputPath), "Field 'path' must be a non-empty string");
    }

    const localPath = this.toLocalPath(inputPath);
    const hostPath = this.toHostPath(localPath);

    let stat: fsSync.Stats;
    try {
      stat = await this.fs.stat(localPath);
    } catch (err: any) {
      const code = err?.code;
      if (code === 'ENOENT' || code === 'ENODEV' || code === 'UNKNOWN' || code === 'ENOSYS') {
        throw new FsNotFoundError(localPath, hostPath, code || 'ENOENT');
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new FsAccessDeniedError(localPath, hostPath, err.message);
      }
      if (code === 'EINVAL' || code === 'EBADF') {
        throw new FsInvalidPathError(localPath, err.message || 'Invalid path argument', code);
      }
      if (code === 'ENOTDIR') {
        throw new FsNotFoundError(localPath, hostPath, 'ENOTDIR');
      }
      throw err;
    }

    if (stat.isDirectory()) {
      throw new FsError(
        `Target path is a directory, expected a .properties file: ${hostPath}`,
        'IS_DIRECTORY',
        400,
        localPath,
        hostPath
      );
    }

    try {
      await this.fs.access(localPath, fsSync.constants.R_OK);
    } catch (err: any) {
      const code = err?.code;
      if (code === 'ENOENT' || code === 'ENODEV' || code === 'UNKNOWN' || code === 'ENOSYS') {
        throw new FsNotFoundError(localPath, hostPath, code || 'ENOENT');
      }
      if (code === 'EINVAL' || code === 'EBADF') {
        throw new FsInvalidPathError(localPath, err.message || 'Invalid path argument', code);
      }
      throw new FsAccessDeniedError(localPath, hostPath, err?.message);
    }

    const doc = await propertiesService.loadFromFile(localPath);

    return {
      success: true,
      message: 'Server properties path updated successfully',
      path: localPath.replace(/\\/g, '/'),
      hostPath,
      properties: doc.toObject(),
      raw: doc.serialize(),
    };
  }

  private joinHostPath(dirHostPath: string, name: string): string {
    if (dirHostPath.includes('\\') || /^[a-zA-Z]:/.test(dirHostPath)) {
      return dirHostPath.endsWith('\\') ? `${dirHostPath}${name}` : `${dirHostPath}\\${name}`;
    }
    return path.posix.join(dirHostPath, name);
  }
}

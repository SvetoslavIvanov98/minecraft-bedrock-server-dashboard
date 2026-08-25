import { Router, Request, Response, NextFunction } from 'express';
import * as path from 'node:path';
import { ServerConfig, defaultConfig } from '../config.js';
import { IRconClient } from '../rcon/types.js';
import { PlayerService, IPlayerService } from '../services/player-service.js';
import { ConsoleService } from '../services/console-service.js';
import { PropertiesService } from '../services/properties-service.js';
import { parseProperties } from '../services/properties-parser.js';
import { FsService, FsError } from '../services/fs-service.js';

export interface ApiRouterDependencies {
  config?: ServerConfig;
  rconClient?: IRconClient;
  playerService: IPlayerService;
  consoleService: ConsoleService;
  propertiesService?: PropertiesService;
  fsService?: FsService;
}

export function createApiRouter(deps: ApiRouterDependencies): Router {
  const router = Router();
  const config = deps.config ?? defaultConfig;
  const playerService = deps.playerService;
  const consoleService = deps.consoleService;
  const propertiesService = deps.propertiesService ?? new PropertiesService();
  const fsService = deps.fsService ?? new FsService();

  // --- GET /api/status ---
  router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = await playerService.getStatus();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  // --- GET /api/players ---
  router.get('/players', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const players = await playerService.getPlayers();
      res.json(players);
    } catch (err) {
      next(err);
    }
  });

  // --- POST /api/players/kick ---
  router.post('/players/kick', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { player, reason } = req.body ?? {};
      if (!player || typeof player !== 'string' || !player.trim()) {
        return res.status(400).json({
          success: false,
          error: "Field 'player' is required and must be a non-empty string",
        });
      }
      const result = await playerService.kickPlayer(player.trim(), reason);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- POST /api/players/ban ---
  router.post('/players/ban', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { player, reason } = req.body ?? {};
      if (!player || typeof player !== 'string' || !player.trim()) {
        return res.status(400).json({
          success: false,
          error: "Field 'player' is required and must be a non-empty string",
        });
      }
      const result = await playerService.banPlayer(player.trim(), reason);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- POST /api/players/unban ---
  router.post('/players/unban', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { player } = req.body ?? {};
      if (!player || typeof player !== 'string' || !player.trim()) {
        return res.status(400).json({
          success: false,
          error: "Field 'player' is required and must be a non-empty string",
        });
      }
      const result = await playerService.unbanPlayer(player.trim());
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- POST /api/players/whitelist ---
  router.post('/players/whitelist', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { action, player } = req.body ?? {};
      const validActions = ['add', 'remove', 'on', 'off', 'reload'] as const;

      if (!action || !validActions.includes(action)) {
        return res.status(400).json({
          success: false,
          error: `Field 'action' must be one of: ${validActions.join(', ')}`,
        });
      }

      if ((action === 'add' || action === 'remove') && (!player || typeof player !== 'string' || !player.trim())) {
        return res.status(400).json({
          success: false,
          error: `Field 'player' is required and must be a non-empty string for action '${action}'`,
        });
      }

      const result = await playerService.manageWhitelist(action, player ? player.trim() : undefined);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // --- GET /api/settings ---
  router.get('/settings', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await propertiesService.loadFromFile(config.serverPropertiesPath);
      res.json({
        success: true,
        properties: doc.toObject(),
        raw: doc.serialize(),
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown error';
      res.status(500).json({
        success: false,
        error: `Failed to read server properties: ${errorMsg}`,
      });
    }
  });

  // --- PUT /api/settings ---
  router.put('/settings', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetPropertiesPath = config.serverPropertiesPath;
      const { properties, raw } = req.body ?? {};

      const hasValidProperties = properties && typeof properties === 'object' && !Array.isArray(properties);
      const hasValidRaw = typeof raw === 'string';

      if (!hasValidProperties && !hasValidRaw) {
        return res.status(400).json({
          success: false,
          error: "Request body must contain either a valid 'properties' dictionary object or a 'raw' text string.",
        });
      }

      // Handle structured properties dictionary
      if (hasValidProperties) {
        const stringified: Record<string, string> = {};
        for (const [k, v] of Object.entries(properties)) {
          stringified[k] = String(v);
        }

        const validation = propertiesService.validateProperties(stringified);
        if (!validation.valid) {
          return res.status(400).json({
            success: false,
            error: 'Validation failed for one or more server properties',
            validationErrors: validation.errors,
          });
        }

        const doc = await propertiesService.loadFromFile(targetPropertiesPath);
        for (const [k, v] of Object.entries(stringified)) {
          doc.set(k, v);
        }
        await propertiesService.saveToFile(targetPropertiesPath, doc);

        return res.json({
          success: true,
          message: 'Settings updated successfully',
          properties: doc.toObject(),
          raw: doc.serialize(),
        });
      }

      // Handle raw properties text string
      if (hasValidRaw) {
        const doc = parseProperties(raw);
        const validation = propertiesService.validateProperties(doc.toObject());
        if (!validation.valid) {
          return res.status(400).json({
            success: false,
            error: 'Validation failed for raw server properties',
            validationErrors: validation.errors,
          });
        }

        await propertiesService.saveToFile(targetPropertiesPath, doc);

        return res.json({
          success: true,
          message: 'Settings updated successfully',
          properties: doc.toObject(),
          raw: doc.serialize(),
        });
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown error';
      res.status(500).json({
        success: false,
        error: `Failed to save server properties: ${errorMsg}`,
      });
    }
  });

  // --- GET /api/console/logs ---
  router.get('/console/logs', (req: Request, res: Response) => {
    const rawLimit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : undefined;
    const limitParam = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : undefined;
    const logs = consoleService.getRecentLogs(limitParam);
    res.json({ logs });
  });

  // --- POST /api/console/command ---
  router.post('/console/command', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { command } = req.body ?? {};
      if (!command || typeof command !== 'string' || !command.replace(/\0/g, '').trim()) {
        return res.status(400).json({
          success: false,
          error: "Field 'command' is required and must be a non-empty string",
        });
      }

      const result = await consoleService.executeCommand(command);
      res.json({
        success: result.success,
        output: result.output,
        command: result.command,
        error: result.error,
      });
    } catch (err) {
      next(err);
    }
  });

  // --- GET /api/fs/list ---
  router.get('/fs/list', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawPath = typeof req.query.path === 'string' ? req.query.path : undefined;
      let targetPath = rawPath;

      if (!targetPath || !targetPath.trim()) {
        try {
          const activePath = config.serverPropertiesPath;
          targetPath = path.dirname(path.resolve(activePath));
        } catch {
          targetPath = undefined;
        }
      }

      const listing = await fsService.listDirectory(targetPath);
      res.json(listing);
    } catch (err: unknown) {
      if (err instanceof FsError) {
        return res.status(err.statusCode).json({
          success: false,
          error: err.message,
          code: err.code,
          currentPath: err.path,
          hostPath: err.hostPath,
        });
      }

      const nodeErr = err as NodeJS.ErrnoException & { statusCode?: number };
      if (nodeErr.code === 'ENOENT' || nodeErr.code === 'ENODEV' || nodeErr.code === 'UNKNOWN' || nodeErr.code === 'ENOSYS') {
        return res.status(404).json({
          success: false,
          error: `Directory not found: ${nodeErr.path || req.query.path}`,
          code: nodeErr.code || 'ENOENT',
        });
      }
      if (nodeErr.code === 'EACCES' || nodeErr.code === 'EPERM') {
        return res.status(403).json({
          success: false,
          error: `Access Denied: ${nodeErr.path || req.query.path}`,
          code: 'EACCES',
        });
      }
      if (nodeErr.code === 'ENOTDIR') {
        return res.status(400).json({
          success: false,
          error: `Path is a file, not a directory: ${nodeErr.path || req.query.path}`,
          code: 'ENOTDIR',
        });
      }
      if (nodeErr.code === 'INVALID_PATH' || nodeErr.code === 'EINVAL' || nodeErr.code === 'EBADF' || nodeErr.statusCode === 400) {
        return res.status(400).json({
          success: false,
          error: nodeErr.message || 'Invalid path parameter',
          code: nodeErr.code || 'INVALID_PATH',
        });
      }
      next(err);
    }
  });

  // --- GET /api/fs/current-path ---
  router.get('/fs/current-path', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const info = await fsService.getCurrentPathInfo(config.serverPropertiesPath);
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  // --- Helper for setting properties path dynamically ---
  const handleSetPropertiesPath = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { path: newPath } = req.body ?? {};
      if (!newPath || typeof newPath !== 'string' || !newPath.trim()) {
        return res.status(400).json({
          success: false,
          error: "Field 'path' is required and must be a non-empty string",
          code: 'EMPTY_PATH',
        });
      }

      const result = await fsService.validateAndLoadProperties(newPath.trim(), propertiesService);

      // Dynamically update active configuration in-memory
      config.serverPropertiesPath = result.path;
      if (typeof playerService.setServerPropertiesPath === 'function') {
        playerService.setServerPropertiesPath(result.path);
      }

      res.json({
        success: true,
        message: 'Server properties path updated successfully',
        path: result.path,
        hostPath: result.hostPath,
        properties: result.properties,
        raw: result.raw,
      });
    } catch (err: unknown) {
      if (err instanceof FsError) {
        return res.status(err.statusCode).json({
          success: false,
          error: err.message,
          code: err.code,
          currentPath: err.path,
          hostPath: err.hostPath,
        });
      }

      const nodeErr = err as NodeJS.ErrnoException & { statusCode?: number };
      if (nodeErr.code === 'ENOENT' || nodeErr.code === 'ENODEV' || nodeErr.code === 'UNKNOWN' || nodeErr.code === 'ENOSYS') {
        return res.status(404).json({
          success: false,
          error: `Properties file not found: ${nodeErr.path || req.body?.path}`,
          code: nodeErr.code || 'ENOENT',
        });
      }
      if (nodeErr.code === 'EACCES' || nodeErr.code === 'EPERM') {
        return res.status(403).json({
          success: false,
          error: `Access denied to properties file: ${nodeErr.path || req.body?.path}`,
          code: 'EACCES',
        });
      }
      if (nodeErr.code === 'IS_DIRECTORY' || nodeErr.code === 'ENOTDIR') {
        return res.status(400).json({
          success: false,
          error: 'Target path is a directory, expected a .properties file',
          code: 'IS_DIRECTORY',
        });
      }
      if (nodeErr.code === 'INVALID_PATH' || nodeErr.code === 'EINVAL' || nodeErr.code === 'EBADF' || nodeErr.statusCode === 400) {
        return res.status(400).json({
          success: false,
          error: nodeErr.message || 'Invalid path format',
          code: nodeErr.code || 'INVALID_PATH',
        });
      }
      next(err);
    }
  };

  // --- POST /api/fs/set-properties-path ---
  router.post('/fs/set-properties-path', handleSetPropertiesPath);

  // --- PUT & POST /api/settings/path ---
  router.put('/settings/path', handleSetPropertiesPath);
  router.post('/settings/path', handleSetPropertiesPath);

  // --- POST /api/fs/set-allowlist-path ---
  router.post('/fs/set-allowlist-path', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { path: newPath } = req.body ?? {};
      if (!newPath || typeof newPath !== 'string' || !newPath.trim()) {
        return res.status(400).json({ success: false, error: "Field 'path' is required", code: 'EMPTY_PATH' });
      }

      const localPath = fsService.toLocalPath(newPath.trim());
      const hostPath = fsService.toHostPath(localPath);

      // Validate file exists and is readable
      const fs = await import('node:fs/promises');
      try {
        const stat = await fs.stat(localPath);
        if (stat.isDirectory()) {
          return res.status(400).json({ success: false, error: 'Path is a directory, expected a .json file', code: 'IS_DIRECTORY' });
        }
      } catch (err: any) {
        const code = err?.code;
        if (code === 'ENOENT') return res.status(404).json({ success: false, error: `File not found: ${hostPath}`, code });
        if (code === 'EACCES' || code === 'EPERM') return res.status(403).json({ success: false, error: `Access denied: ${hostPath}`, code });
        return res.status(400).json({ success: false, error: err.message, code: code || 'UNKNOWN' });
      }

      // Read and parse to validate it's valid JSON
      let entries: { name: string; xuid?: string }[] = [];
      try {
        const raw = await fs.readFile(localPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) throw new Error('allowlist.json must be a JSON array');
        entries = parsed;
      } catch (err: any) {
        return res.status(400).json({ success: false, error: `Invalid JSON in allowlist file: ${err.message}`, code: 'INVALID_JSON' });
      }

      // Update in-memory config and playerService
      config.allowlistPath = localPath;
      if (typeof (playerService as any).allowlistPath !== 'undefined') {
        (playerService as any).allowlistPath = localPath;
      }

      res.json({
        success: true,
        message: 'Allowlist path updated successfully',
        path: localPath.replace(/\\/g, '/'),
        hostPath,
        entries: entries.map((e) => (typeof e === 'object' && e !== null ? (e as any).name : String(e))).filter(Boolean),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

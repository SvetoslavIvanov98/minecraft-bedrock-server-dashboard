import express from 'express';
import cors from 'cors';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServerConfig, defaultConfig } from './config.js';
import { IRconClient } from './rcon/types.js';
import { IPlayerService } from './services/player-service.js';
import { ConsoleService } from './services/console-service.js';
import { PropertiesService } from './services/properties-service.js';
import { FsService } from './services/fs-service.js';
import { createApiRouter } from './routes/api.js';

export interface AppDependencies {
  config?: ServerConfig;
  rconClient?: IRconClient;
  playerService: IPlayerService;
  consoleService: ConsoleService;
  propertiesService?: PropertiesService;
  fsService?: FsService;
  publicDir?: string;
}

/**
 * Resolves the frontend static public directory in order of precedence:
 * 1. Explicitly supplied custom directory (if exists).
 * 2. Production build directory: `<cwd>/dist/frontend` (if index.html exists).
 * 3. Development source directory: `<cwd>/src/frontend` (if index.html exists).
 * 4. Relative to current module (for ESM distribution packages).
 * 5. Fallback default `<cwd>/dist/frontend`.
 */
export function resolvePublicDirectory(customDir?: string): string {
  if (customDir && fs.existsSync(customDir)) {
    return customDir;
  }

  const cwd = process.cwd();

  // Check <cwd>/dist/frontend (Production layout)
  const distFrontend = path.resolve(cwd, 'dist/frontend');
  if (fs.existsSync(path.join(distFrontend, 'index.html'))) {
    return distFrontend;
  }

  // Check <cwd>/src/frontend (Development source layout)
  const srcFrontend = path.resolve(cwd, 'src/frontend');
  if (fs.existsSync(path.join(srcFrontend, 'index.html'))) {
    return srcFrontend;
  }

  // Check relative to current module location
  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const relDist = path.resolve(currentDir, '../frontend');
    if (fs.existsSync(path.join(relDist, 'index.html'))) {
      return relDist;
    }
    const relSrc = path.resolve(currentDir, '../../src/frontend');
    if (fs.existsSync(path.join(relSrc, 'index.html'))) {
      return relSrc;
    }
  } catch {
    // Fallback if import.meta.url cannot be parsed
  }

  return distFrontend;
}

export function createApp(deps: AppDependencies): express.Express {
  const app = express();
  const config = deps.config ?? defaultConfig;
  const propertiesService = deps.propertiesService ?? new PropertiesService();

  // 1. Cross-Origin Resource Sharing
  app.use(cors());

  // 2. Body Parsers
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // 3. Static Assets (Frontend)
  const publicDir = resolvePublicDirectory(deps.publicDir);
  app.use(express.static(publicDir));

  // 4. REST API Router
  const apiRouter = createApiRouter({
    config,
    rconClient: deps.rconClient,
    playerService: deps.playerService,
    consoleService: deps.consoleService,
    propertiesService,
    fsService: deps.fsService,
  });
  app.use('/api', apiRouter);

  // 5. Unmatched API Routes (404)
  app.all(['/api', '/api/*'], (req, res) => {
    res.status(404).json({
      success: false,
      error: `API endpoint '${req.method} ${req.originalUrl || req.path}' not found`,
    });
  });

  // 6. SPA Route Fallback (serve index.html for frontend routing if not an API route)
  app.get('*', (req, res, next) => {
    const indexPath = path.join(publicDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath, (err) => {
        if (err) {
          next(err);
        }
      });
    } else {
      next();
    }
  });

  // 7. Global Error Handler
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const statusCode = err.status || err.statusCode || (err.message?.includes('RCON') ? 503 : 500);
    res.status(statusCode).json({
      success: false,
      error: err.message || 'Internal server error',
      code: err.code || 'INTERNAL_ERROR',
    });
  });

  return app;
}

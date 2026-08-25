import * as fs from 'node:fs';
import * as path from 'node:path';

function copyRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function copyFrontendAssets(): void {
  const root = process.cwd();
  const srcFrontend = path.join(root, 'src', 'frontend');
  const distFrontend = path.join(root, 'dist', 'frontend');

  if (!fs.existsSync(srcFrontend)) {
    console.warn('[copy-assets] src/frontend directory not found. Skipping asset copy.');
    return;
  }

  fs.mkdirSync(distFrontend, { recursive: true });

  // 1. Copy index.html
  const indexPath = path.join(srcFrontend, 'index.html');
  if (fs.existsSync(indexPath)) {
    fs.copyFileSync(indexPath, path.join(distFrontend, 'index.html'));
  }

  // 2. Copy styles directory
  const stylesDir = path.join(srcFrontend, 'styles');
  if (fs.existsSync(stylesDir)) {
    copyRecursive(stylesDir, path.join(distFrontend, 'styles'));
  }

  // 3. Copy assets directory if present
  const assetsDir = path.join(srcFrontend, 'assets');
  if (fs.existsSync(assetsDir)) {
    copyRecursive(assetsDir, path.join(distFrontend, 'assets'));
  }

  console.log('[copy-assets] Static frontend assets successfully copied to dist/frontend');
}

// Direct CLI execution
copyFrontendAssets();

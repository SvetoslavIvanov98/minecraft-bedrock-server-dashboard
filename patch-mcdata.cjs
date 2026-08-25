const fs = require('fs');
const path = require('path');

function findMinecraftDataDir() {
  const candidates = [
    (() => {
      try {
        return path.dirname(require.resolve('minecraft-data/package.json'));
      } catch {
        return null;
      }
    })(),
    path.resolve(__dirname, '../node_modules/minecraft-data'),
    path.resolve(__dirname, 'node_modules/minecraft-data'),
    path.resolve(process.cwd(), 'node_modules/minecraft-data'),
    path.resolve(process.cwd(), '../node_modules/minecraft-data')
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'index.js'))) {
      return dir;
    }
  }
  return null;
}

try {
  const mcDataDir = findMinecraftDataDir();
  if (!mcDataDir) {
    console.warn('[PATCH] minecraft-data directory not found in candidate paths');
    process.exit(0);
  }

  // 1. Patch minecraft-data index.js to alias 1.26.44 to 1.26.40 data
  const indexJsFile = path.join(mcDataDir, 'index.js');
  if (fs.existsSync(indexJsFile)) {
    let indexJs = fs.readFileSync(indexJsFile, 'utf8');
    if (!indexJs.includes("data.bedrock['1.26.44'] = data.bedrock['1.26.40']")) {
      indexJs = indexJs.replace(
        "const data = require('./data.js')",
        "const data = require('./data.js')\ndata.bedrock['1.26.44'] = data.bedrock['1.26.40']"
      );
      fs.writeFileSync(indexJsFile, indexJs);
      console.log('[PATCH] Patched minecraft-data index.js for Bedrock 1.26.44');
    }
  }

  // 2. Patch minecraft-data/bedrock/common/protocolVersions.json in descending order
  const versionsFile = path.join(mcDataDir, 'minecraft-data/data/bedrock/common/protocolVersions.json');
  if (fs.existsSync(versionsFile)) {
    let versions = JSON.parse(fs.readFileSync(versionsFile, 'utf8'));
    // Filter out any stale / misplaced 1.26.44 entry
    versions = versions.filter(v => v.minecraftVersion !== '1.26.44');
    
    const idx12640 = versions.findIndex(v => v.minecraftVersion === '1.26.40');
    const v12640 = idx12640 !== -1 ? versions[idx12640] : {
      version: 2168,
      minecraftVersion: '1.26.40',
      majorVersion: '1.26',
      releaseType: 'release'
    };

    const v12644Entry = {
      ...v12640,
      minecraftVersion: '1.26.44'
    };

    // Insert 1.26.44 right before 1.26.40 to maintain strictly descending release order
    if (idx12640 !== -1) {
      versions.splice(idx12640, 0, v12644Entry);
    } else {
      versions.unshift(v12644Entry);
    }

    fs.writeFileSync(versionsFile, JSON.stringify(versions, null, 2));
    console.log('[PATCH] Patched minecraft-data protocolVersions.json for Bedrock 1.26.44 (descending order)');
  }

  // 3. Patch bedrock-protocol server/advertisement.js to ensure numeric protocol parsing consistency
  const advCandidates = [
    (() => {
      try {
        return path.resolve(path.dirname(require.resolve('bedrock-protocol/package.json')), 'src/server/advertisement.js');
      } catch {
        return null;
      }
    })(),
    path.join(mcDataDir, '../bedrock-protocol/src/server/advertisement.js'),
    path.resolve(__dirname, 'node_modules/bedrock-protocol/src/server/advertisement.js'),
    path.resolve(process.cwd(), 'node_modules/bedrock-protocol/src/server/advertisement.js')
  ].filter(Boolean);

  for (const advFile of advCandidates) {
    if (fs.existsSync(advFile)) {
      let advJs = fs.readFileSync(advFile, 'utf8');
      if (!advJs.includes("'protocol', 'playersOnline'")) {
        advJs = advJs.replace(
          "['playersOnline', 'playersMax', 'gamemodeId', 'portV4', 'portV6']",
          "['protocol', 'playersOnline', 'playersMax', 'gamemodeId', 'portV4', 'portV6']"
        );
        fs.writeFileSync(advFile, advJs);
        console.log('[PATCH] Patched bedrock-protocol advertisement.js for numeric protocol');
      }
    }
  }

  // 4. Patch bedrock-protocol handshake/login.js to preserve custom skinData DeviceOS
  const loginCandidates = [
    (() => {
      try {
        return path.resolve(path.dirname(require.resolve('bedrock-protocol/package.json')), 'src/handshake/login.js');
      } catch {
        return null;
      }
    })(),
    path.join(mcDataDir, '../bedrock-protocol/src/handshake/login.js'),
    path.resolve(__dirname, 'node_modules/bedrock-protocol/src/handshake/login.js'),
    path.resolve(process.cwd(), 'node_modules/bedrock-protocol/src/handshake/login.js')
  ].filter(Boolean);

  for (const loginFile of loginCandidates) {
    if (fs.existsSync(loginFile)) {
      let loginJs = fs.readFileSync(loginFile, 'utf8');
      if (loginJs.includes("payload.DeviceOS = options.deviceOS")) {
        loginJs = loginJs.replace(
          "payload.DeviceOS = options.deviceOS",
          "payload.DeviceOS = (customPayload && customPayload.DeviceOS !== undefined) ? customPayload.DeviceOS : options.deviceOS"
        );
        fs.writeFileSync(loginFile, loginJs);
        console.log('[PATCH] Patched bedrock-protocol login.js for custom DeviceOS preservation');
      }
    }
  }
} catch (e) {
  console.error('[PATCH] Error patching modules:', e);
}

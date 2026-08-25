#!/usr/bin/env node
import { MockBedrockRconServer } from '../src/backend/rcon/mock-rcon-server.js';

function parseArgs(): { port: number; host: string; password: string; delay: number } {
  const args = process.argv.slice(2);
  let port = 25575;
  let host = '127.0.0.1';
  let password = 'minecraft';
  let delay = 0;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' || arg === '-p') {
      port = Number(args[++i]) || 25575;
    } else if (arg === '--host' || arg === '-h') {
      host = args[++i] || '127.0.0.1';
    } else if (arg === '--password' || arg === '-w') {
      password = args[++i] || 'minecraft';
    } else if (arg === '--delay' || arg === '-d') {
      delay = Number(args[++i]) || 0;
    }
  }

  return { port, host, password, delay };
}

async function main() {
  const { port, host, password, delay } = parseArgs();

  const server = new MockBedrockRconServer({
    port,
    host,
    password,
    responseDelayMs: delay,
    initialPlayers: ['Steve', 'Alex', 'ProGamer99'],
    initialWhitelist: ['Steve', 'Alex'],
    whitelistEnabled: false,
    maxPlayers: 20,
    motd: 'Mock Bedrock Dedicated Server',
  });

  server.on('log', (msg) => {
    console.log(`[BDS Console] ${msg}`);
  });

  server.on('error', (err) => {
    console.error(`[Mock Server Error]`, err);
  });

  const boundPort = await server.start();

  console.log(`
============================================================
  Minecraft Bedrock RCON Mock Server Simulator
============================================================
  Listening Host: ${host}
  Listening Port: ${boundPort}
  RCON Password:  ${password}
  Online Players: Steve, Alex, ProGamer99
  Max Players:    20
  Status:         READY & ACCEPTING CONNECTIONS
============================================================
  Press Ctrl+C to stop the mock server.
`);

  const shutdown = async () => {
    console.log('\nStopping Mock RCON Server...');
    await server.stop();
    console.log('Mock RCON Server stopped cleanly.');
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal error starting Mock RCON Server:', err);
  process.exit(1);
});

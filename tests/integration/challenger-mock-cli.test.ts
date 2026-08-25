import { describe, it, expect } from 'vitest';
import { spawn, ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';

describe('Challenger Mock Server CLI Script Execution & Flags Test', () => {
  const scriptPath = path.resolve('scripts/start-mock-server.ts');
  const tsxCli = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  it('spawns mock server with custom long flags (--port, --password, --delay, --host) and responds to RCON', async () => {
    const testPort = 29555;
    const testPassword = 'cli_super_password';
    const tsxPath = path.resolve('node_modules/tsx/dist/cli.mjs');

    const child: ChildProcess = spawn(process.execPath, [tsxPath, scriptPath, '--port', String(testPort), '--password', testPassword, '--delay', '5', '--host', '127.0.0.1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let started = false;

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Timeout waiting for CLI mock server banner. Output so far: ${stdout}`));
      }, 15000);

      child.stdout?.on('data', (chunk) => {
        const text = chunk.toString();
        stdout += text;
        if (text.includes('READY & ACCEPTING CONNECTIONS')) {
          started = true;
          clearTimeout(timeout);
          resolve();
        }
      });

      child.stderr?.on('data', (chunk) => {
        stdout += chunk.toString();
      });

      child.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    expect(started).toBe(true);
    expect(stdout).toContain(`Listening Port: ${testPort}`);
    expect(stdout).toContain(`RCON Password:  ${testPassword}`);

    // Connect RconClient to verified CLI process
    const client = new RconClient({
      host: '127.0.0.1',
      port: testPort,
      password: testPassword,
      timeoutMs: 3000,
    });

    await client.connect();
    expect(client.isConnected()).toBe(true);

    const listOutput = await client.sendCommand('list');
    expect(listOutput).toContain('players online:');
    expect(listOutput).toContain('Steve');

    const kickOutput = await client.sendCommand('kick Steve AFK');
    expect(kickOutput).toBe("Kicked Steve from the game: 'AFK'");

    await client.disconnect();

    // Terminate process gracefully
    const exitCodePromise = new Promise<number | null>((resolve) => {
      child.on('exit', (code) => {
        resolve(code);
      });
    });

    child.kill('SIGTERM');
    const exitCode = await exitCodePromise;
    expect(exitCode === 0 || exitCode === null || exitCode === 1).toBe(true);
  }, 25000);

  it('spawns mock server with short flags (-p, -w, -d, -h)', async () => {
    const testPort = 29556;
    const testPassword = 'short_flag_pass';
    const tsxPath = path.resolve('node_modules/tsx/dist/cli.mjs');

    const child: ChildProcess = spawn(process.execPath, [tsxPath, scriptPath, '-p', String(testPort), '-w', testPassword, '-d', '0', '-h', '127.0.0.1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let started = false;

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Timeout waiting for CLI mock server banner. Output so far: ${stdout}`));
      }, 15000);

      child.stdout?.on('data', (chunk) => {
        const text = chunk.toString();
        stdout += text;
        if (text.includes('READY & ACCEPTING CONNECTIONS')) {
          started = true;
          clearTimeout(timeout);
          resolve();
        }
      });

      child.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    expect(started).toBe(true);
    expect(stdout).toContain(`Listening Port: ${testPort}`);
    expect(stdout).toContain(`RCON Password:  ${testPassword}`);

    // Verify RCON connectivity
    const client = new RconClient({
      host: '127.0.0.1',
      port: testPort,
      password: testPassword,
      timeoutMs: 3000,
    });

    await client.connect();
    const helpOutput = await client.sendCommand('help');
    expect(helpOutput).toContain('Commands available:');
    await client.disconnect();

    child.kill('SIGTERM');
  }, 25000);
});

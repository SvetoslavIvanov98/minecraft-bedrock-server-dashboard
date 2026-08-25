import { describe, it, expect } from 'vitest';
import {
  parseTerminalLogLine,
  minecraftCodesToHtml,
  stripMinecraftCodes,
  ansiToHtml,
  CommandHistory,
} from '../../../src/frontend/scripts/terminal-parser.js';

describe('Frontend Terminal Parser & Format Engine', () => {
  it('parseTerminalLogLine(): extracts timestamp, level, and message from BDS format', () => {
    const line = '[2026-08-25 10:15:30:123 INFO] Player Steve joined the game';
    const parsed = parseTerminalLogLine(line);
    expect(parsed.timestamp).toBe('2026-08-25 10:15:30:123');
    expect(parsed.level).toBe('INFO');
    expect(parsed.message).toBe('Player Steve joined the game');
  });

  it('parseTerminalLogLine(): classifies WARN and ERROR severity levels', () => {
    const warnLine = '[2026-08-25 10:15:31:000 WARN] High memory usage detected';
    expect(parseTerminalLogLine(warnLine).level).toBe('WARN');

    const errLine = '[2026-08-25 10:15:32:000 ERROR] Failed to bind port 19132';
    expect(parseTerminalLogLine(errLine).level).toBe('ERROR');
  });

  it('minecraftCodesToHtml(): converts § color codes to styled spans', () => {
    const raw = '§cRed Alert §aGreen Online §fWhite';
    const html = minecraftCodesToHtml(raw);
    expect(html).toContain('<span class="mc-color-c">Red Alert </span>');
    expect(html).toContain('<span class="mc-color-a">Green Online </span>');
  });

  it('stripMinecraftCodes(): cleanly removes all § codes', () => {
    const raw = '§e[Server] §rWelcome §bSteve§r!';
    expect(stripMinecraftCodes(raw)).toBe('[Server] Welcome Steve!');
  });

  it('ansiToHtml(): converts ANSI escape sequences to styled spans', () => {
    const ansi = '\u001b[31mError message\u001b[0m and normal text';
    const html = ansiToHtml(ansi);
    expect(html).toContain('<span class="ansi-red">Error message</span>');
    expect(html).toContain('and normal text');
  });

  it('CommandHistory: maintains history buffer with up/down navigation', () => {
    const history = new CommandHistory(50);
    history.push('help');
    history.push('list');
    history.push('tp Steve 100 64 100');

    expect(history.navigateUp()).toBe('tp Steve 100 64 100');
    expect(history.navigateUp()).toBe('list');
    expect(history.navigateUp()).toBe('help');
    expect(history.navigateUp()).toBe('help'); // Bounded at oldest

    expect(history.navigateDown()).toBe('list');
    expect(history.navigateDown()).toBe('tp Steve 100 64 100');
    expect(history.navigateDown()).toBe(''); // Cleared at newest
  });

  it('CommandHistory: deduplicates consecutive identical commands', () => {
    const history = new CommandHistory(50);
    history.push('list');
    history.push('list');
    expect(history.navigateUp()).toBe('list');
    expect(history.navigateUp()).toBe('list'); // Only 1 entry pushed
  });
});

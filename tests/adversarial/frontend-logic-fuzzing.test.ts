import { describe, it, expect, vi } from 'vitest';
import {
  parsePropertiesToDict,
  serializeDictToProperties,
  validateClientProperty,
  validateAllClientProperties,
  computePropertiesDiff,
  isPropertiesDirty,
} from '../../src/frontend/scripts/properties-sync.js';
import {
  parseTerminalLogLine,
  minecraftCodesToHtml,
  stripMinecraftCodes,
  ansiToHtml,
  CommandHistory,
} from '../../src/frontend/scripts/terminal-parser.js';
import { ReactiveStore } from '../../src/frontend/scripts/state.js';
import { ConsoleLogEntry, ServerStatus, PlayersResponse } from '../../src/frontend/scripts/types.js';

describe('Milestone 3 Challenger: Frontend Properties Sync & Validation Fuzzing', () => {
  describe('1. parsePropertiesToDict() Edge Cases & Fuzzing', () => {
    it('handles empty, undefined, and whitespace-only raw input', () => {
      expect(parsePropertiesToDict('')).toEqual({});
      expect(parsePropertiesToDict(null as any)).toEqual({});
      expect(parsePropertiesToDict(undefined as any)).toEqual({});
      expect(parsePropertiesToDict('   \n\t\n  \r\n  ')).toEqual({});
    });

    it('ignores both standard hash (#) and exclamation (!) comment lines with various indentation', () => {
      const raw = [
        '# Header comment',
        '! Exclamation comment',
        '   # Indented hash comment',
        '\t! Indented tab exclamation comment',
        'server-name=My Server',
        '# Another comment',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      expect(dict).toEqual({ 'server-name': 'My Server' });
    });

    it('handles duplicate keys by retaining the last occurrence', () => {
      const raw = [
        'server-name=Initial Name',
        'max-players=10',
        'server-name=Overwritten Name',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      expect(dict['server-name']).toBe('Overwritten Name');
      expect(dict['max-players']).toBe('10');
    });

    it('handles empty values and whitespace values properly', () => {
      const raw = [
        'level-seed=',
        'server-name=   ',
        'rcon.password=',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      expect(dict['level-seed']).toBe('');
      expect(dict['server-name']).toBe('');
      expect(dict['rcon.password']).toBe('');
    });

    it('handles values containing multiple equal signs (=)', () => {
      const raw = [
        'url=https://example.com/api?param1=value1&param2=value2',
        'equation=a=b=c=d',
        'base64=aGVsbG8gd29ybGQ==',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      expect(dict['url']).toBe('https://example.com/api?param1=value1&param2=value2');
      expect(dict['equation']).toBe('a=b=c=d');
      expect(dict['base64']).toBe('aGVsbG8gd29ybGQ==');
    });

    it('handles UTF-8, emojis, non-Latin alphabets and special characters', () => {
      const raw = [
        'server-name=🎮 Bedrock Server 🚀 — 世界',
        'motd=Привет мир! §aЗеленый §cКрасный',
        'custom-key-🌟=Special Value 💯',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      expect(dict['server-name']).toBe('🎮 Bedrock Server 🚀 — 世界');
      expect(dict['motd']).toBe('Привет мир! §aЗеленый §cКрасный');
      expect(dict['custom-key-🌟']).toBe('Special Value 💯');
    });

    it('ignores lines without equal signs without crashing', () => {
      const raw = [
        'this is a corrupt line with no delimiter',
        'server-name=Valid Server',
        'another invalid line',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      expect(dict).toEqual({ 'server-name': 'Valid Server' });
    });
  });

  describe('2. serializeDictToProperties() Roundtrip & Mutation Fidelity', () => {
    it('serializes pure dictionary when no originalRaw is provided', () => {
      const dict = { 'server-name': 'Test Server', 'max-players': '20' };
      const serialized = serializeDictToProperties(dict);
      expect(serialized).toBe('server-name=Test Server\nmax-players=20\n');
    });

    it('preserves comments, empty lines, and original key order when updating existing properties', () => {
      const original = [
        '# Bedrock Dedicated Server Properties',
        '# General Settings',
        'server-name=Old Title',
        '',
        '! Gameplay Settings',
        'gamemode=survival',
        'difficulty=easy',
        '',
        '# End of File',
      ].join('\n');

      const updatedDict = {
        'server-name': 'New Title',
        'gamemode': 'creative',
        'difficulty': 'easy',
      };

      const serialized = serializeDictToProperties(updatedDict, original);
      expect(serialized).toContain('# Bedrock Dedicated Server Properties');
      expect(serialized).toContain('server-name=New Title');
      expect(serialized).toContain('gamemode=creative');
      expect(serialized).toContain('difficulty=easy');
      expect(serialized).toContain('! Gameplay Settings');
      expect(serialized).toContain('# End of File');
    });

    it('appends new keys at the end when they are not in originalRaw', () => {
      const original = 'server-name=BDS\ngamemode=survival';
      const dict = {
        'server-name': 'BDS',
        'gamemode': 'survival',
        'allow-cheats': 'true',
        'max-players': '50',
      };

      const serialized = serializeDictToProperties(dict, original);
      const lines = serialized.split('\n');
      expect(lines[0]).toBe('server-name=BDS');
      expect(lines[1]).toBe('gamemode=survival');
      expect(lines).toContain('allow-cheats=true');
      expect(lines).toContain('max-players=50');
    });

    it('achieves 100% roundtrip fidelity on valid properties', () => {
      const raw = [
        '# Server Configuration',
        'server-name=Roundtrip Test',
        'gamemode=survival',
        'force-gamemode=false',
        'difficulty=normal',
        'max-players=10',
        'server-port=19132',
      ].join('\n');

      const dict = parsePropertiesToDict(raw);
      const serialized = serializeDictToProperties(dict, raw);
      expect(serialized).toBe(raw);
    });
  });

  describe('3. validateClientProperty() & validateAllClientProperties() Boundary Stress', () => {
    it('validates boolean types strictly', () => {
      expect(validateClientProperty('allow-cheats', 'true').valid).toBe(true);
      expect(validateClientProperty('allow-cheats', 'false').valid).toBe(true);
      expect(validateClientProperty('allow-cheats', 'TRUE').valid).toBe(true);
      expect(validateClientProperty('allow-cheats', '  false  ').valid).toBe(true);
      expect(validateClientProperty('allow-cheats', 'yes').valid).toBe(false);
      expect(validateClientProperty('allow-cheats', 'no').valid).toBe(false);
      expect(validateClientProperty('allow-cheats', '1').valid).toBe(false);
      expect(validateClientProperty('allow-cheats', '0').valid).toBe(false);
      expect(validateClientProperty('allow-cheats', '').valid).toBe(false);
    });

    it('validates integer ranges (min/max boundaries, extreme values)', () => {
      // max-players: min 1, max 65535
      expect(validateClientProperty('max-players', '1').valid).toBe(true);
      expect(validateClientProperty('max-players', '65535').valid).toBe(true);
      expect(validateClientProperty('max-players', '0').valid).toBe(false);
      expect(validateClientProperty('max-players', '-1').valid).toBe(false);
      expect(validateClientProperty('max-players', '65536').valid).toBe(false);
      expect(validateClientProperty('max-players', '3.14').valid).toBe(false);
      expect(validateClientProperty('max-players', 'abc').valid).toBe(false);
      expect(validateClientProperty('max-players', 'NaN').valid).toBe(false);
      expect(validateClientProperty('max-players', 'Infinity').valid).toBe(false);

      // tick-distance: min 4, max 12
      expect(validateClientProperty('tick-distance', '4').valid).toBe(true);
      expect(validateClientProperty('tick-distance', '12').valid).toBe(true);
      expect(validateClientProperty('tick-distance', '3').valid).toBe(false);
      expect(validateClientProperty('tick-distance', '13').valid).toBe(false);

      // player-idle-timeout: min 0, max 1440
      expect(validateClientProperty('player-idle-timeout', '0').valid).toBe(true);
      expect(validateClientProperty('player-idle-timeout', '1440').valid).toBe(true);
      expect(validateClientProperty('player-idle-timeout', '-1').valid).toBe(false);
      expect(validateClientProperty('player-idle-timeout', '1441').valid).toBe(false);
    });

    it('validates float types (min/max boundaries, precision)', () => {
      // player-movement-action-direction-threshold: min 0.0, max 1.0
      expect(validateClientProperty('player-movement-action-direction-threshold', '0.85').valid).toBe(true);
      expect(validateClientProperty('player-movement-action-direction-threshold', '0.0').valid).toBe(true);
      expect(validateClientProperty('player-movement-action-direction-threshold', '1.0').valid).toBe(true);
      expect(validateClientProperty('player-movement-action-direction-threshold', '-0.1').valid).toBe(false);
      expect(validateClientProperty('player-movement-action-direction-threshold', '1.01').valid).toBe(false);
      expect(validateClientProperty('player-movement-action-direction-threshold', 'not-a-number').valid).toBe(false);

      // player-movement-distance-threshold: min 0.0, max 10.0
      expect(validateClientProperty('player-movement-distance-threshold', '0.3').valid).toBe(true);
      expect(validateClientProperty('player-movement-distance-threshold', '10.0').valid).toBe(true);
      expect(validateClientProperty('player-movement-distance-threshold', '10.1').valid).toBe(false);
    });

    it('validates enum values case-insensitively and rejects invalid enums', () => {
      // gamemode: ['survival', 'creative', 'adventure']
      expect(validateClientProperty('gamemode', 'survival').valid).toBe(true);
      expect(validateClientProperty('gamemode', 'SURVIVAL').valid).toBe(true);
      expect(validateClientProperty('gamemode', 'Creative').valid).toBe(true);
      expect(validateClientProperty('gamemode', 'adventure').valid).toBe(true);
      expect(validateClientProperty('gamemode', 'spectator').valid).toBe(false);
      expect(validateClientProperty('gamemode', 'hardcore').valid).toBe(false);

      // difficulty: ['peaceful', 'easy', 'normal', 'hard']
      expect(validateClientProperty('difficulty', 'peaceful').valid).toBe(true);
      expect(validateClientProperty('difficulty', 'hard').valid).toBe(true);
      expect(validateClientProperty('difficulty', 'extreme').valid).toBe(false);

      // compression-algorithm: ['zlib', 'snappy']
      expect(validateClientProperty('compression-algorithm', 'zlib').valid).toBe(true);
      expect(validateClientProperty('compression-algorithm', 'snappy').valid).toBe(true);
      expect(validateClientProperty('compression-algorithm', 'gzip').valid).toBe(false);
    });

    it('permits unknown property keys as valid free strings', () => {
      expect(validateClientProperty('custom-plugin-mod-key', 'custom_value').valid).toBe(true);
      expect(validateClientProperty('unknown.nested.property', '12345').valid).toBe(true);
    });

    it('validateAllClientProperties() aggregates multiple validation errors accurately', () => {
      const invalidProps = {
        'server-port': '99999', // out of range
        'gamemode': 'invalid_mode', // invalid enum
        'allow-cheats': 'maybe', // invalid boolean
        'tick-distance': '2', // below min
        'server-name': 'Valid Name',
      };

      const result = validateAllClientProperties(invalidProps);
      expect(result.valid).toBe(false);
      expect(Object.keys(result.errors)).toHaveLength(4);
      expect(result.errors['server-port']).toBeDefined();
      expect(result.errors['gamemode']).toBeDefined();
      expect(result.errors['allow-cheats']).toBeDefined();
      expect(result.errors['tick-distance']).toBeDefined();
      expect(result.errors['server-name']).toBeUndefined();
    });
  });

  describe('4. computePropertiesDiff() & isPropertiesDirty()', () => {
    it('accurately identifies dirty states and diffs on additions, updates, and removals', () => {
      const original = { 'server-name': 'Alpha', 'max-players': '10', 'gamemode': 'survival' };
      const current = { 'server-name': 'Alpha', 'max-players': '20', 'allow-cheats': 'true' };

      expect(isPropertiesDirty(original, current)).toBe(true);

      const diff = computePropertiesDiff(original, current);
      expect(diff).toEqual({
        'max-players': '20',
        'allow-cheats': 'true',
        'gamemode': '', // removed in current
      });
    });

    it('returns false for isPropertiesDirty() when dictionaries have identical keys and values', () => {
      const a = { 'server-name': 'Alpha', 'port': '19132' };
      const b = { 'server-name': 'Alpha', 'port': '19132' };
      expect(isPropertiesDirty(a, b)).toBe(false);
      expect(computePropertiesDiff(a, b)).toEqual({});
    });
  });
});

describe('Milestone 3 Challenger: Terminal Parser & Security/Formatting Fuzzing', () => {
  describe('1. parseTerminalLogLine() Regex & Classification Stress', () => {
    it('parses standard BDS log lines with timestamp, level, and message', () => {
      const line = '[2026-08-25 10:15:30:123 INFO] Server started on port 19132';
      const parsed = parseTerminalLogLine(line);
      expect(parsed.timestamp).toBe('2026-08-25 10:15:30:123');
      expect(parsed.level).toBe('INFO');
      expect(parsed.message).toBe('Server started on port 19132');
    });

    it('maps all BDS log severity variants (WARN/WARNING, ERROR/ERR/FAIL, DEBUG, COMMAND, SYSTEM)', () => {
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 WARN] High CPU').level).toBe('WARN');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 WARNING] Disk space low').level).toBe('WARN');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 ERROR] Crash').level).toBe('ERROR');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 ERR] Socket closed').level).toBe('ERROR');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 FAIL] Auth failed').level).toBe('ERROR');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 DEBUG] Packet trace').level).toBe('DEBUG');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 COMMAND] /list').level).toBe('COMMAND');
      expect(parseTerminalLogLine('[2026-08-25 10:00:00:000 SYSTEM] Booting').level).toBe('SYSTEM');
    });

    it('handles messages containing nested brackets and complex content', () => {
      const line = '[2026-08-25 10:15:30:123 INFO] [Network] [RakNet] Connected client [127.0.0.1:54321]';
      const parsed = parseTerminalLogLine(line);
      expect(parsed.level).toBe('INFO');
      expect(parsed.message).toBe('[Network] [RakNet] Connected client [127.0.0.1:54321]');
    });

    it('falls back gracefully on non-BDS format lines with keyword severity detection', () => {
      const errLine = 'SyntaxError: Unexpected token in JSON at position 0';
      const parsedErr = parseTerminalLogLine(errLine);
      expect(parsedErr.level).toBe('ERROR');
      expect(parsedErr.message).toBe(errLine);

      const warnLine = 'Deprecation warning: method will be removed in v2';
      const parsedWarn = parseTerminalLogLine(warnLine);
      expect(parsedWarn.level).toBe('WARN');

      const plainLine = 'Standard unstructured output line';
      const parsedPlain = parseTerminalLogLine(plainLine);
      expect(parsedPlain.level).toBe('INFO');
    });

    it('resists ReDoS attacks on large or pathological string inputs', () => {
      const longSpaces = '[' + ' '.repeat(10000) + 'X';
      const start = Date.now();
      const res = parseTerminalLogLine(longSpaces);
      const duration = Date.now() - start;
      expect(duration).toBeLessThan(100);
      expect(res.level).toBe('INFO');
    });
  });

  describe('2. minecraftCodesToHtml() & stripMinecraftCodes() Formatting', () => {
    it('translates Minecraft color codes (§0-§f) into span classes', () => {
      const raw = '§0Black §1DarkBlue §2DarkGreen §4DarkRed §eYellow §fWhite';
      const html = minecraftCodesToHtml(raw);
      expect(html).toContain('<span class="mc-color-0">Black </span>');
      expect(html).toContain('<span class="mc-color-1">DarkBlue </span>');
      expect(html).toContain('<span class="mc-color-2">DarkGreen </span>');
      expect(html).toContain('<span class="mc-color-4">DarkRed </span>');
      expect(html).toContain('<span class="mc-color-e">Yellow </span>');
      expect(html).toContain('<span class="mc-color-f">White</span>');
    });

    it('supports uppercase Minecraft color codes (§A-§F, §R)', () => {
      const raw = '§CAlert §AYay §RReset';
      const html = minecraftCodesToHtml(raw);
      expect(html).toContain('<span class="mc-color-c">Alert </span>');
      expect(html).toContain('<span class="mc-color-a">Yay </span>');
      expect(html).toContain('Reset');
    });

    it('handles Minecraft formatting codes (§k-§o)', () => {
      const raw = '§kObfuscated §lBold §mStrikethrough §nUnderline §oItalic';
      const html = minecraftCodesToHtml(raw);
      expect(html).toContain('<span class="mc-color-k">Obfuscated </span>');
      expect(html).toContain('<span class="mc-color-l">Bold </span>');
      expect(html).toContain('<span class="mc-color-m">Strikethrough </span>');
      expect(html).toContain('<span class="mc-color-n">Underline </span>');
      expect(html).toContain('<span class="mc-color-o">Italic</span>');
    });

    it('handles reset code (§r) properly by closing active spans', () => {
      const raw = '§aGreen Text §rRegular Text';
      const html = minecraftCodesToHtml(raw);
      expect(html).toBe('<span class="mc-color-a">Green Text </span>Regular Text');
    });

    it('stripMinecraftCodes() removes all color and format codes cleanly', () => {
      const raw = '§l§a[Server] §rWelcome §bPlayer§r! §ksecret§r';
      expect(stripMinecraftCodes(raw)).toBe('[Server] Welcome Player! secret');
    });
  });

  describe('3. ansiToHtml() Formatting & Escaping', () => {
    it('converts ANSI 16-color codes (30-37) and reset (0) to HTML spans', () => {
      const ansi = '\u001b[31mRed text\u001b[0m and \u001b[32mGreen text\u001b[0m';
      const html = ansiToHtml(ansi);
      expect(html).toBe('<span class="ansi-red">Red text</span> and <span class="ansi-green">Green text</span>');
    });

    it('handles chained/nested ANSI color transitions without explicit resets', () => {
      const ansi = '\u001b[31mRed\u001b[34mBlue\u001b[33mYellow';
      const html = ansiToHtml(ansi);
      expect(html).toBe('<span class="ansi-red">Red</span><span class="ansi-blue">Blue</span><span class="ansi-yellow">Yellow</span>');
    });

    it('ignores or escapes unknown ANSI sequences safely without crashing', () => {
      const complexAnsi = '\u001b[1mBold Text\u001b[0m \u001b[999mUnknown';
      const html = ansiToHtml(complexAnsi);
      expect(html).toContain('Bold Text');
      expect(html).toContain('Unknown');
    });
  });

  describe('4. HTML Injection & XSS Security Verification', () => {
    it('prevents XSS in minecraftCodesToHtml() by escaping dangerous HTML tags', () => {
      const maliciousPayloads = [
        '<script>alert("xss")</script>',
        '<img src=x onerror=alert(1)>',
        '"><svg/onload=alert(1)>',
        '§c<script>evil()</script>§r',
        '§a<iframe src="http://evil.com"></iframe>',
      ];

      for (const payload of maliciousPayloads) {
        const rendered = minecraftCodesToHtml(payload);
        expect(rendered).not.toContain('<script>');
        expect(rendered).not.toContain('onerror=');
        expect(rendered).not.toContain('<iframe');
        expect(rendered).not.toContain('<svg');
        expect(rendered).toMatch(/(&lt;|&gt;|&quot;|&#039;|&amp;)/);
      }
    });

    it('prevents XSS in ansiToHtml() by escaping dangerous HTML tags', () => {
      const maliciousAnsi = '\u001b[31m<script>alert("xss")</script>\u001b[0m';
      const rendered = ansiToHtml(maliciousAnsi);
      expect(rendered).not.toContain('<script>');
      expect(rendered).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    });
  });

  describe('5. CommandHistory Buffer & Navigation Boundaries', () => {
    it('manages history navigation with Up/Down bounds correctly', () => {
      const history = new CommandHistory(5);
      history.push('cmd 1');
      history.push('cmd 2');
      history.push('cmd 3');

      // Navigate Up (newest to oldest)
      expect(history.navigateUp()).toBe('cmd 3');
      expect(history.navigateUp()).toBe('cmd 2');
      expect(history.navigateUp()).toBe('cmd 1');
      expect(history.navigateUp()).toBe('cmd 1'); // Clamped at oldest

      // Navigate Down (oldest to newest)
      expect(history.navigateDown()).toBe('cmd 2');
      expect(history.navigateDown()).toBe('cmd 3');
      expect(history.navigateDown()).toBe(''); // Past newest returns empty string
      expect(history.navigateDown()).toBe('');
    });

    it('enforces capacity eviction (FIFO ring buffer) on overflow', () => {
      const history = new CommandHistory(3);
      history.push('cmd 1');
      history.push('cmd 2');
      history.push('cmd 3');
      history.push('cmd 4');
      history.push('cmd 5');

      const items = history.getHistory();
      expect(items).toEqual(['cmd 3', 'cmd 4', 'cmd 5']);
    });

    it('deduplicates consecutive duplicate entries and ignores blank entries', () => {
      const history = new CommandHistory(10);
      history.push('   ');
      history.push('');
      expect(history.getHistory()).toEqual([]);

      history.push('list');
      history.push('list');
      history.push('list');
      expect(history.getHistory()).toEqual(['list']);

      history.push('tp Steve');
      history.push('list');
      expect(history.getHistory()).toEqual(['list', 'tp Steve', 'list']);
    });

    it('reset() clears navigation index', () => {
      const history = new CommandHistory(10);
      history.push('op Steve');
      history.push('deop Steve');

      expect(history.navigateUp()).toBe('deop Steve');
      history.reset();
      // Next navigateUp starts from newest again
      expect(history.navigateUp()).toBe('deop Steve');
    });
  });
});

describe('Milestone 3 Challenger: Reactive State Store Stress & Resilience', () => {
  it('notifies subscribers on state slices correctly', () => {
    const store = new ReactiveStore();
    const statusListener = vi.fn();
    const unsubscribe = store.subscribe('serverStatus', statusListener);

    const newStatus: ServerStatus = {
      online: true,
      playerCount: 5,
      maxPlayers: 20,
      motd: 'Live Server',
    };

    store.setServerStatus(newStatus);
    expect(statusListener).toHaveBeenCalledTimes(1);
    expect(statusListener).toHaveBeenCalledWith(
      expect.objectContaining({ online: true, playerCount: 5 }),
      expect.objectContaining({ online: false })
    );

    unsubscribe();
    store.setServerStatus({ ...newStatus, playerCount: 6 });
    expect(statusListener).toHaveBeenCalledTimes(1); // Unsubscribed, not called again
  });

  it('bounds consoleLogs history to maxConsoleHistory limit (1000 items)', () => {
    const store = new ReactiveStore();

    // Push 1200 log items
    for (let i = 0; i < 1200; i++) {
      const log: ConsoleLogEntry = {
        id: `log_${i}`,
        timestamp: Date.now() + i,
        level: 'INFO',
        message: `Log line message ${i}`,
        raw: `[INFO] Log line message ${i}`,
      };
      store.addConsoleLog(log);
    }

    const state = store.getState();
    expect(state.consoleLogs.length).toBe(1000);
    expect(state.consoleLogs[0].id).toBe('log_200');
    expect(state.consoleLogs[999].id).toBe('log_1199');
  });

  it('manages pending actions in-flight tracking idempotently', () => {
    const store = new ReactiveStore();
    const listener = vi.fn();
    store.subscribe('pendingActions', listener);

    expect(store.isPending('restart')).toBe(false);

    store.setPendingAction('restart', true);
    expect(store.isPending('restart')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    store.setPendingAction('backup', true);
    expect(store.isPending('restart')).toBe(true);
    expect(store.isPending('backup')).toBe(true);

    store.setPendingAction('restart', false);
    expect(store.isPending('restart')).toBe(false);
    expect(store.isPending('backup')).toBe(true);
  });

  it('correctly tracks isDirty and settings loaded state', () => {
    const store = new ReactiveStore();
    const initialProps = { 'server-name': 'Bedrock', 'max-players': '10' };
    const initialRaw = 'server-name=Bedrock\nmax-players=10\n';

    store.setSettingsLoaded(initialProps, initialRaw);
    expect(store.getState().settings.isDirty).toBe(false);

    // Modify a property
    store.updateSettingKey('max-players', '25');
    expect(store.getState().settings.isDirty).toBe(true);
    expect(store.getState().settings.properties['max-players']).toBe('25');

    // Revert back to original
    store.updateSettingKey('max-players', '10');
    expect(store.getState().settings.isDirty).toBe(false);
  });

  it('STRESS TEST: rapid state mutation burst resilience', () => {
    const store = new ReactiveStore();
    const logsListener = vi.fn();
    const statusListener = vi.fn();

    store.subscribe('consoleLogs', logsListener);
    store.subscribe('serverStatus', statusListener);

    const startTime = Date.now();
    const BURST_COUNT = 500;

    for (let i = 0; i < BURST_COUNT; i++) {
      store.addConsoleLog({
        id: `burst_${i}`,
        timestamp: Date.now(),
        level: i % 2 === 0 ? 'INFO' : 'WARN',
        message: `Burst log message ${i}`,
        raw: `Burst log message ${i}`,
      });

      if (i % 50 === 0) {
        store.setServerStatus({
          online: true,
          playerCount: i % 20,
          maxPlayers: 50,
          motd: `Burst server ${i}`,
        });
      }
    }

    const elapsed = Date.now() - startTime;
    expect(elapsed).toBeLessThan(1000); // 500 mutations complete in < 1 second
    expect(logsListener).toHaveBeenCalledTimes(BURST_COUNT);
    expect(statusListener).toHaveBeenCalledTimes(10);
    expect(store.getState().consoleLogs.length).toBe(BURST_COUNT);
  });

  it('EDGE CASE FINDING: subscriber error propagation during notify()', () => {
    const store = new ReactiveStore();
    const badSubscriber = vi.fn(() => {
      throw new Error('Subscriber unhandled render failure');
    });
    const goodSubscriber = vi.fn();

    store.subscribe('serverStatus', badSubscriber);
    store.subscribe('serverStatus', goodSubscriber);

    // Under current implementation, an unhandled exception in badSubscriber aborts notify iteration
    expect(() => {
      store.setServerStatus({
        online: true,
        playerCount: 1,
        maxPlayers: 10,
      });
    }).toThrow('Subscriber unhandled render failure');

    // badSubscriber was called and threw
    expect(badSubscriber).toHaveBeenCalledTimes(1);
    // Note: goodSubscriber was blocked due to uncaught throw in previous listener in forEach
    expect(goodSubscriber).toHaveBeenCalledTimes(0);
  });
});

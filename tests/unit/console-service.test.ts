import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  RingBuffer,
  stripColorCodes,
  parseLogLine,
  ConsoleService,
} from '../../src/backend/services/console-service.js';
import { IRconClient } from '../../src/backend/rcon/types.js';
import { EventEmitter } from 'node:events';

describe('RingBuffer', () => {
  it('throws error when created with invalid capacity', () => {
    expect(() => new RingBuffer(0)).toThrow('RingBuffer capacity must be greater than 0');
    expect(() => new RingBuffer(-5)).toThrow('RingBuffer capacity must be greater than 0');
  });

  it('pushes items and maintains count within capacity', () => {
    const buffer = new RingBuffer<string>(3);
    expect(buffer.size()).toBe(0);
    expect(buffer.getCapacity()).toBe(3);

    buffer.push('A');
    buffer.push('B');
    expect(buffer.size()).toBe(2);
    expect(buffer.getAll()).toEqual(['A', 'B']);

    buffer.push('C');
    expect(buffer.size()).toBe(3);
    expect(buffer.getAll()).toEqual(['A', 'B', 'C']);
  });

  it('circularly overwrites oldest items when capacity exceeded', () => {
    const buffer = new RingBuffer<string>(3);
    buffer.push('A');
    buffer.push('B');
    buffer.push('C');
    buffer.push('D');

    expect(buffer.size()).toBe(3);
    expect(buffer.getAll()).toEqual(['B', 'C', 'D']);

    buffer.push('E');
    expect(buffer.getAll()).toEqual(['C', 'D', 'E']);
  });

  it('retrieves recent k items accurately', () => {
    const buffer = new RingBuffer<number>(5);
    for (let i = 1; i <= 7; i++) {
      buffer.push(i);
    }
    // Items in buffer are [3, 4, 5, 6, 7]
    expect(buffer.getRecent(2)).toEqual([6, 7]);
    expect(buffer.getRecent(4)).toEqual([4, 5, 6, 7]);
    expect(buffer.getRecent(10)).toEqual([3, 4, 5, 6, 7]);
    expect(buffer.getRecent(0)).toEqual([]);
  });

  it('clears all items in buffer', () => {
    const buffer = new RingBuffer<string>(3);
    buffer.push('A');
    buffer.push('B');
    buffer.clear();

    expect(buffer.size()).toBe(0);
    expect(buffer.getAll()).toEqual([]);
  });
});

describe('stripColorCodes', () => {
  it('strips Minecraft formatting and color codes (§)', () => {
    const input = '§a[Server] §cError occurred in world §l§bOverworld§r!';
    expect(stripColorCodes(input)).toBe('[Server] Error occurred in world Overworld!');
  });

  it('strips ANSI color escape codes', () => {
    const input = '\x1b[31mRed Alert\x1b[0m: \x1b[32mAll systems normal\x1b[0m';
    expect(stripColorCodes(input)).toBe('Red Alert: All systems normal');
  });

  it('handles empty and clean strings without alterations', () => {
    expect(stripColorCodes('')).toBe('');
    expect(stripColorCodes('Simple text message')).toBe('Simple text message');
  });
});

describe('parseLogLine', () => {
  it('parses BDS timestamped bracket format', () => {
    const raw = '[2026-08-25 12:34:56:789 INFO] Server started successfully';
    const parsed = parseLogLine(raw);
    expect(parsed.level).toBe('INFO');
    expect(parsed.message).toBe('Server started successfully');
  });

  it('detects WARN and ERROR severity levels from tags', () => {
    const warn = '[WARN] High memory usage detected';
    expect(parseLogLine(warn).level).toBe('WARN');

    const err = '[ERROR] Failed to bind to port 19132';
    expect(parseLogLine(err).level).toBe('ERROR');
  });

  it('detects command lines starting with >', () => {
    const cmd = '> /list';
    const parsed = parseLogLine(cmd);
    expect(parsed.level).toBe('COMMAND');
    expect(parsed.message).toBe('> /list');
  });

  it('classifies unformatted log lines using keyword heuristics', () => {
    expect(parseLogLine('Critical EXCEPTION in thread main').level).toBe('ERROR');
    expect(parseLogLine('Warning: player ping is high').level).toBe('WARN');
    expect(parseLogLine('Debug trace dump').level).toBe('DEBUG');
    expect(parseLogLine('Player Steve joined the game').level).toBe('INFO');
  });
});

describe('ConsoleService Class', () => {
  let mockRcon: IRconClient;

  beforeEach(() => {
    const emitter = new EventEmitter();
    mockRcon = Object.assign(emitter, {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn(),
      isConnected: vi.fn().mockReturnValue(true),
      getState: vi.fn().mockReturnValue('CONNECTED'),
    }) as unknown as IRconClient;
  });

  it('addLog stores log entries and emits log event', () => {
    const service = new ConsoleService(mockRcon, { maxHistorySize: 10 });
    const logSpy = vi.fn();
    service.on('log', logSpy);

    const entry = service.addLog('Server initialized', 'INFO');

    expect(entry.id).toBe('log_1');
    expect(entry.message).toBe('Server initialized');
    expect(entry.level).toBe('INFO');
    expect(logSpy).toHaveBeenCalledWith(entry);
    expect(service.getLogs()).toHaveLength(1);
  });

  it('executeCommand normalizes leading slash and logs command and output', async () => {
    (mockRcon.sendCommand as any).mockResolvedValueOnce('There are 1/10 players online:\nSteve');
    const service = new ConsoleService(mockRcon);

    const result = await service.executeCommand('/list');

    expect(mockRcon.sendCommand).toHaveBeenCalledWith('list');
    expect(result.success).toBe(true);
    expect(result.output).toContain('Steve');

    const logs = service.getLogs();
    expect(logs.some((l) => l.level === 'COMMAND' && l.message.includes('/list'))).toBe(true);
    expect(logs.some((l) => l.message.includes('Steve'))).toBe(true);
  });

  it('executeCommand handles empty input gracefully', async () => {
    const service = new ConsoleService(mockRcon);
    const result = await service.executeCommand('   ');

    expect(result.success).toBe(false);
    expect(result.error).toContain('empty');
    expect(mockRcon.sendCommand).not.toHaveBeenCalled();
  });

  it('executeCommand handles disconnected RCON gracefully', async () => {
    (mockRcon.isConnected as any).mockReturnValue(false);
    const service = new ConsoleService(mockRcon);

    const result = await service.executeCommand('/help');

    expect(result.success).toBe(false);
    expect(result.error).toContain('not connected');
    expect(mockRcon.sendCommand).not.toHaveBeenCalled();
  });

  it('clearLogs clears ring buffer and emits clear event', () => {
    const service = new ConsoleService(mockRcon);
    service.addLog('Line 1');
    service.addLog('Line 2');

    const clearSpy = vi.fn();
    service.on('clear', clearSpy);

    service.clearLogs();
    expect(service.getLogs()).toHaveLength(0);
    expect(clearSpy).toHaveBeenCalled();
  });

  it('attaches to RCON lifecycle hooks and logs events', () => {
    const service = new ConsoleService(mockRcon);
    const statusSpy = vi.fn();
    service.on('status', statusSpy);

    // Trigger connected event
    mockRcon.emit('connected');
    expect(statusSpy).toHaveBeenCalledWith({ online: true });

    // Trigger disconnected event
    mockRcon.emit('disconnected', 'Network timeout');
    expect(statusSpy).toHaveBeenCalledWith({ online: false });

    // Trigger log event
    mockRcon.emit('log', 'Keepalive sent');
    const logs = service.getLogs();
    expect(logs.some((l) => l.message.includes('Keepalive sent'))).toBe(true);
  });
});

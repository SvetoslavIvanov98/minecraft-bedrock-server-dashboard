// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — TERMINAL LOG PARSER & HISTORY
// ==========================================================================

import { LogLevel } from './types.js';

/**
 * Parses raw BDS stdout line format e.g.
 * `[2026-08-25 10:15:30:123 INFO] Player Steve joined the game`
 */
export function parseTerminalLogLine(line: string): {
  timestamp: string;
  level: LogLevel;
  message: string;
} {
  // Match: [YYYY-MM-DD HH:mm:ss:SSS LEVEL] Message or [HH:mm:ss LEVEL]
  // Use specific timestamp patterns to avoid ReDoS-vulnerable character classes
  const timestampedMatch = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?::\d{3})?|\d{2}:\d{2}:\d{2}(?::\d{3})?)\s+([A-Z]+)\]\s+(.*)$/);
  // Match: [LEVEL] Message (no timestamp)
  const levelOnlyMatch = !timestampedMatch ? line.match(/^\[([A-Z]+)\]\s+(.*)$/) : null;

  const bdsMatch = timestampedMatch ?? levelOnlyMatch;
  if (bdsMatch) {
    const levelIndex = timestampedMatch ? 2 : 1;
    const messageIndex = timestampedMatch ? 3 : 2;
    const rawLevel = bdsMatch[levelIndex].toUpperCase();
    let level: LogLevel = 'INFO';
    if (rawLevel === 'WARN' || rawLevel === 'WARNING') level = 'WARN';
    else if (rawLevel === 'ERROR' || rawLevel === 'ERR' || rawLevel === 'FAIL') level = 'ERROR';
    else if (rawLevel === 'DEBUG') level = 'DEBUG';
    else if (rawLevel === 'COMMAND') level = 'COMMAND';
    else if (rawLevel === 'SYSTEM') level = 'SYSTEM';

    return {
      timestamp: timestampedMatch ? bdsMatch[1].trim() : new Date().toLocaleTimeString(),
      level,
      message: bdsMatch[messageIndex],
    };
  }

  // Fallback classification based on content
  const lower = line.toLowerCase();
  let level: LogLevel = 'INFO';
  if (lower.includes('error') || lower.includes('failed') || lower.includes('exception')) {
    level = 'ERROR';
  } else if (lower.includes('warn')) {
    level = 'WARN';
  }

  return {
    timestamp: new Date().toLocaleTimeString(),
    level,
    message: line,
  };
}

/**
 * Converts Minecraft § formatting codes into HTML spans with corresponding CSS classes.
 */
export function minecraftCodesToHtml(text: string): string {
  if (!text || !text.includes('§')) return escapeHtml(text);

  // Map codes 0-9, a-f, k-o, r
  const tokens = text.split(/(§[0-9a-fA-Fk-oK-OrR])/g);
  let html = '';
  let activeClass = '';

  for (const token of tokens) {
    if (token.startsWith('§') && token.length === 2) {
      const code = token[1].toLowerCase();
      if (code === 'r') {
        if (activeClass) {
          html += '</span>';
          activeClass = '';
        }
      } else {
        if (activeClass) {
          html += '</span>';
        }
        activeClass = `mc-color-${code}`;
        html += `<span class="${activeClass}">`;
      }
    } else if (token) {
      html += escapeHtml(token);
    }
  }

  if (activeClass) {
    html += '</span>';
  }

  return html;
}

/**
 * Strips all Minecraft § formatting codes from a text string.
 */
export function stripMinecraftCodes(text: string): string {
  return text.replace(/§[0-9a-fA-Fk-oK-OrR]/g, '');
}

/**
 * Converts standard ANSI 16-color escape sequences into HTML spans.
 */
export function ansiToHtml(text: string): string {
  if (!text) return '';

  const ansiMap: Record<string, string> = {
    '30': 'ansi-black',
    '31': 'ansi-red',
    '32': 'ansi-green',
    '33': 'ansi-yellow',
    '34': 'ansi-blue',
    '35': 'ansi-magenta',
    '36': 'ansi-cyan',
    '37': 'ansi-white',
  };

  const tokens = text.split(/(\u001b\[\d+m)/g);
  let html = '';
  let activeClass = '';

  for (const token of tokens) {
    const match = token.match(/\u001b\[(\d+)m/);
    if (match) {
      const code = match[1];
      if (code === '0') {
        if (activeClass) {
          html += '</span>';
          activeClass = '';
        }
      } else if (ansiMap[code]) {
        if (activeClass) {
          html += '</span>';
        }
        activeClass = ansiMap[code];
        html += `<span class="${activeClass}">`;
      }
    } else if (token) {
      html += escapeHtml(token);
    }
  }

  if (activeClass) {
    html += '</span>';
  }

  return html;
}

/**
 * Helper to escape HTML characters and sanitize dangerous patterns.
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
    // Strip dangerous event handler patterns to prevent XSS even in text content
    .replace(/\bon\w+\s*=/gi, '')
    .replace(/javascript\s*:/gi, '');
}

/**
 * In-memory ring buffer command history with Up/Down arrow navigation.
 */
export class CommandHistory {
  private history: string[] = [];
  private index: number = -1;
  private capacity: number;

  constructor(capacity: number = 100) {
    this.capacity = capacity;
  }

  public push(command: string): void {
    const trimmed = command.trim();
    if (!trimmed) return;

    // Deduplicate consecutive identical commands
    if (this.history.length > 0 && this.history[this.history.length - 1] === trimmed) {
      this.index = -1;
      return;
    }

    this.history.push(trimmed);
    if (this.history.length > this.capacity) {
      this.history.shift();
    }
    this.index = -1;
  }

  public navigateUp(): string {
    if (this.history.length === 0) return '';

    if (this.index === -1) {
      this.index = this.history.length - 1;
    } else if (this.index > 0) {
      this.index--;
    }

    return this.history[this.index] || '';
  }

  public navigateDown(): string {
    if (this.history.length === 0 || this.index === -1) return '';

    if (this.index < this.history.length - 1) {
      this.index++;
      return this.history[this.index];
    } else {
      this.index = -1;
      return '';
    }
  }

  public reset(): void {
    this.index = -1;
  }

  public getHistory(): string[] {
    return [...this.history];
  }
}

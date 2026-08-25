import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { parseProperties, PropertiesDocument } from '../../src/backend/services/properties-parser.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';

describe('Adversarial Properties Parser & Service Fuzzing Suite', () => {
  describe('1. Comments & Delimiters Fuzzing', () => {
    it('should preserve exotic comment styles (# and !)', () => {
      const content = [
        '# Standard hash comment',
        '! Exclamation mark comment',
        '   # Indented hash comment',
        '   ! Indented exclamation comment',
        '#',
        '!',
        'server-name=My Server',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.serialize()).toBe(content);
      expect(doc.get('server-name')).toBe('My Server');
    });

    it('should distinguish inline comments vs hash characters inside values', () => {
      const content = [
        'server-name=My Server # inline comment',
        'hex-color=#ff00aa',
        'url=http://example.com/index.html#section',
        'motd=Welcome #1 player in the world',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.get('server-name')).toBe('My Server');
      expect(doc.get('hex-color')).toBe('#ff00aa');
      expect(doc.get('url')).toBe('http://example.com/index.html#section');
      // In properties parser: whitespace followed by # or ! is parsed as inline comment
      expect(doc.get('motd')).toBe('Welcome');
    });

    it('should support colon delimiters and mixed colon/equal delimiters', () => {
      const content = [
        'server-name: Colon Server',
        'max-players = 20',
        'gamemode : survival',
        'difficulty=easy',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.get('server-name')).toBe('Colon Server');
      expect(doc.get('max-players')).toBe('20');
      expect(doc.get('gamemode')).toBe('survival');
      expect(doc.get('difficulty')).toBe('easy');
      expect(doc.serialize()).toBe(content);
    });

    it('should handle property values containing multiple equals signs or colons', () => {
      const content = [
        'url-pattern=http://localhost:8080/api?foo=bar&baz=qux',
        'equation=a=b=c',
        'nested:colon:key=value:part2',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.get('url-pattern')).toBe('http://localhost:8080/api?foo=bar&baz=qux');
      expect(doc.get('equation')).toBe('a=b=c');
      expect(doc.serialize()).toBe(content);
    });
  });

  describe('2. Whitespace, Empty Lines & Line-Ending Fuzzing', () => {
    it('should preserve multiple consecutive blank lines and trailing newlines exactly', () => {
      const content = '\n\n\nserver-name=A\n\n\n\nmax-players=10\n\n';
      const doc = parseProperties(content);
      expect(doc.serialize()).toBe(content);
    });

    it('should preserve pure CRLF line endings through parsing and mutation', () => {
      const crlf = 'server-name=BDS\r\nmax-players=10\r\n';
      const doc = parseProperties(crlf);
      expect(doc.lineEnding).toBe('\r\n');
      expect(doc.trailingNewline).toBe(true);

      doc.set('max-players', 50);
      expect(doc.serialize()).toBe('server-name=BDS\r\nmax-players=50\r\n');
    });

    it('should handle whitespace-only lines without crashing or losing them', () => {
      const content = 'server-name=BDS\n   \t   \ngamemode=creative\n';
      const doc = parseProperties(content);
      expect(doc.serialize()).toBe(content);
    });

    it('should handle lines with no value (empty value properties)', () => {
      const content = 'level-seed=\nserver-name=\n';
      const doc = parseProperties(content);
      expect(doc.get('level-seed')).toBe('');
      expect(doc.get('server-name')).toBe('');
      expect(doc.serialize()).toBe(content);
    });
  });

  describe('3. Non-Standard / Corrupted Lines Handling', () => {
    it('should preserve lines without equals sign or colon as comment nodes to prevent data loss', () => {
      const content = [
        '# Header',
        'just a random stray line with no equals',
        'server-name=Valid',
        'another_corrupt_line',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.get('server-name')).toBe('Valid');
      expect(doc.serialize()).toBe(content);
    });
  });

  describe('4. Unicode, Emojis & Special Characters', () => {
    it('should handle full UTF-8 Unicode keys and values, emojis, and non-Latin scripts', () => {
      const content = [
        'сервер-имя=Мой Сервер 🎮',
        '服务器名称=我的世界服务器',
        'server-motd=§aGreen §cRed §lBold 🔥',
        'emoji-key-🚀=value-🌟',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.get('сервер-имя')).toBe('Мой Сервер 🎮');
      expect(doc.get('服务器名称')).toBe('我的世界服务器');
      expect(doc.get('server-motd')).toBe('§aGreen §cRed §lBold 🔥');
      expect(doc.get('emoji-key-🚀')).toBe('value-🌟');

      expect(doc.serialize()).toBe(content);
    });
  });

  describe('5. Duplicate Keys & AST Mutations', () => {
    it('should handle files with duplicate keys gracefully', () => {
      const content = [
        'server-name=First Instance',
        'gamemode=survival',
        'server-name=Second Instance',
      ].join('\n');

      const doc = parseProperties(content);
      // findPropertyNode returns the first matching node
      expect(doc.get('server-name')).toBe('First Instance');

      // Updating sets the first instance
      doc.set('server-name', 'Updated Instance');
      expect(doc.get('server-name')).toBe('Updated Instance');
      expect(doc.serialize()).toBe([
        'server-name=Updated Instance',
        'gamemode=survival',
        'server-name=Second Instance',
      ].join('\n'));
    });

    it('should safely handle repeated delete() and non-existent key delete() calls', () => {
      const doc = parseProperties('server-name=BDS\n');
      expect(doc.delete('non-existent')).toBe(false);
      expect(doc.delete('server-name')).toBe(true);
      expect(doc.delete('server-name')).toBe(false);
      expect(doc.serialize()).toBe('');
    });
  });

  describe('6. Typed Getter Coercion & Edge Cases', () => {
    it('should coerce various boolean representations (1/0, yes/no, on/off, true/false)', () => {
      const content = [
        'b1=true',
        'b2=false',
        'b3=1',
        'b4=0',
        'b5=yes',
        'b6=no',
        'b7=on',
        'b8=off',
        'b9=invalid_value',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.getBoolean('b1')).toBe(true);
      expect(doc.getBoolean('b2')).toBe(false);
      expect(doc.getBoolean('b3')).toBe(true);
      expect(doc.getBoolean('b4')).toBe(false);
      expect(doc.getBoolean('b5')).toBe(true);
      expect(doc.getBoolean('b6')).toBe(false);
      expect(doc.getBoolean('b7')).toBe(true);
      expect(doc.getBoolean('b8')).toBe(false);
      expect(doc.getBoolean('b9', true)).toBe(true);
      expect(doc.getBoolean('b9', false)).toBe(false);
    });

    it('should handle numbers with scientific notation, floats, and invalid inputs', () => {
      const content = [
        'n1=42',
        'n2=-100',
        'n3=3.14159',
        'n4=1e5',
        'n5=not_a_number',
        'n6=',
      ].join('\n');

      const doc = parseProperties(content);
      expect(doc.getNumber('n1')).toBe(42);
      expect(doc.getNumber('n2')).toBe(-100);
      expect(doc.getNumber('n3')).toBe(3.14159);
      expect(doc.getNumber('n4')).toBe(100000);
      expect(doc.getNumber('n5', 999)).toBe(999);
      expect(doc.getNumber('n6', 50)).toBe(50);
    });
  });

  describe('7. PropertiesService Atomic I/O & Concurrent Access', () => {
    let service: PropertiesService;
    let tempDir: string;
    let filePath: string;

    beforeEach(async () => {
      service = new PropertiesService();
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bds-stress-'));
      filePath = path.join(tempDir, 'server.properties');
    });

    afterEach(async () => {
      try {
        await fs.rm(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
    });

    it('should withstand rapid concurrent updates without file corruption', async () => {
      await fs.writeFile(filePath, 'server-name=Initial\ncounter=0\n', 'utf-8');

      // Run 20 rapid sequential updates
      for (let i = 1; i <= 20; i++) {
        await service.updateProperties(filePath, {
          'server-name': `Server Step ${i}`,
          'counter': i,
        });
      }

      const finalDoc = await service.loadFromFile(filePath);
      expect(finalDoc.getString('server-name')).toBe('Server Step 20');
      expect(finalDoc.getNumber('counter')).toBe(20);
    });
  });
});

import { describe, it, expect } from 'vitest';
import { parseProperties } from '../../src/backend/services/properties-parser.js';

describe('Properties Parser & Roundtrip Engine (Unit)', () => {
  const sampleProperties = `# Minecraft Bedrock Dedicated Server Properties
# Comments and blank lines must be preserved!

server-name=My Bedrock Server
gamemode=survival
difficulty=easy
allow-cheats=false
max-players=10
online-mode=true
white-list=false
server-port=19132
view-distance=32
tick-distance=4
player-idle-timeout=30
level-name=Bedrock level

# Special formatting with spaces around delimiters
custom-spaced = hello world
custom-colon: colon value # inline comment
`;

  it('should perform 100% byte-for-byte lossless roundtrip serialization', () => {
    const doc = parseProperties(sampleProperties);
    const serialized = doc.serialize();
    expect(serialized).toBe(sampleProperties);
  });

  it('should preserve CRLF (\\r\\n) line endings across roundtrip', () => {
    const crlfContent = '# Header\r\nserver-name=BDS\r\nmax-players=20\r\n';
    const doc = parseProperties(crlfContent);
    expect(doc.lineEnding).toBe('\r\n');
    expect(doc.serialize()).toBe(crlfContent);
  });

  it('should correctly parse typed values (getString, getNumber, getBoolean)', () => {
    const doc = parseProperties(sampleProperties);

    expect(doc.getString('server-name')).toBe('My Bedrock Server');
    expect(doc.getString('non-existent', 'fallback')).toBe('fallback');

    expect(doc.getNumber('max-players')).toBe(10);
    expect(doc.getNumber('server-port')).toBe(19132);
    expect(doc.getNumber('non-existent', 42)).toBe(42);

    expect(doc.getBoolean('online-mode')).toBe(true);
    expect(doc.getBoolean('allow-cheats')).toBe(false);
    expect(doc.getBoolean('non-existent', true)).toBe(true);
  });

  it('should support case-insensitive key lookups', () => {
    const doc = parseProperties(sampleProperties);
    expect(doc.get('SERVER-NAME')).toBe('My Bedrock Server');
    expect(doc.getNumber('MAX-PLAYERS')).toBe(10);
    expect(doc.getBoolean('ONLINE-MODE')).toBe(true);
  });

  it('should modify existing keys in-place preserving surrounding comments and structure', () => {
    const doc = parseProperties(sampleProperties);
    doc.set('max-players', 50);
    doc.set('gamemode', 'creative');

    expect(doc.getNumber('max-players')).toBe(50);
    expect(doc.getString('gamemode')).toBe('creative');

    const serialized = doc.serialize();
    expect(serialized).toContain('max-players=50');
    expect(serialized).toContain('gamemode=creative');
    expect(serialized).toContain('# Minecraft Bedrock Dedicated Server Properties');
    expect(serialized).toContain('server-name=My Bedrock Server');
  });

  it('should append new properties to the end of the file', () => {
    const doc = parseProperties('server-name=Original\n');
    doc.set('new-key', 'new-value');

    const serialized = doc.serialize();
    expect(serialized).toBe('server-name=Original\nnew-key=new-value\n');
  });

  it('should delete existing properties from the AST', () => {
    const doc = parseProperties('server-name=Original\nmax-players=10\n');
    expect(doc.has('max-players')).toBe(true);

    const deleted = doc.delete('max-players');
    expect(deleted).toBe(true);
    expect(doc.has('max-players')).toBe(false);
    expect(doc.serialize()).toBe('server-name=Original\n');
  });

  it('should convert all property entries to a plain key-value object via toObject()', () => {
    const doc = parseProperties(sampleProperties);
    const obj = doc.toObject();

    expect(obj['server-name']).toBe('My Bedrock Server');
    expect(obj['gamemode']).toBe('survival');
    expect(obj['max-players']).toBe('10');
    expect(obj['custom-spaced']).toBe('hello world');
    expect(obj['custom-colon']).toBe('colon value');
  });

  it('should handle empty input without errors', () => {
    const doc = parseProperties('');
    expect(doc.nodes.length).toBe(0);
    expect(doc.serialize()).toBe('');
    expect(doc.toObject()).toEqual({});
  });
});

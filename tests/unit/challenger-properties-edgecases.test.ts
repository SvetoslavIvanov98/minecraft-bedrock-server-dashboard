import { describe, it, expect } from 'vitest';
import { parseProperties, PropertiesDocument } from '../../src/backend/services/properties-parser.js';
import { PropertiesService } from '../../src/backend/services/properties-service.js';
import { BEDROCK_PROPERTIES_SCHEMA } from '../../src/backend/services/properties-types.js';

describe('Challenger Properties Engine Edge Cases & Boundary Stress Testing', () => {
  const service = new PropertiesService();

  describe('1. Boundary Values & Range Validation', () => {
    it('validates server-port and server-portv6 min/max boundaries (1 - 65535)', () => {
      expect(service.validateProperty('server-port', '1').valid).toBe(true);
      expect(service.validateProperty('server-port', '19132').valid).toBe(true);
      expect(service.validateProperty('server-port', '65535').valid).toBe(true);

      // Underflow
      const underflow = service.validateProperty('server-port', '0');
      expect(underflow.valid).toBe(false);
      expect(underflow.error).toContain('must be >= 1');

      const negative = service.validateProperty('server-port', '-1');
      expect(negative.valid).toBe(false);
      expect(negative.error).toContain('must be >= 1');

      // Overflow
      const overflow = service.validateProperty('server-port', '65536');
      expect(overflow.valid).toBe(false);
      expect(overflow.error).toContain('must be <= 65535');

      const huge = service.validateProperty('server-port', '100000');
      expect(huge.valid).toBe(false);
      expect(huge.error).toContain('must be <= 65535');

      // Float or non-integer
      const floatPort = service.validateProperty('server-port', '19132.5');
      expect(floatPort.valid).toBe(false);
      expect(floatPort.error).toContain('must be an integer');

      const textPort = service.validateProperty('server-port', 'port_abc');
      expect(textPort.valid).toBe(false);
      expect(textPort.error).toContain('must be an integer');
    });

    it('validates view-distance boundary limits (5 - 96)', () => {
      expect(service.validateProperty('view-distance', '5').valid).toBe(true);
      expect(service.validateProperty('view-distance', '32').valid).toBe(true);
      expect(service.validateProperty('view-distance', '96').valid).toBe(true);

      expect(service.validateProperty('view-distance', '4').valid).toBe(false);
      expect(service.validateProperty('view-distance', '97').valid).toBe(false);
      expect(service.validateProperty('view-distance', '0').valid).toBe(false);
    });

    it('validates tick-distance boundary limits (4 - 12)', () => {
      expect(service.validateProperty('tick-distance', '4').valid).toBe(true);
      expect(service.validateProperty('tick-distance', '12').valid).toBe(true);

      expect(service.validateProperty('tick-distance', '3').valid).toBe(false);
      expect(service.validateProperty('tick-distance', '13').valid).toBe(false);
    });

    it('validates max-players limits (1 - 65535)', () => {
      expect(service.validateProperty('max-players', '1').valid).toBe(true);
      expect(service.validateProperty('max-players', '65535').valid).toBe(true);

      expect(service.validateProperty('max-players', '0').valid).toBe(false);
      expect(service.validateProperty('max-players', '65536').valid).toBe(false);
    });

    it('validates float properties with precision and boundaries', () => {
      // player-movement-action-direction-threshold: min 0.0, max 1.0
      expect(service.validateProperty('player-movement-action-direction-threshold', '0.0').valid).toBe(true);
      expect(service.validateProperty('player-movement-action-direction-threshold', '0.85').valid).toBe(true);
      expect(service.validateProperty('player-movement-action-direction-threshold', '1.0').valid).toBe(true);

      expect(service.validateProperty('player-movement-action-direction-threshold', '-0.01').valid).toBe(false);
      expect(service.validateProperty('player-movement-action-direction-threshold', '1.01').valid).toBe(false);
      expect(service.validateProperty('player-movement-action-direction-threshold', 'not_a_number').valid).toBe(false);

      // player-movement-distance-threshold: min 0.0, max 100.0
      expect(service.validateProperty('player-movement-distance-threshold', '0').valid).toBe(true);
      expect(service.validateProperty('player-movement-distance-threshold', '100.0').valid).toBe(true);
      expect(service.validateProperty('player-movement-distance-threshold', '100.1').valid).toBe(false);
    });
  });

  describe('2. Enum Validation & Rejection', () => {
    it('validates gamemode enum [survival, creative, adventure]', () => {
      expect(service.validateProperty('gamemode', 'survival').valid).toBe(true);
      expect(service.validateProperty('gamemode', 'creative').valid).toBe(true);
      expect(service.validateProperty('gamemode', 'adventure').valid).toBe(true);
      expect(service.validateProperty('gamemode', 'SURVIVAL').valid).toBe(true); // Case-insensitive enum matching

      const invalid = service.validateProperty('gamemode', 'spectator');
      expect(invalid.valid).toBe(false);
      expect(invalid.error).toContain('must be one of [survival, creative, adventure]');

      expect(service.validateProperty('gamemode', 'hardcore').valid).toBe(false);
      expect(service.validateProperty('gamemode', 'invalid').valid).toBe(false);
      expect(service.validateProperty('gamemode', '').valid).toBe(false);
    });

    it('validates difficulty enum [peaceful, easy, normal, hard]', () => {
      expect(service.validateProperty('difficulty', 'peaceful').valid).toBe(true);
      expect(service.validateProperty('difficulty', 'easy').valid).toBe(true);
      expect(service.validateProperty('difficulty', 'normal').valid).toBe(true);
      expect(service.validateProperty('difficulty', 'hard').valid).toBe(true);

      expect(service.validateProperty('difficulty', 'extreme').valid).toBe(false);
      expect(service.validateProperty('difficulty', 'nightmare').valid).toBe(false);
    });

    it('validates default-player-permission-level [visitor, member, operator]', () => {
      expect(service.validateProperty('default-player-permission-level', 'visitor').valid).toBe(true);
      expect(service.validateProperty('default-player-permission-level', 'member').valid).toBe(true);
      expect(service.validateProperty('default-player-permission-level', 'operator').valid).toBe(true);

      expect(service.validateProperty('default-player-permission-level', 'admin').valid).toBe(false);
      expect(service.validateProperty('default-player-permission-level', 'owner').valid).toBe(false);
    });

    it('validates server-authoritative-movement [client-auth, server-auth, server-auth-with-rewind]', () => {
      expect(service.validateProperty('server-authoritative-movement', 'client-auth').valid).toBe(true);
      expect(service.validateProperty('server-authoritative-movement', 'server-auth').valid).toBe(true);
      expect(service.validateProperty('server-authoritative-movement', 'server-auth-with-rewind').valid).toBe(true);

      expect(service.validateProperty('server-authoritative-movement', 'hybrid').valid).toBe(false);
    });

    it('validates compression-algorithm [zlib, snappy]', () => {
      expect(service.validateProperty('compression-algorithm', 'zlib').valid).toBe(true);
      expect(service.validateProperty('compression-algorithm', 'snappy').valid).toBe(true);

      expect(service.validateProperty('compression-algorithm', 'gzip').valid).toBe(false);
      expect(service.validateProperty('compression-algorithm', 'lz4').valid).toBe(false);
    });

    it('validates chat-restriction enum validation with TitleCase and case-insensitive matching', () => {
      const noneResult = service.validateProperty('chat-restriction', 'None');
      expect(noneResult.valid).toBe(true);

      const lowerResult = service.validateProperty('chat-restriction', 'none');
      expect(lowerResult.valid).toBe(true);

      const droppedResult = service.validateProperty('chat-restriction', 'Dropped');
      expect(droppedResult.valid).toBe(true);

      // And invalid enum is also rejected
      expect(service.validateProperty('chat-restriction', 'Blocked').valid).toBe(false);
    });

    it('validates booleans reject non-boolean string representations in strict validator', () => {
      expect(service.validateProperty('online-mode', 'true').valid).toBe(true);
      expect(service.validateProperty('online-mode', 'false').valid).toBe(true);
      expect(service.validateProperty('online-mode', 'TRUE').valid).toBe(true);

      expect(service.validateProperty('online-mode', 'yes').valid).toBe(false);
      expect(service.validateProperty('online-mode', '1').valid).toBe(false);
      expect(service.validateProperty('online-mode', 'invalid_bool').valid).toBe(false);
    });

    it('accepts unrecognized/custom properties safely', () => {
      expect(service.validateProperty('custom-plugin-setting', 'anything_goes').valid).toBe(true);
    });
  });

  describe('3. Document Type Coercion Safety & Case Insensitivity', () => {
    it('getBoolean supports flexible truthy and falsy representations with fallback', () => {
      const doc = parseProperties(`
online-mode=true
allow-cheats=1
texturepack-required=yes
enable-lan-visibility=on
allow-list=false
force-gamemode=0
content-log-file-enabled=no
correct-player-movement=off
disable-persona=invalid_value
      `);

      expect(doc.getBoolean('online-mode')).toBe(true);
      expect(doc.getBoolean('allow-cheats')).toBe(true);
      expect(doc.getBoolean('texturepack-required')).toBe(true);
      expect(doc.getBoolean('enable-lan-visibility')).toBe(true);

      expect(doc.getBoolean('allow-list')).toBe(false);
      expect(doc.getBoolean('force-gamemode')).toBe(false);
      expect(doc.getBoolean('content-log-file-enabled')).toBe(false);
      expect(doc.getBoolean('correct-player-movement')).toBe(false);

      // Fallback for unrecognized value
      expect(doc.getBoolean('disable-persona', true)).toBe(true);
      expect(doc.getBoolean('disable-persona', false)).toBe(false);

      // Fallback for missing key
      expect(doc.getBoolean('non-existent-key', true)).toBe(true);
      expect(doc.getBoolean('non-existent-key', false)).toBe(false);
    });

    it('getNumber handles integers, floats, spaces, and invalid string fallbacks', () => {
      const doc = parseProperties(`
server-port=19132
player-movement-distance-threshold=0.75
empty-num=
invalid-num=not_a_num
spaced-num=   42  
      `);

      expect(doc.getNumber('server-port')).toBe(19132);
      expect(doc.getNumber('player-movement-distance-threshold')).toBe(0.75);
      expect(doc.getNumber('spaced-num')).toBe(42);

      expect(doc.getNumber('empty-num', 999)).toBe(999);
      expect(doc.getNumber('invalid-num', 888)).toBe(888);
      expect(doc.getNumber('non-existent', 777)).toBe(777);
    });

    it('case-insensitivity works across get, has, set, and delete operations', () => {
      const doc = parseProperties(`
SERVER-NAME=My Epic BDS
Max-Players=20
      `);

      expect(doc.has('server-name')).toBe(true);
      expect(doc.has('SERVER-NAME')).toBe(true);
      expect(doc.get('server-name')).toBe('My Epic BDS');
      expect(doc.getString('Server-Name')).toBe('My Epic BDS');

      // Update with different casing
      doc.set('max-players', 50);
      expect(doc.getNumber('MAX-PLAYERS')).toBe(50);
      expect(doc.serialize()).toContain('Max-Players=50');

      // Delete with different casing
      expect(doc.delete('server-name')).toBe(true);
      expect(doc.has('SERVER-NAME')).toBe(false);
    });
  });

  describe('4. Lossless Byte Roundtrip on Complex Samples', () => {
    it('exact byte-for-byte roundtrip on complex CRLF file with comments, blank lines, and colons', () => {
      const original = [
        '# Bedrock Dedicated Server Properties',
        '# Generated by Mojang',
        '! Alternative comment syntax',
        '',
        'server-name=Dedicated Server # Inline comment with hash',
        'gamemode=survival ! Inline comment with exclamation',
        'difficulty:normal',
        'max-players  =  25',
        'server-port=19132',
        '',
        '# End of configuration',
        '',
      ].join('\r\n');

      const doc = parseProperties(original);
      const serialized = doc.serialize();

      expect(serialized).toBe(original);
      expect(Buffer.from(serialized, 'utf-8')).toEqual(Buffer.from(original, 'utf-8'));
    });

    it('exact byte-for-byte roundtrip on LF file with trailing and leading newlines', () => {
      const original = [
        '',
        '# Top blank line preserved',
        'allow-cheats=false',
        'white-list=true',
        'level-name=My Super World',
        '',
      ].join('\n');

      const doc = parseProperties(original);
      const serialized = doc.serialize();

      expect(serialized).toBe(original);
      expect(Buffer.from(serialized, 'utf-8')).toEqual(Buffer.from(original, 'utf-8'));
    });

    it('in-place modification updates value while preserving inline comments and line order', () => {
      const original = [
        '# Main Settings',
        'server-name=Old Name # Important note',
        'max-players=10',
        'online-mode=true',
      ].join('\n');

      const doc = parseProperties(original);
      doc.set('server-name', 'New Cool Server');

      const serialized = doc.serialize();
      expect(serialized).toBe([
        '# Main Settings',
        'server-name=New Cool Server # Important note',
        'max-players=10',
        'online-mode=true',
      ].join('\n'));
    });

    it('preserves leading whitespace before delimiter when updating property', () => {
      const original = 'server-name  :  Old Name';
      const doc = parseProperties(original);
      doc.set('server-name', 'New Name');
      const serialized = doc.serialize();

      expect(serialized).toBe('server-name  :  New Name');
    });

    it('validateProperties returns all batch validation errors accurately', () => {
      const props = {
        'server-port': '999999',
        'gamemode': 'super_creative',
        'view-distance': '2',
        'online-mode': 'yes_please',
        'valid-key': 'valid_value',
      };

      const result = service.validateProperties(props);
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBe(4);
      expect(result.errors.some((e) => e.includes('server-port'))).toBe(true);
      expect(result.errors.some((e) => e.includes('gamemode'))).toBe(true);
      expect(result.errors.some((e) => e.includes('view-distance'))).toBe(true);
      expect(result.errors.some((e) => e.includes('online-mode'))).toBe(true);
    });
  });
});

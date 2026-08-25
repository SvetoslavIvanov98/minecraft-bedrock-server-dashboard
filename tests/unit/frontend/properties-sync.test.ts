import { describe, it, expect } from 'vitest';
import {
  parsePropertiesToDict,
  serializeDictToProperties,
  validateClientProperty,
  validateAllClientProperties,
  computePropertiesDiff,
  isPropertiesDirty,
} from '../../../src/frontend/scripts/properties-sync.js';

describe('Frontend Properties Synchronization & Validation', () => {
  const sampleRaw = `# Bedrock Server Properties
server-name=Dedicated Server
gamemode=survival
difficulty=easy
allow-cheats=false
max-players=10
server-port=19132
`;

  it('parsePropertiesToDict(): parses key-value pairs ignoring comments', () => {
    const dict = parsePropertiesToDict(sampleRaw);
    expect(dict['server-name']).toBe('Dedicated Server');
    expect(dict['gamemode']).toBe('survival');
    expect(dict['max-players']).toBe('10');
    expect(dict['# Bedrock Server Properties']).toBeUndefined();
  });

  it('serializeDictToProperties(): preserves comments and updates existing keys', () => {
    const updatedDict = {
      'server-name': 'Updated Title',
      'gamemode': 'creative',
      'difficulty': 'easy',
      'allow-cheats': 'false',
      'max-players': '20',
      'server-port': '19132',
    };
    const serialized = serializeDictToProperties(updatedDict, sampleRaw);
    expect(serialized).toContain('# Bedrock Server Properties');
    expect(serialized).toContain('server-name=Updated Title');
    expect(serialized).toContain('gamemode=creative');
    expect(serialized).toContain('max-players=20');
  });

  it('validateClientProperty(): validates boolean fields', () => {
    expect(validateClientProperty('allow-cheats', 'true').valid).toBe(true);
    expect(validateClientProperty('allow-cheats', 'false').valid).toBe(true);
    expect(validateClientProperty('allow-cheats', 'yes').valid).toBe(false);
  });

  it('validateClientProperty(): validates numeric integer ranges', () => {
    expect(validateClientProperty('server-port', '19132').valid).toBe(true);
    expect(validateClientProperty('server-port', '0').valid).toBe(false);
    expect(validateClientProperty('server-port', '70000').valid).toBe(false);
    expect(validateClientProperty('max-players', '10').valid).toBe(true);
    expect(validateClientProperty('max-players', '-1').valid).toBe(false);
  });

  it('validateClientProperty(): validates enum fields', () => {
    expect(validateClientProperty('gamemode', 'survival').valid).toBe(true);
    expect(validateClientProperty('gamemode', 'spectator').valid).toBe(false);
    expect(validateClientProperty('difficulty', 'hard').valid).toBe(true);
    expect(validateClientProperty('difficulty', 'nightmare').valid).toBe(false);
  });

  it('validateAllClientProperties(): aggregates errors across invalid properties', () => {
    const props = {
      'server-port': 'invalid-port',
      'gamemode': 'invalid-mode',
      'max-players': '10',
    };
    const result = validateAllClientProperties(props);
    expect(result.valid).toBe(false);
    expect(result.errors['server-port']).toBeDefined();
    expect(result.errors['gamemode']).toBeDefined();
    expect(result.errors['max-players']).toBeUndefined();
  });

  it('isPropertiesDirty(): correctly detects modified values', () => {
    const original = { 'server-name': 'Old', 'max-players': '10' };
    expect(isPropertiesDirty(original, { 'server-name': 'Old', 'max-players': '10' })).toBe(false);
    expect(isPropertiesDirty(original, { 'server-name': 'New', 'max-players': '10' })).toBe(true);
  });

  it('computePropertiesDiff(): returns only changed key-values', () => {
    const original = { 'server-name': 'Old', 'max-players': '10', 'gamemode': 'survival' };
    const current = { 'server-name': 'Old', 'max-players': '25', 'gamemode': 'creative' };
    const diff = computePropertiesDiff(original, current);
    expect(diff).toEqual({
      'max-players': '25',
      'gamemode': 'creative',
    });
  });
});

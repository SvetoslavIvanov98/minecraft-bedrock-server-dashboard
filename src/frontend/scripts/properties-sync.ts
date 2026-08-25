// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — PROPERTIES SYNC & VALIDATION ENGINE
// ==========================================================================

import { BEDROCK_PROPERTIES_SCHEMA, SingleValidationResult, ValidationResult } from './types.js';

/**
 * Parses raw server.properties text into a key-value dictionary, ignoring comments (# or !) and empty lines.
 */
export function parsePropertiesToDict(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!raw) return result;

  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx !== -1) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      result[key] = val;
    }
  }
  return result;
}

/**
 * Serializes a dictionary back to server.properties text format.
 * If originalRaw is provided, it preserves comments and the order of existing keys.
 */
export function serializeDictToProperties(dict: Record<string, string>, originalRaw?: string): string {
  if (!originalRaw) {
    return Object.entries(dict)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n';
  }

  const seenKeys = new Set<string>();
  const lines = originalRaw.split(/\r?\n/);
  const outputLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      outputLines.push(line);
      continue;
    }

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx !== -1) {
      const key = trimmed.slice(0, eqIdx).trim();
      seenKeys.add(key);
      if (key in dict) {
        outputLines.push(`${key}=${dict[key]}`);
      } else {
        outputLines.push(line);
      }
    } else {
      outputLines.push(line);
    }
  }

  // Append any new keys that were not present in original raw text
  for (const [k, v] of Object.entries(dict)) {
    if (!seenKeys.has(k)) {
      outputLines.push(`${k}=${v}`);
    }
  }

  return outputLines.join('\n');
}

/**
 * Validates a single key-value property pair against BEDROCK_PROPERTIES_SCHEMA.
 */
export function validateClientProperty(key: string, value: string): SingleValidationResult {
  const schema = BEDROCK_PROPERTIES_SCHEMA[key];
  if (!schema) {
    // Unknown properties are permitted as free strings
    return { valid: true };
  }

  if (schema.type === 'boolean') {
    const lower = value.toLowerCase().trim();
    if (lower !== 'true' && lower !== 'false') {
      return { valid: false, error: `'${key}' must be 'true' or 'false'` };
    }
    return { valid: true };
  }

  if (schema.type === 'integer') {
    const num = Number(value.trim());
    if (!Number.isInteger(num)) {
      return { valid: false, error: `'${key}' must be an integer` };
    }
    if (schema.min !== undefined && num < schema.min) {
      return { valid: false, error: `'${key}' must be >= ${schema.min}` };
    }
    if (schema.max !== undefined && num > schema.max) {
      return { valid: false, error: `'${key}' must be <= ${schema.max}` };
    }
    return { valid: true };
  }

  if (schema.type === 'float') {
    const num = Number(value.trim());
    if (isNaN(num)) {
      return { valid: false, error: `'${key}' must be a valid number` };
    }
    if (schema.min !== undefined && num < schema.min) {
      return { valid: false, error: `'${key}' must be >= ${schema.min}` };
    }
    if (schema.max !== undefined && num > schema.max) {
      return { valid: false, error: `'${key}' must be <= ${schema.max}` };
    }
    return { valid: true };
  }

  if (schema.type === 'enum') {
    const val = value.trim();
    const validEnums = schema.enumValues || [];
    const matches = validEnums.some((e) => e.toLowerCase() === val.toLowerCase());
    if (!matches) {
      return {
        valid: false,
        error: `'${key}' must be one of: [${validEnums.join(', ')}]`,
      };
    }
    return { valid: true };
  }

  return { valid: true };
}

/**
 * Validates an entire properties dictionary.
 */
export function validateAllClientProperties(props: Record<string, string>): ValidationResult {
  const errors: Record<string, string> = {};
  let valid = true;

  for (const [k, v] of Object.entries(props)) {
    const result = validateClientProperty(k, v);
    if (!result.valid && result.error) {
      errors[k] = result.error;
      valid = false;
    }
  }

  return { valid, errors };
}

/**
 * Computes difference between two property dictionaries, returning only keys with changed values.
 */
export function computePropertiesDiff(
  original: Record<string, string>,
  current: Record<string, string>
): Record<string, string> {
  const diff: Record<string, string> = {};

  for (const [k, v] of Object.entries(current)) {
    if (original[k] !== v) {
      diff[k] = v;
    }
  }

  for (const k of Object.keys(original)) {
    if (!(k in current)) {
      diff[k] = '';
    }
  }

  return diff;
}

/**
 * Determines whether the current properties dictionary differs from the original.
 */
export function isPropertiesDirty(
  original: Record<string, string>,
  current: Record<string, string>
): boolean {
  const origKeys = Object.keys(original);
  const currKeys = Object.keys(current);

  if (origKeys.length !== currKeys.length) return true;

  for (const k of origKeys) {
    if (original[k] !== current[k]) return true;
  }

  return false;
}

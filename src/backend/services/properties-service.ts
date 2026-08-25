import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  BEDROCK_PROPERTIES_SCHEMA,
  PropertyDefinition,
} from './properties-types.js';
import { parseProperties, PropertiesDocument } from './properties-parser.js';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface SingleValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Service for loading, updating, validating, and atomically saving Minecraft Bedrock server.properties files.
 */
export class PropertiesService {
  /** Per-file write mutex to prevent concurrent write races */
  private writeLocks: Map<string, Promise<void>> = new Map();

  /**
   * Acquires a serialized write lock for a given file path.
   */
  private async acquireWriteLock(filePath: string): Promise<() => void> {
    const key = path.resolve(filePath);
    let release: () => void;
    const newLock = new Promise<void>((resolve) => {
      release = resolve;
    });

    const existing = this.writeLocks.get(key);
    this.writeLocks.set(key, newLock);

    if (existing) {
      try {
        await existing;
      } catch {
        // Ignore errors from previous lock holder
      }
    }

    return release!;
  }

  /**
   * Loads and parses a server.properties file from disk.
   */
  public async loadFromFile(filePath: string): Promise<PropertiesDocument> {
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      return parseProperties(content);
    } catch (err: unknown) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        // File doesn't exist; return default document
        const defaultContent = this.generateDefaultPropertiesFile();
        return parseProperties(defaultContent);
      }
      throw err;
    }
  }

  /**
   * Atomically saves a PropertiesDocument to disk to prevent corruption during power failure or concurrent access.
   */
  public async saveToFile(filePath: string, doc: PropertiesDocument): Promise<void> {
    const release = await this.acquireWriteLock(filePath);

    try {
      const resolvedPath = path.resolve(filePath);
      const parentDir = path.dirname(resolvedPath);

      // Ensure parent directory exists
      await fs.mkdir(parentDir, { recursive: true });

      const tempPath = `${resolvedPath}.tmp.${process.pid}.${Date.now()}`;
      const content = doc.serialize();

      try {
        await fs.writeFile(tempPath, content, 'utf-8');
        await fs.rename(tempPath, resolvedPath);
      } catch (err) {
        // Clean up temp file on error if it exists
        try {
          await fs.unlink(tempPath);
        } catch {
          // Ignore unlink error
        }
        throw err;
      }
    } finally {
      release();
    }
  }

  /**
   * Convenience method to load a properties file, apply a map of updates, save atomically, and return the updated document.
   */
  public async updateProperties(
    filePath: string,
    updates: Record<string, string | number | boolean>
  ): Promise<PropertiesDocument> {
    const doc = await this.loadFromFile(filePath);

    for (const [key, value] of Object.entries(updates)) {
      doc.set(key, value);
    }

    await this.saveToFile(filePath, doc);
    return doc;
  }

  /**
   * Validates a single key-value property pair against the Bedrock schema.
   */
  public validateProperty(key: string, value: string): SingleValidationResult {
    const schemaDef = BEDROCK_PROPERTIES_SCHEMA[key.toLowerCase().trim()];
    if (!schemaDef) {
      // Custom or unrecognized key; accepted as valid string by BDS
      return { valid: true };
    }

    const trimmedValue = value.trim();

    switch (schemaDef.type) {
      case 'boolean': {
        const lower = trimmedValue.toLowerCase();
        if (lower !== 'true' && lower !== 'false') {
          return {
            valid: false,
            error: `Property '${key}' must be a boolean ('true' or 'false'), received: '${value}'`,
          };
        }
        return { valid: true };
      }

      case 'integer': {
        const num = Number(trimmedValue);
        if (!Number.isInteger(num)) {
          return {
            valid: false,
            error: `Property '${key}' must be an integer, received: '${value}'`,
          };
        }
        if (schemaDef.min !== undefined && num < schemaDef.min) {
          return {
            valid: false,
            error: `Property '${key}' must be >= ${schemaDef.min}, received: ${num}`,
          };
        }
        if (schemaDef.max !== undefined && num > schemaDef.max) {
          return {
            valid: false,
            error: `Property '${key}' must be <= ${schemaDef.max}, received: ${num}`,
          };
        }
        return { valid: true };
      }

      case 'float': {
        const num = Number(trimmedValue);
        if (!Number.isFinite(num)) {
          return {
            valid: false,
            error: `Property '${key}' must be a number, received: '${value}'`,
          };
        }
        if (schemaDef.min !== undefined && num < schemaDef.min) {
          return {
            valid: false,
            error: `Property '${key}' must be >= ${schemaDef.min}, received: ${num}`,
          };
        }
        if (schemaDef.max !== undefined && num > schemaDef.max) {
          return {
            valid: false,
            error: `Property '${key}' must be <= ${schemaDef.max}, received: ${num}`,
          };
        }
        return { valid: true };
      }

      case 'enum': {
        if (
          schemaDef.enumValues &&
          !schemaDef.enumValues.some((v) => v.toLowerCase() === trimmedValue.toLowerCase())
        ) {
          return {
            valid: false,
            error: `Property '${key}' must be one of [${schemaDef.enumValues.join(', ')}], received: '${value}'`,
          };
        }
        return { valid: true };
      }

      case 'string':
      default: {
        return { valid: true };
      }
    }
  }

  /**
   * Validates a batch dictionary of properties against the Bedrock schema.
   */
  public validateProperties(properties: Record<string, string>): ValidationResult {
    const errors: string[] = [];

    for (const [key, value] of Object.entries(properties)) {
      const result = this.validateProperty(key, value);
      if (!result.valid && result.error) {
        errors.push(result.error);
      }
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Returns a key-value dictionary of default Bedrock server properties.
   */
  public getDefaultProperties(): Record<string, string> {
    const defaults: Record<string, string> = {};
    for (const [key, def] of Object.entries(BEDROCK_PROPERTIES_SCHEMA)) {
      defaults[key] = def.defaultValue;
    }
    return defaults;
  }

  /**
   * Generates a clean, categorized default server.properties file string.
   */
  public generateDefaultPropertiesFile(): string {
    const lines: string[] = [
      '# Minecraft Bedrock Dedicated Server Properties',
      '# Autogenerated by Minecraft Bedrock Server Dashboard',
      '',
    ];

    const categories: Record<string, PropertyDefinition[]> = {};

    for (const def of Object.values(BEDROCK_PROPERTIES_SCHEMA)) {
      if (!categories[def.category]) {
        categories[def.category] = [];
      }
      categories[def.category].push(def);
    }

    for (const [category, defs] of Object.entries(categories)) {
      lines.push(`# --- ${category} Settings ---`);
      for (const def of defs) {
        lines.push(`# ${def.description}`);
        lines.push(`${def.key}=${def.defaultValue}`);
      }
      lines.push('');
    }

    return lines.join('\n');
  }
}

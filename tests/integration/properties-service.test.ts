import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { PropertiesService } from '../../src/backend/services/properties-service.js';

describe('Properties Service & Schema Validation (Integration)', () => {
  let service: PropertiesService;
  let tempDir: string;
  let testFilePath: string;

  beforeEach(async () => {
    service = new PropertiesService();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bds-props-test-'));
    testFilePath = path.join(tempDir, 'server.properties');
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  it('should load default properties document when file does not exist on disk', async () => {
    const nonExistentPath = path.join(tempDir, 'does-not-exist.properties');
    const doc = await service.loadFromFile(nonExistentPath);

    expect(doc.getString('server-name')).toBe('Dedicated Server');
    expect(doc.getNumber('max-players')).toBe(10);
    expect(doc.getBoolean('online-mode')).toBe(true);
  });

  it('should atomically write properties file to disk and preserve format', async () => {
    const initialContent = `# Bedrock Server Properties Header
server-name=Production BDS
max-players=25
gamemode=survival
`;
    await fs.writeFile(testFilePath, initialContent, 'utf-8');

    const doc = await service.loadFromFile(testFilePath);
    doc.set('max-players', 30);
    doc.set('allow-cheats', 'true');

    await service.saveToFile(testFilePath, doc);

    const reloaded = await fs.readFile(testFilePath, 'utf-8');
    expect(reloaded).toContain('# Bedrock Server Properties Header');
    expect(reloaded).toContain('server-name=Production BDS');
    expect(reloaded).toContain('max-players=30');
    expect(reloaded).toContain('allow-cheats=true');
  });

  it('should update properties on disk using updateProperties convenience method', async () => {
    const initialContent = `server-name=Old Name\nmax-players=5\n`;
    await fs.writeFile(testFilePath, initialContent, 'utf-8');

    const updatedDoc = await service.updateProperties(testFilePath, {
      'server-name': 'New Name',
      'max-players': 100,
      'difficulty': 'hard',
    });

    expect(updatedDoc.getString('server-name')).toBe('New Name');
    expect(updatedDoc.getNumber('max-players')).toBe(100);
    expect(updatedDoc.getString('difficulty')).toBe('hard');

    const fileContent = await fs.readFile(testFilePath, 'utf-8');
    expect(fileContent).toContain('server-name=New Name');
    expect(fileContent).toContain('max-players=100');
    expect(fileContent).toContain('difficulty=hard');
  });

  describe('Bedrock Properties Schema Validation', () => {
    it('should validate valid property entries', () => {
      expect(service.validateProperty('server-name', 'My Server').valid).toBe(true);
      expect(service.validateProperty('gamemode', 'survival').valid).toBe(true);
      expect(service.validateProperty('difficulty', 'hard').valid).toBe(true);
      expect(service.validateProperty('max-players', '20').valid).toBe(true);
      expect(service.validateProperty('allow-cheats', 'true').valid).toBe(true);
      expect(service.validateProperty('online-mode', 'false').valid).toBe(true);
    });

    it('should reject invalid booleans', () => {
      const res = service.validateProperty('allow-cheats', 'invalid_bool');
      expect(res.valid).toBe(false);
      expect(res.error).toContain("must be a boolean ('true' or 'false')");
    });

    it('should reject invalid enum values', () => {
      const res = service.validateProperty('gamemode', 'hardcore');
      expect(res.valid).toBe(false);
      expect(res.error).toContain('must be one of [survival, creative, adventure]');
    });

    it('should reject out-of-range integer values', () => {
      const resMin = service.validateProperty('max-players', '0');
      expect(resMin.valid).toBe(false);
      expect(resMin.error).toContain('must be >= 1');

      const resNonInt = service.validateProperty('max-players', 'abc');
      expect(resNonInt.valid).toBe(false);
      expect(resNonInt.error).toContain('must be an integer');
    });

    it('should validate batch properties dictionary', () => {
      const batchValid = {
        'server-name': 'Valid Server',
        'gamemode': 'creative',
        'max-players': '15',
        'allow-cheats': 'true',
      };
      const resultValid = service.validateProperties(batchValid);
      expect(resultValid.valid).toBe(true);
      expect(resultValid.errors.length).toBe(0);

      const batchInvalid = {
        'gamemode': 'invalid_mode',
        'max-players': '-5',
        'online-mode': 'maybe',
      };
      const resultInvalid = service.validateProperties(batchInvalid);
      expect(resultInvalid.valid).toBe(false);
      expect(resultInvalid.errors.length).toBe(3);
    });
  });

  it('should generate a valid default server.properties file', () => {
    const defaultText = service.generateDefaultPropertiesFile();
    expect(defaultText).toContain('# Minecraft Bedrock Dedicated Server Properties');
    expect(defaultText).toContain('server-name=Dedicated Server');
    expect(defaultText).toContain('gamemode=survival');
    expect(defaultText).toContain('max-players=10');
    expect(defaultText).toContain('server-port=19132');
  });
});

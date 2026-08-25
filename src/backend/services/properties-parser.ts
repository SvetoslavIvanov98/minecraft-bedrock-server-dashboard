import {
  PropertyNode,
  CommentLineNode,
  BlankLineNode,
  PropertyLineNode,
  IPropertiesDocument,
} from './properties-types.js';

/**
 * Lossless Properties Document representing a parsed server.properties file.
 * Preserves 100% of formatting, comments, blank lines, ordering, and line endings.
 */
export class PropertiesDocument implements IPropertiesDocument {
  public readonly nodes: PropertyNode[];
  public readonly lineEnding: '\r\n' | '\n';
  public readonly trailingNewline: boolean;

  constructor(
    nodes: PropertyNode[],
    lineEnding: '\r\n' | '\n' = '\n',
    trailingNewline: boolean = false
  ) {
    this.nodes = nodes;
    this.lineEnding = lineEnding;
    this.trailingNewline = trailingNewline;
  }

  /**
   * Retrieves raw string value of a property.
   */
  public get(key: string): string | undefined {
    const node = this.findPropertyNode(key);
    return node ? node.value : undefined;
  }

  /**
   * Retrieves string value with fallback.
   */
  public getString(key: string, defaultValue: string = ''): string {
    const val = this.get(key);
    return val !== undefined ? val : defaultValue;
  }

  /**
   * Retrieves integer/number value with fallback.
   */
  public getNumber(key: string, defaultValue: number = 0): number {
    const val = this.get(key);
    if (val === undefined || val.trim() === '') return defaultValue;
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : defaultValue;
  }

  /**
   * Retrieves boolean value with fallback ('true' -> true, 'false' -> false).
   */
  public getBoolean(key: string, defaultValue: boolean = false): boolean {
    const val = this.get(key);
    if (val === undefined) return defaultValue;
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
      return false;
    }
    return defaultValue;
  }

  /**
   * Sets or updates a property value while preserving existing comments, delimiters, and line position.
   * Appends new key at end if not already present.
   */
  public set(key: string, value: string | number | boolean): void {
    const strVal = String(value);
    const existing = this.findPropertyNode(key);

    if (existing) {
      existing.value = strVal;
      if (existing.comment) {
        existing.raw = `${existing.key}${existing.delimiter}${strVal} ${existing.comment}`;
      } else {
        existing.raw = `${existing.key}${existing.delimiter}${strVal}`;
      }
    } else {
      const newNode: PropertyLineNode = {
        type: 'property',
        key: key.trim(),
        value: strVal,
        delimiter: '=',
        raw: `${key.trim()}=${strVal}`,
      };
      this.nodes.push(newNode);
    }
  }

  /**
   * Deletes a property node from the AST.
   */
  public delete(key: string): boolean {
    const index = this.nodes.findIndex(
      (n) => n.type === 'property' && n.key.toLowerCase() === key.toLowerCase().trim()
    );
    if (index !== -1) {
      this.nodes.splice(index, 1);
      return true;
    }
    return false;
  }

  /**
   * Checks whether a property key exists in the file.
   */
  public has(key: string): boolean {
    return this.findPropertyNode(key) !== undefined;
  }

  /**
   * Converts all property entries to a plain key-value object.
   */
  public toObject(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const node of this.nodes) {
      if (node.type === 'property') {
        result[node.key] = node.value;
      }
    }
    return result;
  }

  /**
   * Serializes the AST back to a string with exact line formatting and line endings.
   */
  public serialize(): string {
    if (this.nodes.length === 0) {
      return '';
    }
    const lines = this.nodes.map((n) => n.raw);
    const content = lines.join(this.lineEnding);
    return this.trailingNewline ? content + this.lineEnding : content;
  }

  private findPropertyNode(key: string): PropertyLineNode | undefined {
    const normalized = key.toLowerCase().trim();
    return this.nodes.find(
      (n): n is PropertyLineNode => n.type === 'property' && n.key.toLowerCase() === normalized
    );
  }
}

/**
 * Parses raw server.properties text into a lossless AST PropertiesDocument.
 */
export function parseProperties(content: string): PropertiesDocument {
  if (content.length === 0) {
    return new PropertiesDocument([], '\n', false);
  }

  // Detect line ending (\r\n vs \n)
  const lineEnding = content.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = content.endsWith(lineEnding);

  // Split lines
  const rawLines = content.split(/\r?\n/);
  // If content ended with newline, the last element from split is empty and represents trailing newline
  if (trailingNewline && rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const nodes: PropertyNode[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();

    // 1. Blank line
    if (trimmed.length === 0) {
      nodes.push({
        type: 'blank',
        raw: rawLine,
      });
      continue;
    }

    // 2. Full line comment (# or !)
    if (trimmed.startsWith('#') || trimmed.startsWith('!')) {
      nodes.push({
        type: 'comment',
        raw: rawLine,
        commentText: trimmed.substring(1).trim(),
      });
      continue;
    }

    // 3. Key-Value Property Line
    const eqIndex = rawLine.indexOf('=');
    const colonIndex = rawLine.indexOf(':');
    let delimiterIndex = -1;
    let delimiterChar = '=';

    if (eqIndex !== -1 && colonIndex !== -1) {
      if (eqIndex < colonIndex) {
        delimiterIndex = eqIndex;
        delimiterChar = '=';
      } else {
        delimiterIndex = colonIndex;
        delimiterChar = ':';
      }
    } else if (eqIndex !== -1) {
      delimiterIndex = eqIndex;
      delimiterChar = '=';
    } else if (colonIndex !== -1) {
      delimiterIndex = colonIndex;
      delimiterChar = ':';
    }

    if (delimiterIndex !== -1) {
      const rawKey = rawLine.substring(0, delimiterIndex);
      const rawAfter = rawLine.substring(delimiterIndex + 1);
      const key = rawKey.trim();

      // Extract delimiter including any surrounding whitespace
      const leadingSpaceMatch = rawKey.substring(rawKey.trimEnd().length);
      const trailingSpaceMatch = rawAfter.match(/^\s*/)?.[0] ?? '';
      const delimiter = leadingSpaceMatch + delimiterChar + trailingSpaceMatch;

      const rawValPart = rawAfter.substring(trailingSpaceMatch.length);

      // Check for inline comment (e.g. "value # comment")
      // In Minecraft properties, # or ! preceded by whitespace is an inline comment
      let value = rawValPart.trim();
      let comment: string | undefined = undefined;

      const commentMatch = rawValPart.match(/(\s+[#!].*)$/);
      if (commentMatch && commentMatch.index !== undefined) {
        value = rawValPart.substring(0, commentMatch.index).trim();
        comment = commentMatch[1].trim();
      }

      nodes.push({
        type: 'property',
        key,
        value,
        delimiter,
        comment,
        raw: rawLine,
      });
      continue;
    }

    // 4. Fallback for non-standard lines: treat as comment to prevent data loss
    nodes.push({
      type: 'comment',
      raw: rawLine,
      commentText: trimmed,
    });
  }

  return new PropertiesDocument(nodes, lineEnding, trailingNewline);
}

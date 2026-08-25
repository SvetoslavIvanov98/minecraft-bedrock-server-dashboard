/**
 * AST Node representing a comment line (# or !).
 */
export interface CommentLineNode {
  type: 'comment';
  raw: string;
  commentText: string;
}

/**
 * AST Node representing a blank / empty line or whitespace-only line.
 */
export interface BlankLineNode {
  type: 'blank';
  raw: string;
}

/**
 * AST Node representing a key-value property line.
 */
export interface PropertyLineNode {
  type: 'property';
  key: string;
  value: string;
  delimiter: string;
  comment?: string;
  raw: string;
}

/**
 * Union of all AST node types in a server.properties file.
 */
export type PropertyNode = CommentLineNode | BlankLineNode | PropertyLineNode;

/**
 * Document interface representing the parsed server.properties file AST.
 */
export interface IPropertiesDocument {
  readonly nodes: PropertyNode[];
  
  get(key: string): string | undefined;
  getString(key: string, defaultValue?: string): string;
  getNumber(key: string, defaultValue?: number): number;
  getBoolean(key: string, defaultValue?: boolean): boolean;
  
  set(key: string, value: string | number | boolean): void;
  delete(key: string): boolean;
  has(key: string): boolean;
  
  toObject(): Record<string, string>;
  serialize(): string;
}

/**
 * Property data type for schema validation.
 */
export type PropertyDataType = 'string' | 'integer' | 'float' | 'boolean' | 'enum';

/**
 * Schema definition for Bedrock properties.
 */
export interface PropertyDefinition {
  key: string;
  type: PropertyDataType;
  defaultValue: string;
  description: string;
  category: 'General' | 'Gameplay' | 'Network' | 'Security' | 'World' | 'Performance' | 'Movement' | 'RCON';
  enumValues?: string[];
  min?: number;
  max?: number;
}

/**
 * Canonical Bedrock server.properties Schema (35+ properties).
 */
export const BEDROCK_PROPERTIES_SCHEMA: Record<string, PropertyDefinition> = {
  'server-name': {
    key: 'server-name',
    type: 'string',
    defaultValue: 'Dedicated Server',
    description: 'Server MOTD displayed in the Minecraft server list',
    category: 'General',
  },
  'gamemode': {
    key: 'gamemode',
    type: 'enum',
    defaultValue: 'survival',
    description: 'Default game mode for new players',
    category: 'Gameplay',
    enumValues: ['survival', 'creative', 'adventure'],
  },
  'force-gamemode': {
    key: 'force-gamemode',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Force default gamemode on join',
    category: 'Gameplay',
  },
  'difficulty': {
    key: 'difficulty',
    type: 'enum',
    defaultValue: 'easy',
    description: 'World difficulty level',
    category: 'Gameplay',
    enumValues: ['peaceful', 'easy', 'normal', 'hard'],
  },
  'allow-cheats': {
    key: 'allow-cheats',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Enable slash commands and cheats',
    category: 'Gameplay',
  },
  'max-players': {
    key: 'max-players',
    type: 'integer',
    defaultValue: '10',
    description: 'Maximum concurrent player count',
    category: 'Network',
    min: 1,
    max: 65535,
  },
  'online-mode': {
    key: 'online-mode',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Require Xbox Live authentication',
    category: 'Security',
  },
  'allow-list': {
    key: 'allow-list',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Enforce allowlist / whitelist',
    category: 'Security',
  },
  'white-list': {
    key: 'white-list',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Alias for allow-list',
    category: 'Security',
  },
  'server-port': {
    key: 'server-port',
    type: 'integer',
    defaultValue: '19132',
    description: 'IPv4 UDP port for Bedrock server',
    category: 'Network',
    min: 1,
    max: 65535,
  },
  'server-portv6': {
    key: 'server-portv6',
    type: 'integer',
    defaultValue: '19133',
    description: 'IPv6 UDP port for Bedrock server',
    category: 'Network',
    min: 1,
    max: 65535,
  },
  'enable-lan-visibility': {
    key: 'enable-lan-visibility',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Broadcast server over LAN',
    category: 'Network',
  },
  'view-distance': {
    key: 'view-distance',
    type: 'integer',
    defaultValue: '32',
    description: 'Max client chunk render distance',
    category: 'World',
    min: 5,
    max: 96,
  },
  'tick-distance': {
    key: 'tick-distance',
    type: 'integer',
    defaultValue: '4',
    description: 'Chunk simulation radius around players',
    category: 'World',
    min: 4,
    max: 12,
  },
  'player-idle-timeout': {
    key: 'player-idle-timeout',
    type: 'integer',
    defaultValue: '30',
    description: 'Minutes before idle player is kicked (0 = disabled)',
    category: 'General',
    min: 0,
    max: 1440,
  },
  'max-threads': {
    key: 'max-threads',
    type: 'integer',
    defaultValue: '8',
    description: 'Max worker threads for Bedrock engine (0 = auto)',
    category: 'Performance',
    min: 0,
    max: 128,
  },
  'level-name': {
    key: 'level-name',
    type: 'string',
    defaultValue: 'Bedrock level',
    description: 'World directory name',
    category: 'World',
  },
  'level-seed': {
    key: 'level-seed',
    type: 'string',
    defaultValue: '',
    description: 'World generation seed',
    category: 'World',
  },
  'default-player-permission-level': {
    key: 'default-player-permission-level',
    type: 'enum',
    defaultValue: 'member',
    description: 'Permission level granted to newly joining players',
    category: 'Security',
    enumValues: ['visitor', 'member', 'operator'],
  },
  'texturepack-required': {
    key: 'texturepack-required',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Force clients to accept resource packs',
    category: 'General',
  },
  'content-log-file-enabled': {
    key: 'content-log-file-enabled',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Log script and content errors to disk',
    category: 'General',
  },
  'compression-threshold': {
    key: 'compression-threshold',
    type: 'integer',
    defaultValue: '1',
    description: 'Packet size threshold (bytes) for compression',
    category: 'Network',
    min: 0,
    max: 65535,
  },
  'compression-algorithm': {
    key: 'compression-algorithm',
    type: 'enum',
    defaultValue: 'zlib',
    description: 'Network packet compression algorithm',
    category: 'Network',
    enumValues: ['zlib', 'snappy'],
  },
  'server-authoritative-movement': {
    key: 'server-authoritative-movement',
    type: 'enum',
    defaultValue: 'server-auth',
    description: 'Server-side movement validation mode',
    category: 'Movement',
    enumValues: ['client-auth', 'server-auth', 'server-auth-with-rewind'],
  },
  'player-movement-score-threshold': {
    key: 'player-movement-score-threshold',
    type: 'integer',
    defaultValue: '20',
    description: 'Player movement score threshold',
    category: 'Movement',
    min: 1,
    max: 1000,
  },
  'player-movement-action-direction-threshold': {
    key: 'player-movement-action-direction-threshold',
    type: 'float',
    defaultValue: '0.85',
    description: 'Direction variance threshold',
    category: 'Movement',
    min: 0.0,
    max: 1.0,
  },
  'player-movement-distance-threshold': {
    key: 'player-movement-distance-threshold',
    type: 'float',
    defaultValue: '0.3',
    description: 'Distance variance threshold before correction',
    category: 'Movement',
    min: 0.0,
    max: 100.0,
  },
  'player-movement-duration-threshold-in-ms': {
    key: 'player-movement-duration-threshold-in-ms',
    type: 'integer',
    defaultValue: '500',
    description: 'Movement anomaly duration tolerance in ms',
    category: 'Movement',
    min: 10,
    max: 10000,
  },
  'correct-player-movement': {
    key: 'correct-player-movement',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Teleport player back on movement anomaly',
    category: 'Movement',
  },
  'server-authoritative-block-breaking': {
    key: 'server-authoritative-block-breaking',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Validate block breaking on server',
    category: 'Gameplay',
  },
  'chat-restriction': {
    key: 'chat-restriction',
    type: 'enum',
    defaultValue: 'None',
    description: 'Chat filtering policy',
    category: 'Security',
    enumValues: ['None', 'Dropped', 'Disabled'],
  },
  'disable-player-interaction': {
    key: 'disable-player-interaction',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Disable interaction until world loads',
    category: 'Security',
  },
  'client-side-chunk-generation-enabled': {
    key: 'client-side-chunk-generation-enabled',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Allow client-side chunk generation',
    category: 'Performance',
  },
  'block-network-ids-are-hashes': {
    key: 'block-network-ids-are-hashes',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Send hashed block network IDs',
    category: 'Network',
  },
  'disable-persona': {
    key: 'disable-persona',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Disable persona skins',
    category: 'General',
  },
  'disable-custom-skins': {
    key: 'disable-custom-skins',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Disable custom geometry and skins',
    category: 'General',
  },
  'enable-rcon': {
    key: 'enable-rcon',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Enable RCON remote management protocol',
    category: 'RCON',
  },
  'rcon.port': {
    key: 'rcon.port',
    type: 'integer',
    defaultValue: '19132',
    description: 'RCON listening TCP port',
    category: 'RCON',
    min: 1,
    max: 65535,
  },
  'rcon.password': {
    key: 'rcon.password',
    type: 'string',
    defaultValue: '',
    description: 'RCON authentication password',
    category: 'RCON',
  },
};

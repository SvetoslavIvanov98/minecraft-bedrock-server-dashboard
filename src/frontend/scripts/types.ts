// ==========================================================================
// MINECRAFT BEDROCK SERVER WEB DASHBOARD — CLIENT TYPE DEFINITIONS
// ==========================================================================

// 1. Server Status & Health Models
export interface ServerStatus {
  online: boolean;
  motd?: string;
  playerCount: number;
  maxPlayers: number;
  version?: string;
}

// 2. Player Management Models
export interface PlayerInfo {
  name: string;
  xuid?: string;
  ping?: number;
  device?: string;
  deviceModel?: string;
  inputMode?: string;
}

export interface PlayersResponse {
  online: PlayerInfo[];
  onlineCount?: number;
  maxPlayers?: number;
  banned: string[];
  whitelist: string[];
  whitelistEnabled?: boolean;
}

export type WhitelistAction = 'add' | 'remove' | 'on' | 'off' | 'reload';

export interface CommandApiResponse {
  success: boolean;
  message: string;
  error?: string;
}

// 3. Live Terminal & Console Models
export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG' | 'COMMAND' | 'SYSTEM';

export interface ConsoleLogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  message: string;
  raw: string;
}

export interface ConsoleCommandResult {
  success: boolean;
  command: string;
  output: string;
  timestamp: number;
  error?: string;
}

// 4. WebSocket Protocol Types
export type InboundWsMessage =
  | { type: 'command'; command: string; requestId?: string }
  | { type: 'clear' }
  | { type: 'ping' };

export type OutboundWsMessage =
  | { type: 'history'; logs: ConsoleLogEntry[] }
  | { type: 'log'; id: string; timestamp: number; level: LogLevel; message: string; raw: string }
  | { type: 'status'; online: boolean; timestamp: number }
  | { type: 'command_result'; requestId?: string; command: string; output: string; success: boolean; timestamp: number }
  | { type: 'clear'; timestamp: number }
  | { type: 'pong'; timestamp: number }
  | { type: 'error'; error: string; timestamp: number };

export type WsConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

// 5. Server Properties & Schema Models
export type PropertyDataType = 'string' | 'integer' | 'float' | 'boolean' | 'enum';
export type PropertyCategory = 'General' | 'Gameplay' | 'Network' | 'Security' | 'World' | 'Performance' | 'Movement' | 'RCON';

export interface PropertyDefinition {
  key: string;
  type: PropertyDataType;
  defaultValue: string;
  description: string;
  category: PropertyCategory;
  enumValues?: string[];
  min?: number;
  max?: number;
}

export interface SettingsResponse {
  success: boolean;
  properties: Record<string, string>;
  raw: string;
  error?: string;
}

export interface SettingsSavePayload {
  properties?: Record<string, string>;
  raw?: string;
}

export interface SettingsSaveResponse {
  success: boolean;
  message: string;
  properties?: Record<string, string>;
  raw?: string;
  error?: string;
  validationErrors?: Record<string, string> | string[];
}

export interface SingleValidationResult {
  valid: boolean;
  error?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

// Canonical Bedrock Properties Schema
export const BEDROCK_PROPERTIES_SCHEMA: Record<string, PropertyDefinition> = {
  'server-name': {
    key: 'server-name',
    type: 'string',
    defaultValue: 'Dedicated Server',
    description: 'Server name displayed in the server list and MOTD.',
    category: 'General',
  },
  'gamemode': {
    key: 'gamemode',
    type: 'enum',
    defaultValue: 'survival',
    enumValues: ['survival', 'creative', 'adventure'],
    description: 'Sets the default gamemode for new players.',
    category: 'Gameplay',
  },
  'force-gamemode': {
    key: 'force-gamemode',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Forces players to join in the default game mode.',
    category: 'Gameplay',
  },
  'difficulty': {
    key: 'difficulty',
    type: 'enum',
    defaultValue: 'easy',
    enumValues: ['peaceful', 'easy', 'normal', 'hard'],
    description: 'Sets the world difficulty level.',
    category: 'Gameplay',
  },
  'allow-cheats': {
    key: 'allow-cheats',
    type: 'boolean',
    defaultValue: 'false',
    description: 'If true, operator slash commands can be used.',
    category: 'Gameplay',
  },
  'max-players': {
    key: 'max-players',
    type: 'integer',
    defaultValue: '10',
    min: 1,
    max: 65535,
    description: 'The maximum numbers of players that can play on the server.',
    category: 'Network',
  },
  'online-mode': {
    key: 'online-mode',
    type: 'boolean',
    defaultValue: 'true',
    description: 'If true, all connected players must be authenticated to Xbox Live.',
    category: 'Security',
  },
  'allow-list': {
    key: 'allow-list',
    type: 'boolean',
    defaultValue: 'false',
    description: 'If true, only players in allowlist.json are permitted to join.',
    category: 'Security',
  },
  'white-list': {
    key: 'white-list',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Legacy alias for allow-list.',
    category: 'Security',
  },
  'server-port': {
    key: 'server-port',
    type: 'integer',
    defaultValue: '19132',
    min: 1,
    max: 65535,
    description: 'IPv4 UDP port the server listens on.',
    category: 'Network',
  },
  'server-portv6': {
    key: 'server-portv6',
    type: 'integer',
    defaultValue: '19133',
    min: 1,
    max: 65535,
    description: 'IPv6 UDP port the server listens on.',
    category: 'Network',
  },
  'enable-lan-visibility': {
    key: 'enable-lan-visibility',
    type: 'boolean',
    defaultValue: 'true',
    description: 'If true, the server broadcasts packets on the local network for discovery.',
    category: 'Network',
  },
  'view-distance': {
    key: 'view-distance',
    type: 'integer',
    defaultValue: '32',
    min: 5,
    max: 96,
    description: 'Maximum allowable view distance in chunks.',
    category: 'World',
  },
  'tick-distance': {
    key: 'tick-distance',
    type: 'integer',
    defaultValue: '4',
    min: 4,
    max: 12,
    description: 'Simulation distance in chunks around players.',
    category: 'World',
  },
  'player-idle-timeout': {
    key: 'player-idle-timeout',
    type: 'integer',
    defaultValue: '30',
    min: 0,
    max: 1440,
    description: 'Minutes a player can idle before being kicked (0 to disable).',
    category: 'General',
  },
  'max-threads': {
    key: 'max-threads',
    type: 'integer',
    defaultValue: '8',
    min: 0,
    max: 64,
    description: 'Maximum number of threads used by the server (0 for auto).',
    category: 'Performance',
  },
  'level-name': {
    key: 'level-name',
    type: 'string',
    defaultValue: 'Bedrock level',
    description: 'Level name and folder on disk.',
    category: 'World',
  },
  'level-seed': {
    key: 'level-seed',
    type: 'string',
    defaultValue: '',
    description: 'World generation seed (blank for random).',
    category: 'World',
  },
  'default-player-permission-level': {
    key: 'default-player-permission-level',
    type: 'enum',
    defaultValue: 'member',
    enumValues: ['visitor', 'member', 'operator'],
    description: 'Permission level granted to newly joining players.',
    category: 'Security',
  },
  'texturepack-required': {
    key: 'texturepack-required',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Force clients to accept server texture packs to join.',
    category: 'General',
  },
  'content-log-file-enabled': {
    key: 'content-log-file-enabled',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Enable logging errors to a content log file.',
    category: 'General',
  },
  'compression-threshold': {
    key: 'compression-threshold',
    type: 'integer',
    defaultValue: '1',
    min: 0,
    max: 65535,
    description: 'Packet compression threshold in bytes.',
    category: 'Network',
  },
  'compression-algorithm': {
    key: 'compression-algorithm',
    type: 'enum',
    defaultValue: 'zlib',
    enumValues: ['zlib', 'snappy'],
    description: 'Algorithm used for packet compression.',
    category: 'Network',
  },
  'server-authoritative-movement': {
    key: 'server-authoritative-movement',
    type: 'enum',
    defaultValue: 'server-auth',
    enumValues: ['client-auth', 'server-auth', 'server-auth-with-rewind'],
    description: 'Server authoritative movement mode.',
    category: 'Movement',
  },
  'player-movement-score-threshold': {
    key: 'player-movement-score-threshold',
    type: 'integer',
    defaultValue: '20',
    min: 0,
    max: 1000,
    description: 'Movement anomaly score threshold before reporting.',
    category: 'Movement',
  },
  'player-movement-action-direction-threshold': {
    key: 'player-movement-action-direction-threshold',
    type: 'float',
    defaultValue: '0.85',
    min: 0.0,
    max: 1.0,
    description: 'Player attack direction threshold.',
    category: 'Movement',
  },
  'player-movement-distance-threshold': {
    key: 'player-movement-distance-threshold',
    type: 'float',
    defaultValue: '0.3',
    min: 0.0,
    max: 10.0,
    description: 'Max acceptable deviation between client and server position.',
    category: 'Movement',
  },
  'player-movement-duration-threshold-in-ms': {
    key: 'player-movement-duration-threshold-in-ms',
    type: 'integer',
    defaultValue: '500',
    min: 0,
    max: 10000,
    description: 'Duration in ms that movement discrepancy is tolerated.',
    category: 'Movement',
  },
  'correct-player-movement': {
    key: 'correct-player-movement',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Whether to teleport client back when movement threshold is exceeded.',
    category: 'Movement',
  },
  'server-authoritative-block-breaking': {
    key: 'server-authoritative-block-breaking',
    type: 'boolean',
    defaultValue: 'false',
    description: 'If true, the server computes and validates block-breaking timing.',
    category: 'Gameplay',
  },
  'chat-restriction': {
    key: 'chat-restriction',
    type: 'enum',
    defaultValue: 'None',
    enumValues: ['None', 'Dropped', 'Disabled'],
    description: 'Chat restrictions for players.',
    category: 'Security',
  },
  'disable-player-interaction': {
    key: 'disable-player-interaction',
    type: 'boolean',
    defaultValue: 'false',
    description: 'If true, players cannot interact with the world.',
    category: 'Gameplay',
  },
  'client-side-chunk-generation-enabled': {
    key: 'client-side-chunk-generation-enabled',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Enable client-side chunk generation.',
    category: 'Performance',
  },
  'block-network-ids-are-hashes': {
    key: 'block-network-ids-are-hashes',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Sends block hashes instead of sequential IDs in network packets.',
    category: 'Network',
  },
  'disable-persona': {
    key: 'disable-persona',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Disables custom persona skins and skins that are not classic.',
    category: 'General',
  },
  'disable-custom-skins': {
    key: 'disable-custom-skins',
    type: 'boolean',
    defaultValue: 'false',
    description: 'Disables custom player skins.',
    category: 'General',
  },
  'enable-rcon': {
    key: 'enable-rcon',
    type: 'boolean',
    defaultValue: 'true',
    description: 'Enables remote console (RCON) access.',
    category: 'RCON',
  },
  'rcon.port': {
    key: 'rcon.port',
    type: 'integer',
    defaultValue: '19132',
    min: 1,
    max: 65535,
    description: 'RCON server port.',
    category: 'RCON',
  },
  'rcon.password': {
    key: 'rcon.password',
    type: 'string',
    defaultValue: '',
    description: 'RCON access password.',
    category: 'RCON',
  },
};

// 6. Navigation & Application State Models
export type TabId = 'overview' | 'players' | 'console' | 'settings';

export interface AppState {
  serverStatus: ServerStatus;
  players: PlayersResponse;
  activeTab: TabId;
  consoleLogs: ConsoleLogEntry[];
  consoleFilterLevel: LogLevel | 'ALL';
  consoleSearchQuery: string;
  consoleAutoScroll: boolean;
  settings: {
    properties: Record<string, string>;
    raw: string;
    originalProperties: Record<string, string>;
    originalRaw: string;
    isDirty: boolean;
    activeCategory: PropertyCategory | 'ALL';
    editorMode: 'visual' | 'raw';
    validationErrors: Record<string, string>;
    currentPath?: string;
    hostPath?: string;
  };
  wsStatus: WsConnectionStatus;
  pendingActions: Set<string>;
}

// 7. Toast & Modal Options
export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ToastOptions {
  id?: string;
  type: ToastType;
  title: string;
  message: string;
  durationMs?: number;
}

export interface ModalButtonConfig {
  label: string;
  className?: string;
  onClick: (modal: HTMLElement) => Promise<boolean | void> | boolean | void;
}

export interface ModalOptions {
  title: string;
  bodyHtml: string;
  buttons: ModalButtonConfig[];
  closeOnBackdropClick?: boolean;
}

// 8. File System & Visual File Picker Models (Milestone 8)
export interface FsEntry {
  name: string;
  path: string;
  hostPath: string;
  isDirectory: boolean;
  isFile: boolean;
  isSymbolicLink?: boolean;
  isPropertiesFile: boolean;
  size: number;
  modifiedAt: number;
  accessible: boolean;
  extension?: string;
  error?: string;
}

export interface FsDirectorySummary {
  totalEntries: number;
  directoryCount: number;
  fileCount: number;
  propertiesFileCount: number;
}

export interface FsDirectoryListing {
  success: true;
  currentPath: string;
  hostPath: string;
  parentPath: string | null;
  parentHostPath: string | null;
  isRoot: boolean;
  drives: string[];
  entries: FsEntry[];
  summary: FsDirectorySummary;
}

export interface CurrentPathResponse {
  success: true;
  currentPath: string;
  hostPath: string;
  exists: boolean;
}

export interface SetPropertiesPathPayload {
  path: string;
}

export interface SetPropertiesPathResponse {
  success: true;
  message: string;
  path: string;
  hostPath: string;
  properties: Record<string, string>;
  raw: string;
}

export interface BreadcrumbSegment {
  name: string;
  path: string;
  isDrive: boolean;
  isCurrent: boolean;
}

export interface FilePickerOptions {
  initialPath?: string;
  onSelect?: (selectedPath: string, hostPath: string) => Promise<void> | void;
  /** File extensions that count as selectable (e.g. ['.properties', '.json']). Defaults to ['.properties'] */
  acceptExtensions?: string[];
}


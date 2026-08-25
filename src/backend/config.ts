export interface ServerConfig {
  httpPort: number;
  httpHost?: string;
  rconHost: string;
  rconPort: number;
  rconPassword: string;
  serverPropertiesPath: string;
  allowlistPath: string;
  playerLogPath?: string;
  proxyEnabled: boolean;
  proxyHost: string;
  proxyPort: number;
  proxyDestinationHost: string;
  proxyDestinationPort: number;
  proxyVersion?: string;
  mockMode: boolean;
  reconnectIntervalMs?: number;
}

export const defaultConfig: ServerConfig = {
  httpPort: Number(process.env.PORT) || 3000,
  httpHost: process.env.HOST || '0.0.0.0',
  rconHost: process.env.RCON_HOST || '127.0.0.1',
  rconPort: Number(process.env.RCON_PORT) || 19132,
  rconPassword: process.env.RCON_PASSWORD || 'minecraft',
  serverPropertiesPath: process.env.PROPERTIES_PATH || './server.properties',
  allowlistPath: process.env.ALLOWLIST_PATH || './allowlist.json',
  playerLogPath: process.env.PLAYER_LOG_PATH || '',
  proxyEnabled: process.env.PROXY_ENABLED === 'true',
  proxyHost: process.env.PROXY_HOST || '0.0.0.0',
  proxyPort: Number(process.env.PROXY_PORT) || 19134,
  proxyDestinationHost: process.env.PROXY_DESTINATION_HOST || process.env.RCON_HOST || '127.0.0.1',
  proxyDestinationPort: Number(process.env.PROXY_DESTINATION_PORT) || 19132,
  proxyVersion: process.env.PROXY_VERSION,
  mockMode: process.env.MOCK_MODE === 'true' || false,
};

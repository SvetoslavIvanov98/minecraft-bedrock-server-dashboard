import { describe, it, expect, afterAll } from 'vitest';
import { DeviceProxy } from '../../src/backend/services/device-proxy.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ping, ServerAdvertisement } = require('bedrock-protocol');

describe('DeviceProxy RakNet & Protocol Integration', () => {
  let proxy: DeviceProxy;
  const testProxyPort = 19138;
  const testBdsPort = 19139;

  afterAll(async () => {
    if (proxy) {
      await proxy.close();
    }
  });

  it('binds to UDP port, updates advertisement, and responds to RakNet Unconnected Ping', async () => {
    proxy = new DeviceProxy({
      host: '127.0.0.1',
      port: testProxyPort,
      destinationHost: '127.0.0.1',
      destinationPort: testBdsPort,
      version: '1.26.44',
      motd: 'Bedrock Test Proxy',
      maxPlayers: 15,
    });

    await proxy.start();
    expect(proxy.isListening()).toBe(true);

    // Perform RakNet UDP ping
    try {
      const response = await ping({
        host: '127.0.0.1',
        port: testProxyPort,
      });

      expect(response).toBeDefined();
      expect(response.motd).toBe('Bedrock Test Proxy');
      expect(response.protocol).toBe(2168);
      expect(response.version).toBe('1.26.44');
      expect(response.playersMax).toBe(15);
    } finally {
      await proxy.close();
      expect(proxy.isListening()).toBe(false);
    }
  }, 10000);
});

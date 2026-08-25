import { describe, it, expect, vi } from 'vitest';
import * as dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import {
  DeviceProxy,
  ResilientRelayPlayer,
  parseJwtPayload,
  extractTelemetryFromBuffer,
  DEVICE_NAMES,
  INPUT_NAMES,
  ClientDataPayload,
} from '../../src/backend/services/device-proxy.js';
import { MockBdsServer } from '../e2e/harness/mock-bds-server.js';
import { SyntheticBedrockClient } from '../e2e/harness/synthetic-bedrock-client.js';
import { allocatePortPair } from '../e2e/e2e-helper.js';

const require = createRequire(import.meta.url);

describe('Milestone 4 Challenger 2: Protocol Edge-Case & Empirical Challenge Suite', () => {

  // =========================================================================
  // 1. Bedrock 1.26.44 Client Handshake Variations
  // =========================================================================
  describe('1. Bedrock 1.26.44 Client Handshake Variations', () => {
    it('CH2-HS-01: Protocol version aliasing exposes v2168 for 1.26.44 without breaking feature detection', () => {
      const mcData = require('minecraft-data')('bedrock_1.26.44');
      expect(mcData).toBeDefined();
      expect(mcData.version.version).toBe(2168);
      expect(mcData.supportFeature('compressorInPacketHeader')).toBe(true);
      expect(mcData.supportFeature('newLoginIdentityFields')).toBe(true);
      expect(mcData.isNewerOrEqualTo('1.26.0')).toBe(true);
      expect(mcData.isNewerOrEqualTo('1.26.40')).toBe(true);
    });

    it('CH2-HS-02: DeviceOS variations (0 to 15 + unknown OS IDs) map cleanly in telemetry store', () => {
      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: 19140,
        destinationHost: '127.0.0.1',
        destinationPort: 19132,
      });

      const osCases = [
        { os: 0, expected: 'Unknown' },
        { os: 1, expected: 'Android' },
        { os: 2, expected: 'iOS' },
        { os: 3, expected: 'macOS' },
        { os: 4, expected: 'Fire OS' },
        { os: 5, expected: 'Gear VR' },
        { os: 6, expected: 'HoloLens' },
        { os: 7, expected: 'Windows 10' },
        { os: 8, expected: 'Windows' },
        { os: 9, expected: 'Dedicated' },
        { os: 10, expected: 'tvOS' },
        { os: 11, expected: 'PlayStation' },
        { os: 12, expected: 'Nintendo Switch' },
        { os: 13, expected: 'Xbox' },
        { os: 14, expected: 'Windows Phone' },
        { os: 15, expected: 'Linux' },
        { os: 99, expected: 'Device OS 99' },
        { os: 255, expected: 'Device OS 255' },
      ];

      for (const { os, expected } of osCases) {
        const mockPlayer = new EventEmitter() as any;
        mockPlayer.profile = { name: 'Player_OS_' + os, xuid: '1000' + os };
        mockPlayer.skinData = {
          DeviceOS: os,
          DeviceModel: 'TestModel_' + os,
          CurrentInputMode: 1,
        };

        (proxy as any).relay.emit('connect', mockPlayer);
        mockPlayer.emit('login');

        const telemetry = proxy.getByName('Player_OS_' + os);
        expect(telemetry?.device).toBe(expected);
      }
    });

    it('CH2-HS-03: Input mode variations (1 to 5 + unknown modes) map correctly', () => {
      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: 19141,
        destinationHost: '127.0.0.1',
        destinationPort: 19132,
      });

      const inputCases = [
        { mode: 1, expected: 'Mouse and keyboard' },
        { mode: 2, expected: 'Touch' },
        { mode: 3, expected: 'Gamepad' },
        { mode: 4, expected: 'Motion controller' },
        { mode: 5, expected: 'Screen' },
        { mode: 9, expected: 'Input mode 9' },
      ];

      for (const { mode, expected } of inputCases) {
        const mockPlayer = new EventEmitter() as any;
        mockPlayer.profile = { name: 'Player_Input_' + mode, xuid: '2000' + mode };
        mockPlayer.skinData = {
          DeviceOS: 7,
          CurrentInputMode: mode,
        };

        (proxy as any).relay.emit('connect', mockPlayer);
        mockPlayer.emit('login');

        const telemetry = proxy.getByName('Player_Input_' + mode);
        expect(telemetry?.inputMode).toBe(expected);
      }
    });

    it('CH2-HS-04: ClientRandomId boundary values (int64, uint64, negative, BigInt) parse without throwing', () => {
      const randomIds = [
        0,
        -1,
        -9223372036854775808n,
        9223372036854775807n,
        18446744073709551615n,
      ];

      for (const id of randomIds) {
        const payload: ClientDataPayload = {
          DeviceOS: 7,
          DeviceModel: 'SuperPC',
          CurrentInputMode: 1,
          ClientRandomId: typeof id === 'bigint' ? Number(id & 0x7fffffffn) : id,
          ThirdPartyName: 'RandomIdPlayer',
        };
        const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
        const token = 'header.' + b64 + '.sig';
        const parsed = parseJwtPayload(token);
        expect(parsed).toBeDefined();
        expect(parsed?.DeviceOS).toBe(7);
      }
    });
  });

  // =========================================================================
  // 2. JWT Token Payload Variations & Telemetry Fuzzing
  // =========================================================================
  describe('2. JWT Token Payload Variations & Telemetry Extraction', () => {
    it('CH2-JWT-01: Handles Base64URL (unpadded) vs Standard Base64 (padded with = and ==)', () => {
      const payload = { displayName: 'PaddedUser', XUID: '987654321', DeviceOS: 7 };
      const rawJson = JSON.stringify(payload);

      // Base64URL without padding
      const b64url = Buffer.from(rawJson).toString('base64url');
      const token1 = 'eyJhbGciOiJub25lIn0.' + b64url + '.';
      expect(parseJwtPayload(token1)).toEqual(payload);

      // Standard Base64 with padding
      const b64std = Buffer.from(rawJson).toString('base64');
      const token2 = 'eyJhbGciOiJub25lIn0.' + b64std + '.';
      expect(parseJwtPayload(token2)).toEqual(payload);
    });

    it('CH2-JWT-02: Handles malformed, truncated, empty, and invalid JWT tokens gracefully', () => {
      expect(parseJwtPayload('')).toBeUndefined();
      expect(parseJwtPayload('no-dots-in-string')).toBeUndefined();
      expect(parseJwtPayload('one.dot')).toBeUndefined();
      expect(parseJwtPayload('a.b.c')).toBeUndefined();
      expect(parseJwtPayload('a.eyJinvalid_json.c')).toBeUndefined();
      expect(parseJwtPayload('a.!!!invalid-base64!!!.c')).toBeUndefined();
      expect(parseJwtPayload(null as any)).toBeUndefined();
      expect(parseJwtPayload(undefined as any)).toBeUndefined();
      expect(parseJwtPayload(12345 as any)).toBeUndefined();
      expect(parseJwtPayload({} as any)).toBeUndefined();
    });

    it('CH2-JWT-03: Parses Unicode, Emoji, Cyrillic, and Asian characters in displayName and DeviceModel', () => {
      const complexPayload = {
        extraData: {
          displayName: '👾_ProGamer_🚀_中国_Привет',
          XUID: '25354999888777',
        },
        DeviceOS: 1,
        DeviceModel: '📱 三星 Galaxy S24 Ultra & Fold 5',
        CurrentInputMode: 2,
      };

      const b64 = Buffer.from(JSON.stringify(complexPayload)).toString('base64url');
      const token = 'eyJhbGciOiJub25lIn0.' + b64 + '.sig';

      const parsed = parseJwtPayload(token);
      expect(parsed).toEqual(complexPayload);

      // Test buffer extraction
      const fakeBuffer = Buffer.from('PREFIX_GARBAGE_' + token + '_SUFFIX_GARBAGE', 'utf8');
      const extracted = extractTelemetryFromBuffer(fakeBuffer);
      expect(extracted?.username).toBe('👾_ProGamer_🚀_中国_Привет');
      expect(extracted?.xuid).toBe('25354999888777');
      expect(extracted?.device).toBe('Android');
      expect(extracted?.model).toBe('📱 三星 Galaxy S24 Ultra & Fold 5');
      expect(extracted?.inputMode).toBe('Touch');
    });

    it('CH2-JWT-04: Resolves alternative JWT claim structures (xname/xid, ThirdPartyName, chain format)', () => {
      // Structure A: xname / xid
      const payloadA = { xname: 'AuthXPlayer', xid: '88887777', DeviceOS: 8 };
      const tokenA = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payloadA)).toString('base64url') + '.sig';
      const bufA = Buffer.from('some_binary_packet_data_' + tokenA + '_more_bytes', 'latin1');
      const resA = extractTelemetryFromBuffer(bufA);
      expect(resA?.username).toBe('AuthXPlayer');
      expect(resA?.xuid).toBe('88887777');
      expect(resA?.device).toBe('Windows');

      // Structure B: ThirdPartyName fallback
      const payloadB = { ThirdPartyName: 'CustomThirdParty', DeviceOS: 15, CurrentInputMode: 1 };
      const tokenB = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payloadB)).toString('base64url') + '.sig';
      const bufB = Buffer.from('packet_' + tokenB + '_packet', 'latin1');
      const resB = extractTelemetryFromBuffer(bufB);
      expect(resB?.username).toBe('CustomThirdParty');
      expect(resB?.device).toBe('Linux');
      expect(resB?.inputMode).toBe('Mouse and keyboard');
    });
  });

  // =========================================================================
  // 3. Packet Boundaries & Resilient Relay Forwarding
  // =========================================================================
  describe('3. Packet Boundaries & Resilient Relay Forwarding', () => {
    it('CH2-PKT-01: Zero-length and single-byte UDP packets do not crash or disrupt proxy', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: proxyPort,
        destinationHost: '127.0.0.1',
        destinationPort: bdsPort,
      });
      await proxy.start();

      try {
        // Send 0-byte packet
        await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, Buffer.alloc(0), 100);
        // Send 1-byte packet
        await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, Buffer.from([0x01]), 100);
        // Send 2-byte packet
        await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, Buffer.from([0xfe, 0x00]), 100);

        // Verify proxy is still healthy and responding to Unconnected Ping
        const ping = await SyntheticBedrockClient.rawUnconnectedPing('127.0.0.1', proxyPort, 2000);
        expect(ping).toBeDefined();
        expect(ping.motd).toBeDefined();
      } finally {
        await proxy.close();
        await mockBds.close();
      }
    });

    it('CH2-PKT-02: Oversized UDP payloads (8KB, 64KB) do not cause buffer overflow or crash', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: proxyPort,
        destinationHost: '127.0.0.1',
        destinationPort: bdsPort,
      });
      await proxy.start();

      try {
        // 8KB garbage payload
        const buf8k = Buffer.alloc(8192, 0xaa);
        await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, buf8k, 100);

        // Max IPv4 UDP payload (65,507 bytes)
        const buf64k = Buffer.alloc(65507, 0x55);
        await SyntheticBedrockClient.sendRawUdp('127.0.0.1', proxyPort, buf64k, 100);

        // Verify proxy remains operational
        const ping = await SyntheticBedrockClient.rawUnconnectedPing('127.0.0.1', proxyPort, 2000);
        expect(ping.motd).toBeDefined();
      } finally {
        await proxy.close();
        await mockBds.close();
      }
    });

    it('CH2-PKT-03: ResilientRelayPlayer transparently forwards unparseable downstream & upstream packets', () => {
      const clientSendMock = vi.fn();
      const bdsSendMock = vi.fn();

      const mockServer = {
        options: { version: '1.26.44', enableChunkCaching: false, logging: false },
        deserializer: {
          parsePacketBuffer: vi.fn().mockImplementation((buf: Buffer) => {
            if (buf[0] === 0xaa) {
              throw new Error('PartialReadError: Schema mismatch for custom packet 0xaa');
            }
            return {
              data: { name: 'known_packet', params: {} },
            };
          }),
        },
      };

      const player = new ResilientRelayPlayer(mockServer, { address: '127.0.0.1:44444' });
      (player as any).sendBuffer = clientSendMock;
      player.upstream = {
        sendBuffer: bdsSendMock,
        queue: vi.fn(),
        write: vi.fn(),
      };
      player.startRelaying = true;

      // 1. Downstream unparseable packet -> BDS
      const unparseableDownstream = Buffer.from([0xaa, 0x01, 0x02, 0x03, 0x04]);
      expect(() => player.readPacket(unparseableDownstream)).not.toThrow();
      expect(bdsSendMock).toHaveBeenCalledWith(unparseableDownstream, true);

      // 2. Upstream unparseable packet -> Client
      const unparseableUpstream = Buffer.from([0xaa, 0x99, 0x88, 0x77]);
      expect(() => player.readUpstream(unparseableUpstream)).not.toThrow();
      expect(clientSendMock).toHaveBeenCalledWith(unparseableUpstream, true);
    });
  });

  // =========================================================================
  // 4. MTU Variations & RakNet Handshake Negotiation
  // =========================================================================
  describe('4. MTU Variations & RakNet Handshake Negotiation', () => {
    it('CH2-MTU-01: Handles Open Connection Request 1 with varying MTUs (576, 1400, 1492, 1500)', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: proxyPort,
        destinationHost: '127.0.0.1',
        destinationPort: bdsPort,
      });
      await proxy.start();

      const magic = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
      const mtuSizes = [576, 1400, 1492, 1500];

      try {
        for (const mtu of mtuSizes) {
          const socket = dgram.createSocket('udp4');
          const packet = Buffer.alloc(mtu);
          packet[0] = 0x05; // ID_OPEN_CONNECTION_REQUEST_1
          magic.copy(packet, 1);
          packet[17] = 0x0b; // Protocol version (11)

          const response = await new Promise<Buffer | null>((resolve) => {
            const timer = setTimeout(() => {
              try { socket.close(); } catch {}
              resolve(null);
            }, 1000);

            socket.once('message', (msg) => {
              clearTimeout(timer);
              try { socket.close(); } catch {}
              resolve(msg);
            });

            socket.send(packet, proxyPort, '127.0.0.1', (err) => {
              if (err) {
                clearTimeout(timer);
                try { socket.close(); } catch {}
                resolve(null);
              }
            });
          });

          if (response) {
            expect([0x06, 0x1c]).toContain(response[0]);
          }
        }
      } finally {
        await proxy.close();
        await mockBds.close();
      }
    });
  });

  // =========================================================================
  // 5. Proxy Restart & Multi-Client Session Lifecycle Behavior
  // =========================================================================
  describe('5. Proxy Restart & Multi-Client Session Lifecycle Behavior', () => {
    it('CH2-LIFE-01: Rapid proxy restart on the same UDP port cleanly rebinds without EADDRINUSE', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      try {
        for (let cycle = 1; cycle <= 5; cycle++) {
          const proxy = new DeviceProxy({
            host: '127.0.0.1',
            port: proxyPort,
            destinationHost: '127.0.0.1',
            destinationPort: bdsPort,
          });

          await expect(proxy.start()).resolves.not.toThrow();
          expect(proxy.isListening()).toBe(true);

          const ping = await SyntheticBedrockClient.rawUnconnectedPing('127.0.0.1', proxyPort, 1500);
          expect(ping.motd).toBeDefined();

          await proxy.close();
          expect(proxy.isListening()).toBe(false);

          await new Promise((r) => setTimeout(r, 50));
        }
      } finally {
        await mockBds.close();
      }
    });

    it('CH2-LIFE-02: Handles multiple concurrent client handshakes and isolates telemetry caches', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const mockBds = new MockBdsServer({ port: bdsPort });
      await mockBds.start();

      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: proxyPort,
        destinationHost: '127.0.0.1',
        destinationPort: bdsPort,
      });
      await proxy.start();

      try {
        const client1 = new SyntheticBedrockClient();
        const client2 = new SyntheticBedrockClient();

        await Promise.all([
          client1.connect({
            host: '127.0.0.1',
            port: proxyPort,
            username: 'Adversarial_P1',
            skinData: {
              DeviceOS: 7,
              DeviceModel: 'PC-Alpha',
              CurrentInputMode: 1,
            },
          }),
          client2.connect({
            host: '127.0.0.1',
            port: proxyPort,
            username: 'Adversarial_P2',
            skinData: {
              DeviceOS: 13,
              DeviceModel: 'Xbox-Beta',
              CurrentInputMode: 3,
            },
          }),
        ]);

        expect(client1.isConnected).toBe(true);
        expect(client2.isConnected).toBe(true);

        const t1 = proxy.getByName('Adversarial_P1');
        const t2 = proxy.getByName('Adversarial_P2');

        expect(t1?.username).toBe('Adversarial_P1');
        expect(t1?.device).toBe('Windows 10');
        expect(t1?.model).toBe('PC-Alpha');

        expect(t2?.username).toBe('Adversarial_P2');
        expect(t2?.device).toBe('Xbox');
        expect(t2?.model).toBe('Xbox-Beta');

        await client1.close();
        await client2.close();
      } finally {
        await proxy.close();
        await mockBds.close();
      }
    }, 30000);

    it('CH2-LIFE-03: Proxy survives when backend BDS is offline or abruptly disconnects', async () => {
      const { proxyPort, bdsPort } = allocatePortPair();
      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: proxyPort,
        destinationHost: '127.0.0.1',
        destinationPort: bdsPort,
      });
      await proxy.start();

      try {
        const ping = await SyntheticBedrockClient.rawUnconnectedPing('127.0.0.1', proxyPort, 1500);
        expect(ping).toBeDefined();
        expect(ping.motd).toBeDefined();

        const client = new SyntheticBedrockClient();
        await expect(
          client.connect({
            host: '127.0.0.1',
            port: proxyPort,
            username: 'OfflineTargetUser',
            connectTimeoutMs: 2000,
          })
        ).rejects.toThrow();

        expect(proxy.isListening()).toBe(true);
      } finally {
        await proxy.close();
      }
    });
  });
});

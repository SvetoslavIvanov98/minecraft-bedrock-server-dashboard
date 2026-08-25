import { describe, it, expect, vi } from 'vitest';
import {
  DeviceProxy,
  parseJwtPayload,
  DEVICE_NAMES,
  INPUT_NAMES,
  ResilientRelayPlayer,
} from '../../src/backend/services/device-proxy.js';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);

describe('Minecraft Bedrock 1.26.44 Protocol Definition', () => {
  it('loads bedrock_1.26.44 correctly with protocol version 2168', () => {
    const mcData = require('minecraft-data')('bedrock_1.26.44');
    expect(mcData).not.toBeNull();
    expect(mcData.version.version).toBe(2168);
    expect(mcData.version.minecraftVersion).toBe('1.26.40'); // aliased data
  });

  it('supports compressorInPacketHeader and newLoginIdentityFields for 1.26.44', () => {
    const mcData = require('minecraft-data')('bedrock_1.26.44');
    expect(mcData.supportFeature('compressorInPacketHeader')).toBe(true);
    expect(mcData.supportFeature('newLoginIdentityFields')).toBe(true);
  });

  it('evaluates isNewerOrEqualTo 1.19.30 as true', () => {
    const mcData = require('minecraft-data')('bedrock_1.26.44');
    expect(mcData.isNewerOrEqualTo('1.19.30')).toBe(true);
  });
});

describe('DeviceProxy Telemetry & Utilities', () => {
  describe('parseJwtPayload', () => {
    it('parses valid base64url and standard base64 JWT payloads', () => {
      const payload = { DeviceOS: 7, DeviceModel: 'TestPC', CurrentInputMode: 1 };
      const base64Url = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const token = `header.${base64Url}.signature`;

      const result = parseJwtPayload(token);
      expect(result).toEqual(payload);
    });

    it('returns undefined for invalid or empty tokens', () => {
      expect(parseJwtPayload('')).toBeUndefined();
      expect(parseJwtPayload('invalid')).toBeUndefined();
      expect(parseJwtPayload('a.invalid_base64!%%.c')).toBeUndefined();
    });
  });

  describe('DEVICE_NAMES and INPUT_NAMES mappings', () => {
    it('maps known Bedrock DeviceOS identifiers correctly', () => {
      expect(DEVICE_NAMES[1]).toBe('Android');
      expect(DEVICE_NAMES[2]).toBe('iOS');
      expect(DEVICE_NAMES[7]).toBe('Windows 10');
      expect(DEVICE_NAMES[11]).toBe('PlayStation');
      expect(DEVICE_NAMES[12]).toBe('Nintendo Switch');
      expect(DEVICE_NAMES[13]).toBe('Xbox');
      expect(DEVICE_NAMES[15]).toBe('Linux');
    });

    it('maps known Bedrock input mode identifiers correctly', () => {
      expect(INPUT_NAMES[1]).toBe('Mouse and keyboard');
      expect(INPUT_NAMES[2]).toBe('Touch');
      expect(INPUT_NAMES[3]).toBe('Gamepad');
      expect(INPUT_NAMES[4]).toBe('Motion controller');
    });
  });

  describe('DeviceProxy Store & Event Handling', () => {
    it('captures player telemetry on login and retrieves by name and XUID', () => {
      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: 19134,
        destinationHost: '127.0.0.1',
        destinationPort: 19132,
        version: '1.26.44',
      });

      // Simulate a player connecting and emitting loggingIn with JWT tokens
      const mockPlayer = new EventEmitter() as any;
      mockPlayer.profile = { name: 'PlayerOne', xuid: '253541234567890' };
      mockPlayer.skinData = {
        DeviceOS: 7,
        DeviceModel: 'Custom Desktop',
        CurrentInputMode: 1,
      };

      // Emit connect to register listeners
      (proxy as any).relay.emit('connect', mockPlayer);

      // Emit login
      mockPlayer.emit('login');

      const telemetry = proxy.getByName('PlayerOne');
      expect(telemetry).toBeDefined();
      expect(telemetry?.username).toBe('PlayerOne');
      expect(telemetry?.device).toBe('Windows 10');
      expect(telemetry?.model).toBe('Custom Desktop');
      expect(telemetry?.inputMode).toBe('Mouse and keyboard');
      expect(telemetry?.xuid).toBe('253541234567890');

      // Retrieve by XUID
      const byXuid = proxy.getByXuid('253541234567890');
      expect(byXuid).toEqual(telemetry);

      // Clean up on close event
      mockPlayer.emit('close');
      expect(proxy.getByName('PlayerOne')).toBeUndefined();
      expect(proxy.getByXuid('253541234567890')).toBeUndefined();
    });

    it('extracts telemetry non-blockingly from early loggingIn packet tokens', () => {
      const proxy = new DeviceProxy({
        host: '127.0.0.1',
        port: 19134,
        destinationHost: '127.0.0.1',
        destinationPort: 19132,
        version: '1.26.44',
      });

      const mockPlayer = new EventEmitter() as any;
      (proxy as any).relay.emit('connect', mockPlayer);

      const clientPayload = {
        DeviceOS: 13,
        DeviceModel: 'Xbox Series X',
        CurrentInputMode: 3,
        ThirdPartyName: 'ConsoleGamer',
      };
      const clientJwt = `header.${Buffer.from(JSON.stringify(clientPayload)).toString('base64url')}.sig`;

      const identityPayload = {
        extraData: {
          displayName: 'ConsoleGamer',
          XUID: '253549999999999',
        },
      };
      const chainJwt = `header.${Buffer.from(JSON.stringify(identityPayload)).toString('base64url')}.sig`;
      const identityJson = JSON.stringify({ chain: [chainJwt] });

      mockPlayer.emit('loggingIn', {
        params: {
          tokens: {
            client: clientJwt,
            identity: identityJson,
          },
        },
      });

      const telemetry = proxy.getByName('ConsoleGamer');
      expect(telemetry).toBeDefined();
      expect(telemetry?.device).toBe('Xbox');
      expect(telemetry?.model).toBe('Xbox Series X');
      expect(telemetry?.inputMode).toBe('Gamepad');
      expect(telemetry?.xuid).toBe('253549999999999');
    });
  });

  describe('ResilientRelayPlayer Forwarding', () => {
    it('instantiates ResilientRelayPlayer and safely initializes state queues', () => {
      const mockServer = {
        options: { version: '1.26.44', enableChunkCaching: false, logging: false },
        deserializer: {
          parsePacketBuffer: vi.fn(),
        },
      };
      const mockConn = { address: '127.0.0.1:55555' };
      const player = new ResilientRelayPlayer(mockServer, mockConn);

      expect(player.startRelaying).toBe(false);
      expect(player.downQ).toEqual([]);
      expect(player.upQ).toEqual([]);
      expect(player.enableChunkCaching).toBe(false);
    });

    it('forwards raw packet buffer when upstream packet deserialization fails', () => {
      const sendBufferMock = vi.fn();
      const mockServer = {
        options: { version: '1.26.44', enableChunkCaching: false, logging: false },
        deserializer: {
          parsePacketBuffer: vi.fn().mockImplementation(() => {
            throw new Error('PartialReadError: VarInt unexpected buffer end');
          }),
        },
      };
      const mockConn = { address: '127.0.0.1:55555' };
      const player = new ResilientRelayPlayer(mockServer, mockConn);
      (player as any).sendBuffer = sendBufferMock;
      player.startRelaying = true;

      const rawBuffer = Buffer.from([0x99, 0x01, 0x02, 0x03]);
      expect(() => player.readUpstream(rawBuffer)).not.toThrow();
      expect(sendBufferMock).toHaveBeenCalledWith(rawBuffer, true);
    });

    it('forwards raw packet buffer when downstream packet deserialization fails', () => {
      const upstreamSendBufferMock = vi.fn();
      const mockServer = {
        options: { version: '1.26.44', enableChunkCaching: false, logging: false },
        deserializer: {
          parsePacketBuffer: vi.fn().mockImplementation(() => {
            throw new Error('Unrecognized packet ID 0xfe');
          }),
        },
      };
      const mockConn = { address: '127.0.0.1:55555' };
      const player = new ResilientRelayPlayer(mockServer, mockConn);
      player.upstream = {
        sendBuffer: upstreamSendBufferMock,
        write: vi.fn(),
        queue: vi.fn(),
      };
      player.startRelaying = true;

      const rawBuffer = Buffer.from([0xfe, 0x11, 0x22]);
      expect(() => player.readPacket(rawBuffer)).not.toThrow();
      expect(upstreamSendBufferMock).toHaveBeenCalledWith(rawBuffer, true);
    });
  });
});

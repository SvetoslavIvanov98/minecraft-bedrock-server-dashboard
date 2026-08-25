import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as net from 'node:net';
import { MockBedrockRconServer } from '../../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../../src/backend/rcon/rcon-client.js';
import { encodePacket, PacketAccumulator, MIN_FRAME_SIZE } from '../../src/backend/rcon/packet.js';
import { RconPacketType } from '../../src/backend/rcon/types.js';
import {
  RconAuthenticationError,
  RconTimeoutError,
  RconDisconnectedError,
  RconMalformedPacketError,
} from '../../src/backend/rcon/errors.js';

describe('Adversarial RCON Stress & Robustness Suite', () => {
  let server: MockBedrockRconServer;
  let port: number;
  const password = 'adversarial_test_pass';

  beforeEach(async () => {
    server = new MockBedrockRconServer({
      port: 0,
      password,
      initialPlayers: ['Player1', 'Player2', 'Player3'],
      maxPlayers: 20,
    });
    port = await server.start();
  });

  afterEach(async () => {
    if (server && server.isRunning()) {
      await server.stop();
    }
  });

  describe('1. TCP Chunk Fragmentation Stress (1-byte chunks & multi-byte UTF-8)', () => {
    it('should correctly assemble 1-byte TCP chunks across large UTF-8 responses with emojis and non-ASCII chars', async () => {
      // Register custom command returning complex UTF-8 string
      const complexOutput = '🎮 [Server] Привет мир! 🚀 🌟 1234567890 §aColor §cFormatting §lBold! 漢字 한국어 العربية';
      server.registerCommand('stress_utf8', () => complexOutput);

      // Enable 1-byte chunking simulation
      server.setSimulateChunking(true, 1, 1);

      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
        timeoutMs: 10000,
      });

      await client.connect();
      const response = await client.sendCommand('stress_utf8');
      expect(response).toBe(complexOutput);
      await client.disconnect();
    });

    it('should handle accumulator receiving arbitrary slice sizes (1 to 7 bytes) without desync', () => {
      const accumulator = new PacketAccumulator();
      const p1 = encodePacket(1, RconPacketType.RESPONSE_VALUE, 'First packet with some text');
      const p2 = encodePacket(2, RconPacketType.RESPONSE_VALUE, 'Second packet with UTF-8: 🌍🌎🌏');
      const p3 = encodePacket(3, RconPacketType.RESPONSE_VALUE, '');
      const fullBuffer = Buffer.concat([p1, p2, p3]);

      const extractedPackets: Array<{ id: number; body: string }> = [];
      let offset = 0;

      // Slice buffer in varying sizes: 1, 2, 3, 4, 5, 6, 7 bytes
      let sliceSize = 1;
      while (offset < fullBuffer.length) {
        const nextChunk = fullBuffer.subarray(offset, Math.min(offset + sliceSize, fullBuffer.length));
        offset += sliceSize;
        sliceSize = (sliceSize % 7) + 1;

        accumulator.append(nextChunk);
        const packets = accumulator.extractPackets();
        for (const p of packets) {
          extractedPackets.push({ id: p.id, body: p.body });
        }
      }

      expect(extractedPackets.length).toBe(3);
      expect(extractedPackets[0]).toEqual({ id: 1, body: 'First packet with some text' });
      expect(extractedPackets[1]).toEqual({ id: 2, body: 'Second packet with UTF-8: 🌍🌎🌏' });
      expect(extractedPackets[2]).toEqual({ id: 3, body: '' });
      expect(accumulator.length).toBe(0);
    });
  });

  describe('2. Concurrency Burst Stress (50+ simultaneous in-flight commands)', () => {
    it('should process a burst of 50 simultaneous commands with strict FIFO ordering and no dropped responses', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
        timeoutMs: 15000,
      });

      await client.connect();

      const numCommands = 50;
      const promises: Promise<string>[] = [];
      const expected: string[] = [];

      for (let i = 0; i < numCommands; i++) {
        const msg = `burst_message_${i}`;
        promises.push(client.sendCommand(`say ${msg}`));
        expected.push(`[Server] ${msg}`);
      }

      const results = await Promise.all(promises);

      expect(results.length).toBe(numCommands);
      for (let i = 0; i < numCommands; i++) {
        expect(results[i]).toBe(expected[i]);
      }

      await client.disconnect();
    });

    it('should handle mixed commands (say, list, gamerule, help) concurrently without race condition', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
        timeoutMs: 15000,
      });

      await client.connect();

      const commands = [
        'list',
        'say alpha',
        'gamerule pvp',
        'say beta',
        'list ids',
        'say gamma',
        'gamerule showcoordinates',
        'help',
        'say delta',
        'list',
      ];

      const results = await Promise.all(commands.map((cmd) => client.sendCommand(cmd)));

      expect(results[0]).toContain('players online:');
      expect(results[1]).toBe('[Server] alpha');
      expect(results[2]).toContain('Gamerule pvp is currently set to:');
      expect(results[3]).toBe('[Server] beta');
      expect(results[4]).toContain('(xuid:');
      expect(results[5]).toBe('[Server] gamma');
      expect(results[6]).toContain('Gamerule showcoordinates is currently set to:');
      expect(results[7]).toContain('Commands available:');
      expect(results[8]).toBe('[Server] delta');
      expect(results[9]).toContain('players online:');

      await client.disconnect();
    });
  });

  describe('3. Socket Drops, Reconnection & Abrupt Disconnect Cycles', () => {
    it('should reject pending commands immediately when socket is forcefully closed', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
        timeoutMs: 5000,
      });

      await client.connect();

      // Delay response on mock server so command stays in flight
      server.setResponseDelay(1000);

      const commandPromise = client.sendCommand('say hello');

      // Give 50ms for the packet to be sent
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Force socket termination
      server.forceCloseSockets();

      await expect(commandPromise).rejects.toThrow(RconDisconnectedError);
      expect(client.isConnected()).toBe(false);
      expect(client.getState()).toBe('DISCONNECTED');
    });

    it('should handle rapid connect/disconnect cycles (20 iterations) without resource leak', async () => {
      for (let i = 0; i < 20; i++) {
        const client = new RconClient({
          host: '127.0.0.1',
          port,
          password,
        });

        await client.connect();
        expect(client.isConnected()).toBe(true);

        const res = await client.sendCommand('list');
        expect(res).toContain('players online:');

        await client.disconnect();
        expect(client.isConnected()).toBe(false);
        expect(client.getState()).toBe('DISCONNECTED');
      }
    });

    it('should auto-reconnect across multiple sequential disconnects', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
        autoReconnect: true,
        reconnectIntervalMs: 100,
        maxReconnectAttempts: 5,
      });

      await client.connect();

      for (let cycle = 0; cycle < 3; cycle++) {
        expect(client.isConnected()).toBe(true);

        // Force disconnect
        server.forceCloseSockets();

        // Wait for auto-reconnect (100ms interval + connect handshake ~150ms)
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(client.isConnected()).toBe(true);
        const res = await client.sendCommand(`say reconnect cycle ${cycle}`);
        expect(res).toBe(`[Server] reconnect cycle ${cycle}`);
      }

      await client.disconnect();
    });
  });

  describe('4. Malformed Packets & Attack Payloads', () => {
    it('should handle raw malformed packets sent to Mock Server without crashing the server', async () => {
      // Connect a raw net.Socket to the server
      const rawSocket = net.createConnection({ host: '127.0.0.1', port });

      await new Promise((resolve) => rawSocket.on('connect', resolve));

      // 1. Send negative length header
      const negativeLenBuf = Buffer.alloc(14);
      negativeLenBuf.writeInt32LE(-50, 0);
      rawSocket.write(negativeLenBuf);

      await new Promise((resolve) => setTimeout(resolve, 50));

      // Server should still be running and accept a valid RCON client
      const validClient = new RconClient({ host: '127.0.0.1', port, password });
      await validClient.connect();
      const res = await validClient.sendCommand('list');
      expect(res).toContain('players online:');
      await validClient.disconnect();
    });

    it('should handle oversized packet length header (> 64KB) gracefully', async () => {
      const rawSocket = net.createConnection({ host: '127.0.0.1', port });
      await new Promise((resolve) => rawSocket.on('connect', resolve));

      // Send length = 100000
      const oversizedBuf = Buffer.alloc(14);
      oversizedBuf.writeInt32LE(100000, 0);
      rawSocket.write(oversizedBuf);

      await new Promise((resolve) => setTimeout(resolve, 50));

      // Server survives
      expect(server.isRunning()).toBe(true);
    });

    it('should handle random binary garbage without crashing', async () => {
      const rawSocket = net.createConnection({ host: '127.0.0.1', port });
      await new Promise((resolve) => rawSocket.on('connect', resolve));

      const garbage = Buffer.from([
        0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00,
        0xde, 0xad, 0xbe, 0xef, 0x12, 0x34, 0x56, 0x78,
      ]);
      rawSocket.write(garbage);

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(server.isRunning()).toBe(true);
    });
  });

  describe('5. Auth Brute Force & Concurrent Unauthenticated Clients', () => {
    it('should reject unauthenticated command attempts', async () => {
      const rawSocket = net.createConnection({ host: '127.0.0.1', port });
      await new Promise((resolve) => rawSocket.on('connect', resolve));

      // Send EXEC_COMMAND without AUTH
      const cmdPacket = encodePacket(99, RconPacketType.EXEC_COMMAND, 'list');
      rawSocket.write(cmdPacket);

      const responseBuffer = await new Promise<Buffer>((resolve) => {
        rawSocket.once('data', resolve);
      });

      const { packets } = new PacketAccumulator().extractPackets.call({
        buffer: responseBuffer,
      }) || { packets: [] };

      // Try decoding with tryDecodePacket
      const decoded = (await import('../../src/backend/rcon/packet.js')).tryDecodePacket(responseBuffer);
      expect(decoded.packet?.body).toBe('Authentication required');

      rawSocket.destroy();
    });

    it('should withstand 20 simultaneous brute-force auth attempts while serving a legitimate client', async () => {
      const bruteForcePromises = [];

      for (let i = 0; i < 20; i++) {
        const client = new RconClient({
          host: '127.0.0.1',
          port,
          password: `wrong_password_${i}`,
        });
        bruteForcePromises.push(
          client.connect().catch((err) => err)
        );
      }

      const results = await Promise.all(bruteForcePromises);
      for (const res of results) {
        expect(res).toBeInstanceOf(RconAuthenticationError);
      }

      // Legitimate client connects simultaneously
      const legitimateClient = new RconClient({
        host: '127.0.0.1',
        port,
        password,
      });

      await legitimateClient.connect();
      expect(legitimateClient.isConnected()).toBe(true);
      const listOutput = await legitimateClient.sendCommand('list');
      expect(listOutput).toContain('players online:');
      await legitimateClient.disconnect();
    });
  });

  describe('6. Edge Cases & Protocol Nuances', () => {
    it('should reject sendCommand when client is not connected', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
      });

      await expect(client.sendCommand('say test')).rejects.toThrow(RconDisconnectedError);
    });

    it('should reject second connect() call when already connecting', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
      });

      const conn1 = client.connect();
      await expect(client.connect()).rejects.toThrow('Connection attempt is already in progress');
      await conn1;
      await client.disconnect();
    });

    it('should handle command that returns empty string or whitespace', async () => {
      const client = new RconClient({
        host: '127.0.0.1',
        port,
        password,
      });
      await client.connect();

      const emptyRes = await client.sendCommand('   ');
      expect(emptyRes).toBe('');

      await client.disconnect();
    });
  });
});

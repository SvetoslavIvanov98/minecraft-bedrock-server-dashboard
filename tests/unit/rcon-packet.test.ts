import { describe, it, expect } from 'vitest';
import {
  encodePacket,
  tryDecodePacket,
  decodePackets,
  PacketAccumulator,
  MIN_PACKET_LENGTH,
  MIN_FRAME_SIZE,
} from '../../src/backend/rcon/packet.js';
import { RconPacketType } from '../../src/backend/rcon/types.js';
import { RconMalformedPacketError } from '../../src/backend/rcon/errors.js';

describe('RCON Packet Encoding & Decoding (Unit)', () => {
  it('should correctly encode an AUTH packet with Little-Endian headers', () => {
    const id = 101;
    const type = RconPacketType.AUTH;
    const body = 'secret123';

    const packet = encodePacket(id, type, body);

    // Expected length = body.length (9) + 10 = 19
    // Total frame size = 19 + 4 = 23
    expect(packet.length).toBe(23);

    // Verify Little-Endian header fields
    expect(packet.readInt32LE(0)).toBe(19); // Length
    expect(packet.readInt32LE(4)).toBe(101); // Request ID
    expect(packet.readInt32LE(8)).toBe(3); // Type (AUTH)

    // Verify payload body
    const payload = packet.subarray(12, 12 + 9).toString('utf-8');
    expect(payload).toBe('secret123');

    // Verify two trailing 0x00 null bytes
    expect(packet.readUInt8(21)).toBe(0x00);
    expect(packet.readUInt8(22)).toBe(0x00);
  });

  it('should correctly encode and decode an empty body packet', () => {
    const id = 1;
    const type = RconPacketType.EXEC_COMMAND;
    const body = '';

    const encoded = encodePacket(id, type, body);

    expect(encoded.length).toBe(MIN_FRAME_SIZE); // 14 bytes
    expect(encoded.readInt32LE(0)).toBe(MIN_PACKET_LENGTH); // 10

    const result = tryDecodePacket(encoded);
    expect(result.packet).not.toBeNull();
    expect(result.bytesRead).toBe(14);
    expect(result.packet?.id).toBe(1);
    expect(result.packet?.type).toBe(RconPacketType.EXEC_COMMAND);
    expect(result.packet?.body).toBe('');
  });

  it('should correctly encode and decode multibyte UTF-8 characters', () => {
    const id = 202;
    const type = RconPacketType.RESPONSE_VALUE;
    const body = 'Привет, мир! 🎮 §aMinecraft Bedrock §cServer';

    const encoded = encodePacket(id, type, body);
    const result = tryDecodePacket(encoded);

    expect(result.packet).not.toBeNull();
    expect(result.packet?.id).toBe(id);
    expect(result.packet?.type).toBe(type);
    expect(result.packet?.body).toBe(body);
    expect(result.bytesRead).toBe(encoded.length);
  });

  it('should return packet: null when buffer has fewer than 4 bytes', () => {
    const partial = Buffer.from([0x0e, 0x00]); // Only 2 bytes
    const result = tryDecodePacket(partial);
    expect(result.packet).toBeNull();
    expect(result.bytesRead).toBe(0);
  });

  it('should return packet: null when buffer contains a partial frame', () => {
    const id = 5;
    const type = RconPacketType.EXEC_COMMAND;
    const body = 'A long command string for testing partial reception';
    const fullPacket = encodePacket(id, type, body);

    // Sliced before end
    const partial = fullPacket.subarray(0, 10);
    const result = tryDecodePacket(partial);
    expect(result.packet).toBeNull();
    expect(result.bytesRead).toBe(0);
  });

  it('should decode multiple coalesced packets in a single buffer', () => {
    const p1 = encodePacket(1, RconPacketType.EXEC_COMMAND, 'list');
    const p2 = encodePacket(2, RconPacketType.EXEC_COMMAND, 'help');
    const p3 = encodePacket(3, RconPacketType.AUTH, 'password');

    const combined = Buffer.concat([p1, p2, p3]);
    const { packets, remainder } = decodePackets(combined);

    expect(packets.length).toBe(3);
    expect(remainder.length).toBe(0);

    expect(packets[0].id).toBe(1);
    expect(packets[0].body).toBe('list');

    expect(packets[1].id).toBe(2);
    expect(packets[1].body).toBe('help');

    expect(packets[2].id).toBe(3);
    expect(packets[2].body).toBe('password');
  });

  it('should throw RconMalformedPacketError when length header is below minimum (< 10)', () => {
    const corrupt = Buffer.alloc(14);
    corrupt.writeInt32LE(5, 0); // Length = 5 (invalid)
    corrupt.writeInt32LE(1, 4);
    corrupt.writeInt32LE(0, 8);

    expect(() => tryDecodePacket(corrupt)).toThrow(RconMalformedPacketError);
  });

  it('should throw RconMalformedPacketError when length header exceeds 65536', () => {
    const corrupt = Buffer.alloc(14);
    corrupt.writeInt32LE(70000, 0); // Length = 70000 (invalid)

    expect(() => tryDecodePacket(corrupt)).toThrow(RconMalformedPacketError);
  });

  it('should accumulate fragmented byte-by-byte chunks using PacketAccumulator', () => {
    const accumulator = new PacketAccumulator();
    const packet = encodePacket(42, RconPacketType.EXEC_COMMAND, 'say Hello World');

    const extracted: Array<{ id: number; body: string }> = [];

    // Feed one byte at a time
    for (let i = 0; i < packet.length; i++) {
      accumulator.append(packet.subarray(i, i + 1));
      const packets = accumulator.extractPackets();
      for (const p of packets) {
        extracted.push({ id: p.id, body: p.body });
      }
    }

    expect(extracted.length).toBe(1);
    expect(extracted[0].id).toBe(42);
    expect(extracted[0].body).toBe('say Hello World');
    expect(accumulator.length).toBe(0);
  });
});

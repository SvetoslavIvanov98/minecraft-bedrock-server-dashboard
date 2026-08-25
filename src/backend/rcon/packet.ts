import { RconPacket, RconPacketType } from './types.js';
import { RconMalformedPacketError } from './errors.js';

/** Minimum valid payload length header (4 id + 4 type + 1 null + 1 pad) */
export const MIN_PACKET_LENGTH = 10;
/** Minimum total wire frame length including the 4-byte length header itself */
export const MIN_FRAME_SIZE = 14;
/** Maximum permissible RCON packet payload length (64 KB security limit) */
export const MAX_PACKET_LENGTH = 65536;

/**
 * Encodes an RCON packet into a Little-Endian binary Buffer.
 *
 * @param id - Client request identifier
 * @param type - Packet type code (AUTH, EXEC_COMMAND, etc.)
 * @param body - UTF-8 string payload
 * @returns Complete binary wire frame Buffer
 */
export function encodePacket(id: number, type: RconPacketType, body: string): Buffer {
  const bodyBuf = Buffer.from(body, 'utf-8');
  const length = bodyBuf.length + MIN_PACKET_LENGTH;
  const totalSize = 4 + length;

  const packet = Buffer.alloc(totalSize);
  packet.writeInt32LE(length, 0);
  packet.writeInt32LE(id, 4);
  packet.writeInt32LE(type, 8);
  bodyBuf.copy(packet, 12);
  packet.writeUInt8(0x00, 12 + bodyBuf.length);
  packet.writeUInt8(0x00, 13 + bodyBuf.length);

  return packet;
}

/**
 * Result of attempting to decode a single packet from a stream buffer.
 */
export interface DecodeResult {
  packet: RconPacket | null;
  bytesRead: number;
}

/**
 * Attempts to decode a single RCON packet from the beginning of a buffer.
 * If the buffer does not yet contain a complete packet, returns packet: null.
 *
 * @param buffer - Incoming binary buffer
 * @returns DecodeResult with decoded packet and total bytes consumed, or null packet if incomplete
 * @throws RconMalformedPacketError if packet length header is out of valid bounds
 */
export function tryDecodePacket(buffer: Buffer): DecodeResult {
  if (buffer.length < 4) {
    return { packet: null, bytesRead: 0 };
  }

  const length = buffer.readInt32LE(0);
  if (length < MIN_PACKET_LENGTH || length > MAX_PACKET_LENGTH) {
    throw new RconMalformedPacketError(
      `Invalid RCON packet length header: ${length} (allowed range: ${MIN_PACKET_LENGTH} - ${MAX_PACKET_LENGTH})`
    );
  }

  const totalFrameSize = 4 + length;
  if (buffer.length < totalFrameSize) {
    // Incomplete packet in stream buffer
    return { packet: null, bytesRead: 0 };
  }

  const id = buffer.readInt32LE(4);
  const type = buffer.readInt32LE(8) as RconPacketType;
  
  // Body payload starts at offset 12 and ends before the two 0x00 terminator bytes
  const bodyEnd = totalFrameSize - 2;
  const body = buffer.subarray(12, bodyEnd).toString('utf-8');

  return {
    packet: { length, id, type, body },
    bytesRead: totalFrameSize,
  };
}

/**
 * Decodes all complete packets currently available in the buffer,
 * returning the extracted packets and any trailing unparsed remainder bytes.
 */
export function decodePackets(buffer: Buffer): { packets: RconPacket[]; remainder: Buffer } {
  const packets: RconPacket[] = [];
  let current = buffer;

  while (current.length >= 4) {
    const result = tryDecodePacket(current);
    if (!result.packet || result.bytesRead === 0) {
      break;
    }
    packets.push(result.packet);
    current = current.subarray(result.bytesRead);
  }

  return { packets, remainder: current };
}

/**
 * Stream accumulator for incoming TCP chunks.
 * Handles fragmented chunks, merged frames, and boundary slicing.
 */
export class PacketAccumulator {
  private buffer: Buffer = Buffer.alloc(0);

  /**
   * Appends an incoming chunk from the TCP socket.
   */
  public append(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
  }

  /**
   * Extracts and returns all complete packets accumulated so far.
   * Malformed packets are silently discarded and the buffer is cleared to recover.
   */
  public extractPackets(): RconPacket[] {
    try {
      const { packets, remainder } = decodePackets(this.buffer);
      this.buffer = remainder;
      return packets;
    } catch (err) {
      // On malformed packet data, discard the corrupted buffer to recover
      this.buffer = Buffer.alloc(0);
      return [];
    }
  }

  /**
   * Clears any accumulated buffer data.
   */
  public clear(): void {
    this.buffer = Buffer.alloc(0);
  }

  /**
   * Gets current unconsumed buffer length.
   */
  public get length(): number {
    return this.buffer.length;
  }

  /**
   * Returns current buffer copy.
   */
  public getBuffer(): Buffer {
    return Buffer.from(this.buffer);
  }
}

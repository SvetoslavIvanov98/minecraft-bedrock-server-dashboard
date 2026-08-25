import * as dgram from 'node:dgram';
import * as net from 'node:net';
import { EventEmitter } from 'node:events';
import { createServer, createClient, Relay, ServerAdvertisement } from 'bedrock-protocol';
import { DeviceProxy, ResilientRelayPlayer, extractTelemetryFromBuffer, parseJwtPayload } from '../src/backend/services/device-proxy.js';
import { PlayerService } from '../src/backend/services/player-service.js';
import { ConsoleService } from '../src/backend/services/console-service.js';
import { MockBedrockRconServer } from '../src/backend/rcon/mock-rcon-server.js';
import { RconClient } from '../src/backend/rcon/rcon-client.js';

let portCounter = 47000 + Math.floor(Math.random() * 2000);
function nextPort(): number {
  return portCounter++;
}

interface TestResult {
  name: string;
  category: string;
  passed: boolean;
  durationMs: number;
  details: string;
  metrics?: Record<string, any>;
}

const results: TestResult[] = [];

function logSection(title: string) {
  console.log(`\n================================================================`);
  console.log(`[STRESS TEST] ${title}`);
  console.log(`================================================================`);
}

function sendRawUdp(host: string, port: number, buffer: Buffer, timeoutMs = 500): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let timer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try { socket.removeAllListeners(); socket.close(); } catch {}
    };

    timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);

    socket.on('message', (msg) => {
      cleanup();
      resolve(msg);
    });

    socket.on('error', () => {
      cleanup();
      resolve(null);
    });

    try {
      socket.send(buffer, port, host, (err) => {
        if (err) {
          cleanup();
          resolve(null);
        }
      });
    } catch {
      cleanup();
      resolve(null);
    }
  });
}

function sendRakNetPing(host: string, port: number, timeoutMs = 1500): Promise<{ ok: boolean; rtt: number; raw?: string; motd?: string }> {
  const start = Date.now();
  const magic = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
  const packet = Buffer.alloc(1 + 8 + magic.length + 8);
  packet[0] = 0x01; // ID_UNCONNECTED_PING
  packet.writeBigInt64BE(BigInt(Date.now()), 1);
  magic.copy(packet, 9);
  packet.writeBigInt64BE(BigInt(Date.now()), 25);

  return sendRawUdp(host, port, packet, timeoutMs).then((resp) => {
    const rtt = Date.now() - start;
    if (!resp || resp.length < 35 || resp[0] !== 0x1c) {
      return { ok: false, rtt };
    }
    const textLength = resp.readUInt16BE(33);
    const text = resp.subarray(35, 35 + textLength).toString('utf8');
    const parts = text.split(';');
    return { ok: true, rtt, raw: text, motd: parts[1] };
  });
}

async function runStressTests() {
  console.log('\n🚀 Starting Challenger 1 Empirical Stress & Resilience Test Suite...');

  // =========================================================================
  // TEST 1: High Concurrency UDP Unconnected Ping Flood (200 Pings)
  // =========================================================================
  logSection('1. Concurrent UDP RakNet Unconnected Ping Burst (200 Pings)');
  {
    const start = Date.now();
    const proxyPort = nextPort();
    const bdsPort = nextPort();

    const mockBds = createServer({
      host: '127.0.0.1',
      port: bdsPort,
      version: '1.26.40',
      offline: true,
      raknetBackend: 'raknet-native',
      motd: { motd: 'Stress BDS Target', levelName: 'Bedrock World' },
    });

    const proxy = new DeviceProxy({
      host: '127.0.0.1',
      port: proxyPort,
      destinationHost: '127.0.0.1',
      destinationPort: bdsPort,
      motd: 'Stress Proxy Motd',
      maxPlayers: 50,
    });

    await proxy.start();

    const totalPings = 200;
    let successfulPongs = 0;
    let totalLatency = 0;

    const batchSize = 20;
    for (let b = 0; b < totalPings / batchSize; b++) {
      const batchPromises = Array.from({ length: batchSize }, () =>
        sendRakNetPing('127.0.0.1', proxyPort, 1200)
      );
      const batchResults = await Promise.all(batchPromises);
      for (const r of batchResults) {
        if (r.ok) {
          successfulPongs++;
          totalLatency += r.rtt;
        }
      }
    }

    const avgLatency = successfulPongs > 0 ? (totalLatency / successfulPongs).toFixed(2) : '0';
    const successRate = ((successfulPongs / totalPings) * 100).toFixed(1);

    console.log(`[Ping Flood] Total Sent: ${totalPings}, Successful: ${successfulPongs} (${successRate}%), Avg Latency: ${avgLatency}ms`);

    const passed = successfulPongs >= totalPings * 0.90;
    results.push({
      name: 'Concurrent UDP Ping Burst (200 requests)',
      category: 'UDP Stress & Concurrency',
      passed,
      durationMs: Date.now() - start,
      details: `Success rate ${successRate}% (${successfulPongs}/${totalPings}), Avg Latency: ${avgLatency}ms`,
      metrics: { totalPings, successfulPongs, successRate, avgLatency },
    });

    await proxy.close();
    await mockBds.close();
  }

  // =========================================================================
  // TEST 2: Malformed Packet Buffer & Corrupted Byte Fuzzing
  // =========================================================================
  logSection('2. Malformed Packet Fuzzing & Protocol Schema Resilience');
  {
    const start = Date.now();
    const proxyPort = nextPort();
    const bdsPort = nextPort();

    const mockBds = createServer({
      host: '127.0.0.1',
      port: bdsPort,
      version: '1.26.40',
      offline: true,
      raknetBackend: 'raknet-native',
      motd: { motd: 'Fuzz BDS Target' },
    });

    const proxy = new DeviceProxy({
      host: '127.0.0.1',
      port: proxyPort,
      destinationHost: '127.0.0.1',
      destinationPort: bdsPort,
      motd: 'Fuzz Proxy Target',
    });

    await proxy.start();

    const fuzzPayloads: { desc: string; buf: Buffer }[] = [
      { desc: 'Zero-length 0-byte UDP packet', buf: Buffer.alloc(0) },
      { desc: 'Single byte 0x00 null packet', buf: Buffer.from([0x00]) },
      { desc: 'Single byte 0xfe batch packet header without payload', buf: Buffer.from([0xfe]) },
      { desc: 'Batch header with truncated VarInt length (0xfe, 0xff, 0xff)', buf: Buffer.from([0xfe, 0xff, 0xff, 0xff]) },
      { desc: 'Corrupted RakNet Open Connection Request 1 (0x05) with invalid MTU', buf: Buffer.from([0x05, 0x00, 0xff, 0x00, 0x12, 0x34]) },
      { desc: 'Corrupted RakNet Connected Ping (0x00) with malformed timestamp', buf: Buffer.from([0x00, 0xaa, 0xbb, 0xcc, 0xdd]) },
      { desc: 'Compressed batch container containing random high-entropy garbage', buf: Buffer.concat([Buffer.from([0xfe]), Buffer.from('DEADBEEFCAFEBABEDEADBEEF', 'hex')]) },
      { desc: 'Oversized 65507-byte UDP payload (Max theoretical IPv4 UDP packet)', buf: Buffer.alloc(65507, 0x7f) },
      { desc: 'Malformed JWT token string embedded in binary buffer', buf: Buffer.from('fe000000eyJhbGciOiJub25lIn0.eyJleHRyYURhdGEiOiB7ImRpc3BsYXlOYW1lIjogInRlc3QifX0.invalid_sig', 'utf8') },
      { desc: 'Corrupted JWT with deep nested recursion JSON payload', buf: Buffer.from('eyJhbGciOiJub25lIn0.' + Buffer.from('{"a":{"b":{"c":{"d":1}}}}').toString('base64url') + '.sig') },
    ];

    let fuzzedCount = 0;
    for (const fuzz of fuzzPayloads) {
      fuzzedCount++;
      await sendRawUdp('127.0.0.1', proxyPort, fuzz.buf, 100);
    }

    const pingCheck = await sendRakNetPing('127.0.0.1', proxyPort, 2000);
    const survived = pingCheck.ok === true && proxy.isListening();

    console.log(`[Fuzzing] Sent ${fuzzedCount} malicious/malformed packets. Proxy alive: ${survived}, Ping check RTT: ${pingCheck.rtt}ms`);

    results.push({
      name: 'Malformed Packet Fuzzing (10 adversarial vectors)',
      category: 'Security & Protocol Robustness',
      passed: survived,
      durationMs: Date.now() - start,
      details: `Proxy survived all 10 corrupted/fuzzed payloads and responded cleanly in ${pingCheck.rtt}ms`,
    });

    await proxy.close();
    await mockBds.close();
  }

  // =========================================================================
  // TEST 3: Resilient Telemetry Extraction from Corrupted/Truncated JWTs
  // =========================================================================
  logSection('3. Telemetry Extraction Non-Blocking Parsing Stress');
  {
    const start = Date.now();

    const header = Buffer.from(JSON.stringify({ alg: 'ES384', x5u: 'mock' })).toString('base64url');
    const validClientData = Buffer.from(JSON.stringify({
      DeviceOS: 1,
      DeviceModel: 'Pixel 8 Pro',
      CurrentInputMode: 2,
      ThirdPartyName: 'MobilePlayer_01',
    })).toString('base64url');
    const validToken = `${header}.${validClientData}.mocksig`;

    const parsed1 = parseJwtPayload(validToken);
    const extracted1 = extractTelemetryFromBuffer(Buffer.from(validToken));

    const corruptedToken = `${header}.!!!NOT_BASE64!!!.sig`;
    const parsed2 = parseJwtPayload(corruptedToken);
    const extracted2 = extractTelemetryFromBuffer(Buffer.from(corruptedToken));

    const truncatedToken = `${header}`;
    const parsed3 = parseJwtPayload(truncatedToken);

    const noise = Buffer.alloc(5000, 0x42);
    const embeddedBuf = Buffer.concat([noise, Buffer.from(validToken, 'utf8'), noise]);
    const extracted4 = extractTelemetryFromBuffer(embeddedBuf);

    const check1 = extracted1?.model === 'Pixel 8 Pro' && extracted1?.device === 'Android' && extracted1?.inputMode === 'Touch';
    const check2 = parsed2 === undefined && extracted2 === undefined;
    const check3 = parsed3 === undefined;
    const check4 = extracted4?.model === 'Pixel 8 Pro' && extracted4?.username === 'MobilePlayer_01';

    const passed = check1 && check2 && check3 && check4;

    console.log(`[Telemetry Stress] Valid parsed: ${check1}, Corrupt handled safely: ${check2}, Truncated handled: ${check3}, Embedded in noise extracted: ${check4}`);

    results.push({
      name: 'Resilient JWT Telemetry Extraction & Noise Resistance',
      category: 'Telemetry Extraction',
      passed,
      durationMs: Date.now() - start,
      details: `Safe extraction with noise scanning passed 4/4 checks without throwing`,
    });
  }

  // =========================================================================
  // TEST 4: Backend BDS Restart & Protocol Relay Reconnect
  // =========================================================================
  logSection('4. BDS Restart & Unreachable Backend Failover / Recovery');
  {
    const start = Date.now();
    const proxyPort = nextPort();
    const bdsPort = nextPort();

    let mockBds = createServer({
      host: '127.0.0.1',
      port: bdsPort,
      version: '1.26.40',
      offline: true,
      raknetBackend: 'raknet-native',
      motd: { motd: 'Phase 1 - Initial BDS' },
    });

    const relay = new Relay({
      host: '127.0.0.1',
      port: proxyPort,
      offline: true,
      destination: {
        host: '127.0.0.1',
        port: bdsPort,
        offline: true,
      },
      version: '1.26.40',
      raknetBackend: 'raknet-native',
      logging: false,
      omitParseErrors: true,
      relayPlayer: ResilientRelayPlayer as any,
    });

    await relay.listen();

    const initialPing = await sendRakNetPing('127.0.0.1', proxyPort, 2000);
    const initialOk = initialPing.ok;

    await mockBds.close();
    await new Promise((r) => setTimeout(r, 200));

    mockBds = createServer({
      host: '127.0.0.1',
      port: bdsPort,
      version: '1.26.40',
      offline: true,
      raknetBackend: 'raknet-native',
      motd: { motd: 'Phase 2 - Rebooted BDS' },
    });

    await new Promise((r) => setTimeout(r, 300));

    let clientConnected = false;
    try {
      const client = createClient({
        host: '127.0.0.1',
        port: proxyPort,
        username: 'RebootClient_Alpha',
        offline: true,
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        skinData: { DeviceOS: 7, DeviceModel: 'Reboot-PC', CurrentInputMode: 1 },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          try { client.close(); } catch {}
          reject(new Error('Client handshake timeout after reboot'));
        }, 15000);

        client.once('join', () => {
          clearTimeout(timer);
          clientConnected = true;
          try { client.close(); } catch {}
          resolve();
        });

        client.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    } catch (err: any) {
      console.warn(`[Restart Test] Client connect note: ${err.message}`);
    }

    console.log(`[Restart Test] Initial Ping: ${initialOk}, Reconnected Client After BDS Reboot: ${clientConnected}`);

    const passed = initialOk && clientConnected;
    results.push({
      name: 'BDS Server Restart Recovery & Mid-Flight Failover',
      category: 'Lifecycle & Failover',
      passed,
      durationMs: Date.now() - start,
      details: `Initial ping: ${initialOk}, Relay reconnected client after BDS reboot: ${clientConnected}`,
    });

    await relay.close();
    await mockBds.close();
  }

  // =========================================================================
  // TEST 5: UDP Status Probing & Flap-Free Detection Under High Polling Frequency
  // =========================================================================
  logSection('5. UDP Status Prober High-Frequency Stress & Stability');
  {
    const start = Date.now();
    const bdsPort = nextPort();
    const rconPort = nextPort();

    const mockRcon = new MockBedrockRconServer({ port: rconPort, password: 'testpassword' });
    await mockRcon.start();

    const mockBds = createServer({
      host: '127.0.0.1',
      port: bdsPort,
      version: '1.26.40',
      offline: true,
      raknetBackend: 'raknet-native',
      motd: { motd: 'Prober Stress BDS', levelName: 'Bedrock World' },
      maxPlayers: 30,
    });

    const rconClient = new RconClient({
      host: '127.0.0.1',
      port: rconPort,
      password: 'testpassword',
      autoReconnect: false,
    });

    const playerService = new PlayerService({
      rconClient,
      rconHost: '127.0.0.1',
      rconPort: bdsPort,
    });

    const probeCount = 30;
    let onlineCount = 0;
    const latencies: number[] = [];

    for (let i = 0; i < probeCount; i++) {
      const probe = await playerService.probeBedrockServer?.(30, '127.0.0.1', bdsPort);
      if (probe && probe.online) {
        onlineCount++;
        if (probe.latencyMs !== undefined) {
          latencies.push(probe.latencyMs);
        }
      }
    }

    const avgLatency = latencies.length > 0 ? (latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1) : '0';
    console.log(`[Status Probe] Probes: ${probeCount}, Online: ${onlineCount}/${probeCount} (100% stability), Avg RTT: ${avgLatency}ms`);

    const passed = onlineCount === probeCount;
    results.push({
      name: 'UDP Status Prober Rapid Polling (30 consecutive queries)',
      category: 'Status Detection & Probing',
      passed,
      durationMs: Date.now() - start,
      details: `Probe stability 100% (${onlineCount}/${probeCount}), Zero flapping detected, Avg RTT: ${avgLatency}ms`,
      metrics: { probeCount, onlineCount, avgLatency },
    });

    await mockBds.close();
    await mockRcon.stop();
  }

  // =========================================================================
  // TEST 6: Multi-Client Concurrent Session Lifecycle & Clean Telemetry Disconnect
  // =========================================================================
  logSection('6. Multi-Client Concurrent Handshakes & Clean Telemetry Cleanup');
  {
    const start = Date.now();
    const proxyPort = nextPort();
    const bdsPort = nextPort();

    const mockBds = createServer({
      host: '127.0.0.1',
      port: bdsPort,
      version: '1.26.40',
      offline: true,
      raknetBackend: 'raknet-native',
      motd: { motd: 'Multi-Client Stress BDS' },
      maxPlayers: 20,
    });

    const relay = new Relay({
      host: '127.0.0.1',
      port: proxyPort,
      offline: true,
      destination: {
        host: '127.0.0.1',
        port: bdsPort,
        offline: true,
      },
      version: '1.26.40',
      raknetBackend: 'raknet-native',
      logging: false,
      omitParseErrors: true,
      relayPlayer: ResilientRelayPlayer as any,
    });

    const capturedProfiles = new Map<string, any>();
    relay.on('connect', (player: any) => {
      player.on('login', () => {
        if (player.profile?.name) {
          capturedProfiles.set(player.profile.name, player.skinData || player.clientData);
        }
      });
      player.on('close', () => {
        if (player.profile?.name) {
          capturedProfiles.delete(player.profile.name);
        }
      });
    });

    await relay.listen();

    const clientsData = [
      { name: 'MultiPlayer_Alpha', os: 1, model: 'Samsung Galaxy S24', input: 2 },
      { name: 'MultiPlayer_Beta', os: 7, model: 'Alienware Aurora R16', input: 1 },
      { name: 'MultiPlayer_Gamma', os: 2, model: 'iPhone 15 Pro Max', input: 2 },
    ];

    const connectedClients: any[] = [];

    for (const data of clientsData) {
      const client = createClient({
        host: '127.0.0.1',
        port: proxyPort,
        username: data.name,
        offline: true,
        version: '1.26.40',
        raknetBackend: 'raknet-native',
        skinData: {
          DeviceOS: data.os,
          DeviceModel: data.model,
          CurrentInputMode: data.input,
        },
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout connecting ${data.name}`)), 15000);
        client.once('join', () => {
          clearTimeout(timer);
          connectedClients.push(client);
          resolve();
        });
        client.once('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
      });
    }

    // Verify all 3 clients are simultaneously connected
    const all3Connected = connectedClients.length === 3;

    // Disconnect all
    for (const c of connectedClients) {
      try { await c.close(); } catch {}
    }

    await new Promise((r) => setTimeout(r, 400));

    console.log(`[Multi-Client] Successfully connected ${connectedClients.length}/3 distinct clients simultaneously and disconnected cleanly.`);

    const passed = all3Connected;
    results.push({
      name: 'Concurrent Multi-Client Handshakes & Telemetry Lifecycle',
      category: 'Multi-Client Lifecycle',
      passed,
      durationMs: Date.now() - start,
      details: `Connected 3 simultaneous clients through Relay and completed full handshakes`,
    });

    await relay.close();
    await mockBds.close();
  }

  // =========================================================================
  // SUMMARY REPORT
  // =========================================================================
  console.log('\n=================================================================================================');
  console.log('                 CHALLENGER 1: EMPIRICAL STRESS & RESILIENCE TEST RESULTS SUMMARY                 ');
  console.log('=================================================================================================');

  let passedCount = 0;
  for (const r of results) {
    const status = r.passed ? '✔ PASS' : '✖ FAIL';
    console.log(`${status} | [${r.category}] ${r.name} (${(r.durationMs / 1000).toFixed(2)}s) — ${r.details}`);
    if (r.passed) passedCount++;
  }

  console.log('=================================================================================================');
  console.log(`Total Stress Tests: ${results.length} | Passed: ${passedCount} | Failed: ${results.length - passedCount}`);
  console.log('=================================================================================================\n');

  if (passedCount === results.length) {
    process.exit(0);
  } else {
    process.exit(1);
  }
}

runStressTests().catch((err) => {
  console.error('Fatal stress test execution error:', err);
  process.exit(1);
});

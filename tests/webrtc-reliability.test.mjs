import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { classifyMicError, buildAudioConstraints } from "../lib/media-errors.mjs";
import {
  extractPeerStats,
  buildSanitizedDiagnosticsSnapshot,
} from "../lib/webrtc-diagnostics.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

// ---------------------------------------------------------------------------
// RTC-02: Typed microphone error classification
// ---------------------------------------------------------------------------

test("webrtc-reliability: classifyMicError classifies all 8 categories accurately", () => {
  const permission = classifyMicError({ name: "NotAllowedError", message: "denied" });
  assert.equal(permission.type, "PermissionDenied");
  assert.equal(permission.retryable, true);
  assert.ok(permission.title.length > 0 && permission.description.length > 0);

  const notFound = classifyMicError({ name: "NotFoundError", message: "no mic" });
  assert.equal(notFound.type, "NotFound");
  assert.equal(notFound.retryable, true);

  const busy = classifyMicError({ name: "NotReadableError", message: "busy" });
  assert.equal(busy.type, "DeviceBusy");
  assert.equal(busy.retryable, true);

  const overconstrained = classifyMicError({
    name: "OverconstrainedError",
    message: "bad constraint",
  });
  assert.equal(overconstrained.type, "Overconstrained");
  assert.equal(overconstrained.retryable, true);

  const insecure = classifyMicError(new Error("http"), { isSecureContext: false });
  assert.equal(insecure.type, "InsecureContext");
  assert.equal(insecure.retryable, false);

  const unsupported = classifyMicError(new Error("no mediaDevices"), {
    isSecureContext: true,
    hasGetUserMedia: false,
  });
  assert.equal(unsupported.type, "Unsupported");
  assert.equal(unsupported.retryable, false);

  const unplugged = classifyMicError({ name: "DeviceUnplugged" });
  assert.equal(unplugged.type, "DeviceUnplugged");
  assert.equal(unplugged.retryable, true);

  const unknown = classifyMicError({ name: "WeirdBrowserError", message: "mystery" });
  assert.equal(unknown.type, "Unknown");
  assert.equal(unknown.retryable, true);
});

// ---------------------------------------------------------------------------
// RTC-02: Safe getUserMedia audio constraint builder
// ---------------------------------------------------------------------------

test("webrtc-reliability: buildAudioConstraints omits deviceId for empty/default and uses ideal unless exact=true", () => {
  for (const emptyId of ["", undefined, null, "default", "   "]) {
    const constraints = buildAudioConstraints(emptyId);
    assert.equal(constraints.echoCancellation, true);
    assert.equal(constraints.noiseSuppression, true);
    assert.equal(constraints.autoGainControl, true);
    assert.equal("deviceId" in constraints, false, `Must omit deviceId for ${String(emptyId)}`);
  }

  const defaultExact = buildAudioConstraints("default", { exact: true });
  assert.equal("deviceId" in defaultExact, false, "Must never emit { exact: 'default' }");

  const ideal = buildAudioConstraints("hw-mic-1");
  assert.deepEqual(ideal.deviceId, { ideal: "hw-mic-1" });

  const exact = buildAudioConstraints("hw-mic-1", { exact: true });
  assert.deepEqual(exact.deviceId, { exact: "hw-mic-1" });
});

// ---------------------------------------------------------------------------
// RTC-05: Secret-free diagnostics allowlist redaction
// ---------------------------------------------------------------------------

test("webrtc-reliability: buildSanitizedDiagnosticsSnapshot drops poisoned secrets and scrubs Bearer/JWT errors", () => {
  const secretJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
  const poisoned = {
    socketId: "sock-123",
    sessionGeneration: 2,
    joinEpoch: 4,
    iceMode: "turn",
    reconnectAttempts: 1,
    capturedAt: "2026-12-23T00:00:00.000Z",
    // Poisoned top-level fields
    Authorization: "Bearer super-secret-auth",
    token: "tok-secret-value",
    jwt: secretJwt,
    password: "pw-secret-value",
    credential: "turn-cred-secret",
    username: "turn-user-secret",
    TURN_SHARED_SECRET: "shared-secret-value",
    sdp: "v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\n",
    email: "user@example.com",
    cookie: "session=abc123secret",
    chatContent: "private chat message",
    content: "private content body",
    peers: [
      {
        peerId: "peer-1",
        remoteSocketId: "sock-456",
        signalingState: "stable",
        iceConnectionState: "connected",
        connectionState: "connected",
        candidatePairType: "relay",
        localTrackState: "live",
        remoteTrackState: "live",
        iceRestartAttempts: 1,
        lastError: `Auth failed Bearer my-bearer-token and ${secretJwt}`,
        // Poisoned peer-level fields
        Authorization: "Bearer peer-secret",
        credential: "peer-turn-cred",
        sdp: "m=audio 9 UDP/TLS/RTP/SAVPF 111",
        email: "peer@example.com",
        cookie: "peer=cookie",
        chatContent: "peer private msg",
        stats: {
          rttMs: 42.5,
          packetsSent: 120,
          packetsReceived: 118,
          packetsLost: 2,
          bytesSent: 12000,
          bytesReceived: 11800,
          ip: "203.0.113.10",
          port: 54321,
        },
      },
    ],
  };

  const snapshot = buildSanitizedDiagnosticsSnapshot(poisoned);
  const serialized = JSON.stringify(snapshot);

  const forbiddenValues = [
    "super-secret-auth",
    "tok-secret-value",
    secretJwt,
    "pw-secret-value",
    "turn-cred-secret",
    "turn-user-secret",
    "shared-secret-value",
    "v=0",
    "127.0.0.1",
    "user@example.com",
    "abc123secret",
    "private chat message",
    "private content body",
    "my-bearer-token",
    "peer-secret",
    "peer-turn-cred",
    "m=audio",
    "peer@example.com",
    "peer=cookie",
    "peer private msg",
    "203.0.113.10",
  ];

  for (const secret of forbiddenValues) {
    assert.equal(serialized.includes(secret), false, `Diagnostics leaked secret: ${secret}`);
  }

  const forbiddenKeys = [
    "Authorization",
    "token",
    "jwt",
    "password",
    "credential",
    "username",
    "TURN_SHARED_SECRET",
    "sdp",
    "email",
    "cookie",
    "chatContent",
    "content",
    "ip",
    "port",
  ];

  for (const key of forbiddenKeys) {
    assert.equal(key in snapshot, false, `Top-level diagnostics leaked key: ${key}`);
    assert.equal(key in snapshot.peers[0], false, `Peer diagnostics leaked key: ${key}`);
    assert.equal(key in snapshot.peers[0].stats, false, `Stats diagnostics leaked key: ${key}`);
  }

  assert.equal(snapshot.socketId, "sock-123");
  assert.equal(snapshot.iceMode, "turn");
  assert.equal(snapshot.peers[0].candidatePairType, "relay");
  assert.equal(snapshot.peers[0].stats.rttMs, 42.5);
  assert.equal(snapshot.peers[0].stats.packetsSent, 120);
  assert.equal(snapshot.peers[0].stats.packetsReceived, 118);
  assert.match(snapshot.peers[0].lastError, /Bearer \[redacted\]/);
  assert.match(snapshot.peers[0].lastError, /\[redacted-jwt\]/);
});

// ---------------------------------------------------------------------------
// RTC-05: extractPeerStats candidate pair & counter extraction
// ---------------------------------------------------------------------------

test("webrtc-reliability: extractPeerStats resolves relay, srflx, host, none and numeric audio counters", () => {
  const makeReport = (localType, remoteType, opts = {}) =>
    new Map([
      [
        "pair-1",
        {
          id: "pair-1",
          type: "candidate-pair",
          selected: true,
          state: "succeeded",
          localCandidateId: "loc-1",
          remoteCandidateId: "rem-1",
          currentRoundTripTime: opts.rttSeconds ?? 0.0364,
        },
      ],
      [
        "loc-1",
        {
          id: "loc-1",
          type: "local-candidate",
          candidateType: localType,
          ip: "198.51.100.5",
          port: 44444,
        },
      ],
      [
        "rem-1",
        {
          id: "rem-1",
          type: "remote-candidate",
          candidateType: remoteType,
          ip: "203.0.113.8",
          port: 3478,
        },
      ],
      [
        "out-audio",
        {
          id: "out-audio",
          type: "outbound-rtp",
          kind: "audio",
          packetsSent: 250,
          bytesSent: 24000,
        },
      ],
      [
        "out-video",
        {
          id: "out-video",
          type: "outbound-rtp",
          kind: "video",
          packetsSent: 9999,
          bytesSent: 999999,
        },
      ],
      [
        "in-audio",
        {
          id: "in-audio",
          type: "inbound-rtp",
          kind: "audio",
          packetsReceived: 245,
          packetsLost: 5,
          bytesReceived: 23500,
        },
      ],
    ]);

  const relayStats = extractPeerStats(makeReport("host", "relay"));
  assert.equal(relayStats.candidatePairType, "relay");
  assert.equal(relayStats.rttMs, 36.4);
  assert.equal(relayStats.packetsSent, 250);
  assert.equal(relayStats.packetsReceived, 245);
  assert.equal(relayStats.packetsLost, 5);
  assert.equal(relayStats.bytesSent, 24000);
  assert.equal(relayStats.bytesReceived, 23500);
  assert.equal("ip" in relayStats, false);
  assert.equal("port" in relayStats, false);

  const srflxStats = extractPeerStats(makeReport("srflx", "srflx"));
  assert.equal(srflxStats.candidatePairType, "srflx");

  const hostStats = extractPeerStats(makeReport("host", "host"));
  assert.equal(hostStats.candidatePairType, "host");

  const emptyStats = extractPeerStats(new Map());
  assert.equal(emptyStats.candidatePairType, "none");
  assert.equal(emptyStats.rttMs, null);
  assert.equal(emptyStats.packetsSent, 0);
  assert.equal(emptyStats.packetsReceived, 0);
  assert.equal(emptyStats.packetsLost, 0);
  assert.equal(emptyStats.bytesSent, 0);
  assert.equal(emptyStats.bytesReceived, 0);
});

// ---------------------------------------------------------------------------
// Static & source invariants (RTC-01, RTC-02, RTC-03, RTC-04, RTC-05)
// ---------------------------------------------------------------------------

test("webrtc-reliability: useDeviceStore has no fake hardware devices and starts with prompt permission", () => {
  const src = readRel("stores/useDeviceStore.ts");
  for (const fakeId of ["airpods-mic", "built-in-mic", "airpods-out", "built-in-spk"]) {
    assert.equal(src.includes(fakeId), false, `Found fake device ID in useDeviceStore.ts: ${fakeId}`);
  }
  assert.match(src, /permissionStatus:\s*"prompt"/);
});

test("webrtc-reliability: AudioCalibrationModal never passes { exact: audioInputId }", () => {
  const src = readRel("components/AudioCalibrationModal.tsx");
  assert.doesNotMatch(src, /\{\s*exact:\s*audioInputId\s*\}/);
});

test("webrtc-reliability: lib/webrtc.ts enforces single-initiator offers, joinEpoch, ICE cap, and shared AudioContext", () => {
  const src = readRel("lib/webrtc.ts");
  assert.match(src, /MAX_ICE_RESTART_ATTEMPTS\s*=\s*3/);
  assert.match(src, /\bjoinEpoch\b/);
  assert.match(src, /\bgetSharedAudioContext\b/);

  // Ensure room.snapshot listener does not call createOfferToPeer
  const snapshotMarker = src.indexOf('socketService.onEvent("room.snapshot"');
  assert.notEqual(snapshotMarker, -1, 'Expected room.snapshot listener in lib/webrtc.ts');
  const memberJoinedMarker = src.indexOf('"room.member_joined"', snapshotMarker);
  const snapshotBody = src.slice(
    snapshotMarker,
    memberJoinedMarker === -1 ? snapshotMarker + 1200 : memberJoinedMarker
  );
  assert.doesNotMatch(
    snapshotBody,
    /createOfferToPeer\s*\(/,
    "room.snapshot handler must not call createOfferToPeer (single-initiator invariant)"
  );

  // Ensure destroy() does not stop remote peerStreams tracks
  const destroyMarker = src.indexOf("public destroy(");
  assert.notEqual(destroyMarker, -1, "Expected destroy() method in lib/webrtc.ts");
  const destroyBody = src.slice(destroyMarker);
  assert.doesNotMatch(
    destroyBody,
    /peerStreams\.forEach[\s\S]{0,200}track\.stop\(\)/,
    "destroy() must not call track.stop() on remote peerStreams"
  );
});

test("webrtc-reliability: env.ts and room.schema.ts reference ROOM_DEFAULT_MAX_PARTICIPANTS defaulting to 6", () => {
  const envSrc = readRel("constants/env.ts");
  assert.match(envSrc, /ROOM_DEFAULT_MAX_PARTICIPANTS/);
  assert.match(envSrc, /:\s*6\b/);

  const schemaSrc = readRel("schemas/room.schema.ts");
  assert.match(schemaSrc, /ROOM_DEFAULT_MAX_PARTICIPANTS/);
});

test("webrtc-reliability: LiveVoiceRoom gates diagnostics to development and renders required recovery copy", () => {
  const src = readRel("components/LiveVoiceRoom.tsx");
  assert.match(src, /process\.env\.NODE_ENV\s*===\s*"development"/);
  assert.match(src, /Click to enable audio/);
  assert.match(src, /Retry Microphone/);
});

test("webrtc-reliability: useVoiceRoom forwards isRetryingMic, retryMicrophone, and getDiagnosticsSnapshot", () => {
  const src = readRel("hooks/useVoiceRoom.ts");
  assert.match(src, /\bisRetryingMic\b/);
  assert.match(src, /\bretryMicrophone\b/);
  assert.match(src, /\bgetDiagnosticsSnapshot\b/);
});

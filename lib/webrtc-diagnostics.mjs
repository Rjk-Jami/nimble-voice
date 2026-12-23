/**
 * Secret-free allowlist WebRTC diagnostics sanitizer and getStats() extractor.
 *
 * Security invariant:
 * Never spreads raw input objects and never reads or emits Authorization headers,
 * JWTs, tokens, TURN_SHARED_SECRET, TURN username/credential, passwords, cookies,
 * emails, raw SDP payloads, candidate IP addresses, or chat message contents.
 */

const ALLOWED_ICE_MODES = new Set(["turn", "stun-only", "unavailable"]);
const ALLOWED_CANDIDATE_TYPES = new Set(["host", "srflx", "prflx", "relay", "none"]);

const MAX_ERROR_LENGTH = 160;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g;

function toFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toSafeInt(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : fallback;
}

function toSafeString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function sanitizeIceMode(value) {
  return typeof value === "string" && ALLOWED_ICE_MODES.has(value)
    ? value
    : "unavailable";
}

function sanitizeCandidatePairType(value) {
  return typeof value === "string" && ALLOWED_CANDIDATE_TYPES.has(value)
    ? value
    : "none";
}

function sanitizeErrorMessage(value) {
  if (typeof value !== "string") {
    return null;
  }
  const scrubbed = value
    .replace(BEARER_PATTERN, "Bearer [redacted]")
    .replace(JWT_PATTERN, "[redacted-jwt]")
    .trim();
  if (!scrubbed) {
    return null;
  }
  return scrubbed.length > MAX_ERROR_LENGTH
    ? scrubbed.slice(0, MAX_ERROR_LENGTH)
    : scrubbed;
}

function emptyPeerStats() {
  return {
    candidatePairType: "none",
    rttMs: null,
    packetsSent: 0,
    packetsReceived: 0,
    packetsLost: 0,
    bytesSent: 0,
    bytesReceived: 0,
  };
}

function resolveCandidateType(localCandidate, remoteCandidate) {
  const localType =
    localCandidate && typeof localCandidate.candidateType === "string"
      ? localCandidate.candidateType
      : null;
  const remoteType =
    remoteCandidate && typeof remoteCandidate.candidateType === "string"
      ? remoteCandidate.candidateType
      : null;

  if (localType === "relay" || remoteType === "relay") {
    return "relay";
  }
  if (localType && ALLOWED_CANDIDATE_TYPES.has(localType)) {
    return localType;
  }
  if (remoteType && ALLOWED_CANDIDATE_TYPES.has(remoteType)) {
    return remoteType;
  }
  return "none";
}

function isAudioRtpStat(stat) {
  if (!stat || typeof stat !== "object") {
    return false;
  }
  return stat.kind === "audio" || stat.mediaType === "audio";
}

/**
 * Extracts numeric counters and candidate-pair type from an RTCStatsReport
 * (or any iterable/Map-like collection of stats entries).
 * Never copies candidate IPs, ports, credentials, or SDP strings.
 *
 * @param {Iterable<[string, any]> | { forEach?: Function; values?: Function } | null | undefined} statsReport
 */
export function extractPeerStats(statsReport) {
  if (!statsReport) {
    return emptyPeerStats();
  }

  const byId = new Map();
  const entries = [];

  if (typeof statsReport.forEach === "function") {
    statsReport.forEach((stat, key) => {
      if (!stat || typeof stat !== "object") return;
      const id = typeof stat.id === "string" ? stat.id : typeof key === "string" ? key : null;
      if (id) byId.set(id, stat);
      entries.push(stat);
    });
  } else if (typeof statsReport[Symbol.iterator] === "function") {
    for (const item of statsReport) {
      const stat = Array.isArray(item) && item.length >= 2 ? item[1] : item;
      if (!stat || typeof stat !== "object") continue;
      if (typeof stat.id === "string") byId.set(stat.id, stat);
      entries.push(stat);
    }
  } else {
    return emptyPeerStats();
  }

  const candidatePairs = entries.filter((s) => s.type === "candidate-pair");
  const selectedPair =
    candidatePairs.find((p) => p.selected === true && p.state === "succeeded") ||
    candidatePairs.find((p) => p.nominated === true && p.state === "succeeded") ||
    candidatePairs.find((p) => p.state === "succeeded") ||
    candidatePairs.find((p) => p.nominated === true) ||
    null;

  let candidatePairType = "none";
  let rttMs = null;

  if (selectedPair) {
    const localCandidate =
      typeof selectedPair.localCandidateId === "string"
        ? byId.get(selectedPair.localCandidateId)
        : null;
    const remoteCandidate =
      typeof selectedPair.remoteCandidateId === "string"
        ? byId.get(selectedPair.remoteCandidateId)
        : null;

    candidatePairType = resolveCandidateType(localCandidate, remoteCandidate);

    const rttSeconds = toFiniteNumber(selectedPair.currentRoundTripTime);
    if (rttSeconds !== null && rttSeconds >= 0) {
      rttMs = Math.round(rttSeconds * 1000 * 10) / 10;
    }
  }

  const inboundAll = entries.filter((s) => s.type === "inbound-rtp");
  const outboundAll = entries.filter((s) => s.type === "outbound-rtp");

  const inboundAudio = inboundAll.filter(isAudioRtpStat);
  const outboundAudio = outboundAll.filter(isAudioRtpStat);

  const inboundStats = inboundAudio.length > 0 ? inboundAudio : inboundAll;
  const outboundStats = outboundAudio.length > 0 ? outboundAudio : outboundAll;

  let packetsReceived = 0;
  let packetsLost = 0;
  let bytesReceived = 0;
  for (const stat of inboundStats) {
    packetsReceived += toSafeInt(stat.packetsReceived, 0);
    packetsLost += toSafeInt(stat.packetsLost, 0);
    bytesReceived += toSafeInt(stat.bytesReceived, 0);
  }

  let packetsSent = 0;
  let bytesSent = 0;
  for (const stat of outboundStats) {
    packetsSent += toSafeInt(stat.packetsSent, 0);
    bytesSent += toSafeInt(stat.bytesSent, 0);
  }

  return {
    candidatePairType,
    rttMs,
    packetsSent,
    packetsReceived,
    packetsLost,
    bytesSent,
    bytesReceived,
  };
}

function sanitizePeerSnapshot(rawPeer) {
  const peer = rawPeer && typeof rawPeer === "object" ? rawPeer : {};
  const rawStats = peer.stats && typeof peer.stats === "object" ? peer.stats : {};

  return {
    peerId: toSafeString(peer.peerId),
    remoteSocketId: toSafeString(peer.remoteSocketId),
    signalingState: toSafeString(peer.signalingState, "closed"),
    iceConnectionState: toSafeString(peer.iceConnectionState, "new"),
    connectionState: toSafeString(peer.connectionState, "new"),
    candidatePairType: sanitizeCandidatePairType(
      peer.candidatePairType ?? rawStats.candidatePairType
    ),
    localTrackState: toSafeString(peer.localTrackState, "none"),
    remoteTrackState: toSafeString(peer.remoteTrackState, "none"),
    iceRestartAttempts: toSafeInt(peer.iceRestartAttempts, 0),
    lastError: sanitizeErrorMessage(peer.lastError),
    stats: {
      rttMs: toFiniteNumber(rawStats.rttMs),
      packetsSent: toSafeInt(rawStats.packetsSent, 0),
      packetsReceived: toSafeInt(rawStats.packetsReceived, 0),
      packetsLost: toSafeInt(rawStats.packetsLost, 0),
      bytesSent: toSafeInt(rawStats.bytesSent, 0),
      bytesReceived: toSafeInt(rawStats.bytesReceived, 0),
    },
  };
}

/**
 * Builds a strictly allowlisted, secret-free diagnostic snapshot.
 * Never spreads raw input objects.
 *
 * @param {Record<string, any> | null | undefined} input
 */
export function buildSanitizedDiagnosticsSnapshot(input) {
  const src = input && typeof input === "object" ? input : {};
  const rawPeers = Array.isArray(src.peers) ? src.peers : [];

  return {
    socketId: toSafeString(src.socketId, ""),
    sessionGeneration: toSafeInt(src.sessionGeneration, 0),
    joinEpoch: toSafeInt(src.joinEpoch, 0),
    iceMode: sanitizeIceMode(src.iceMode),
    reconnectAttempts: toSafeInt(src.reconnectAttempts, 0),
    capturedAt: toSafeString(src.capturedAt) || new Date().toISOString(),
    peers: rawPeers.map(sanitizePeerSnapshot),
  };
}

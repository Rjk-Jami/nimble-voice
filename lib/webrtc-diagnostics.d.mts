export type DiagnosticsIceMode = "turn" | "stun-only" | "unavailable";

export type CandidatePairType = "host" | "srflx" | "prflx" | "relay" | "none";

export interface PeerNumericStats {
  rttMs: number | null;
  packetsSent: number;
  packetsReceived: number;
  packetsLost: number;
  bytesSent: number;
  bytesReceived: number;
}

export interface ExtractedPeerStats extends PeerNumericStats {
  candidatePairType: CandidatePairType;
}

export interface PeerDiagnosticsSnapshot {
  peerId: string;
  remoteSocketId: string;
  signalingState: string;
  iceConnectionState: string;
  connectionState: string;
  candidatePairType: CandidatePairType;
  localTrackState: string;
  remoteTrackState: string;
  iceRestartAttempts: number;
  lastError: string | null;
  stats: PeerNumericStats;
}

export interface WebRTCDiagnosticsSnapshot {
  socketId: string;
  sessionGeneration: number;
  joinEpoch: number;
  iceMode: DiagnosticsIceMode;
  reconnectAttempts: number;
  capturedAt: string;
  peers: PeerDiagnosticsSnapshot[];
}

export declare function extractPeerStats(
  statsReport:
    | RTCStatsReport
    | Iterable<[string, Record<string, unknown>]>
    | null
    | undefined
): ExtractedPeerStats;

export declare function buildSanitizedDiagnosticsSnapshot(
  input: Record<string, unknown> | null | undefined
): WebRTCDiagnosticsSnapshot;

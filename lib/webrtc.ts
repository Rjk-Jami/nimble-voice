"use client";

import { socketService } from "./socket";
import {
  getIceConfiguration,
  STUN_ONLY_ICE_SERVERS,
  type IceDiagnosticState,
} from "./ice";
import {
  buildAudioConstraints,
  classifyMicError,
  type MicError,
} from "./media-errors.mjs";
import {
  getSharedAudioContext,
  resumeSharedAudioContext,
} from "./audio-context";
import {
  buildSanitizedDiagnosticsSnapshot,
  extractPeerStats,
  type DiagnosticsIceMode,
  type WebRTCDiagnosticsSnapshot,
} from "./webrtc-diagnostics.mjs";
import { User } from "@/types";
import type {
  RoomMemberJoinedDTO,
  RoomMemberLeftDTO,
  RoomSnapshotDTO,
  WebRTCAnswerDTO,
  WebRTCIceCandidateDTO,
  WebRTCOfferDTO,
} from "@/types/socket";

export interface RemotePeerMedia {
  socketId: string;
  userId: string;
  stream: MediaStream;
  connectionState: RTCPeerConnectionState;
}

export class WebRTCMeshManager {
  private static readonly MAX_ICE_RESTART_ATTEMPTS = 3;
  private static readonly MAX_QUEUED_ICE_CANDIDATES = 100;
  private static readonly ICE_RESTART_COOLDOWN_MS = 6000;

  private localStream: MediaStream | null = null;
  private peers: Map<string, RTCPeerConnection> = new Map();
  private peerStreams: Map<string, MediaStream> = new Map();
  private remoteVideoStreams: Map<string, MediaStream> = new Map();
  private audioElements: Map<string, HTMLAudioElement> = new Map();
  private queuedCandidates: Map<string, RTCIceCandidateInit[]> = new Map();
  private socketUserMap: Map<string, string> = new Map();
  private isMuted: boolean = false;
  private isDeafened: boolean = false;
  private roomId: string | null = null;
  private currentUser: Partial<User> | null = null;
  private currentIceConfig: RTCConfiguration = STUN_ONLY_ICE_SERVERS;
  private currentIceMode: DiagnosticsIceMode = "stun-only";
  private iceGeneration: number = 0;
  private joinEpoch: number = 0;

  private screenStream: MediaStream | null = null;

  // Perfect Negotiation State Tracking
  private makingOffer: Map<string, boolean> = new Map();
  private pendingRenegotiation: Map<string, boolean> = new Map();
  private lastIceRestartTime: Map<string, number> = new Map();
  private iceRestartAttempts: Map<string, number> = new Map();
  private lastPeerErrors: Map<string, string> = new Map();

  // Callbacks
  public onRemoteStream?: (peer: RemotePeerMedia) => void;
  public onRemoteScreenStream?: (data: { socketId: string; userId: string; stream: MediaStream | null }) => void;
  public onPeerDisconnected?: (socketId: string, userId: string) => void;
  public onConnectionStateChange?: (socketId: string, state: RTCPeerConnectionState) => void;
  public onPeerSpeaking?: (socketId: string, userId: string, isSpeaking: boolean, level: number) => void;
  public onAudioPlaybackBlocked?: (blocked: boolean) => void;
  public onIceDiagnostic?: (diagnostic: IceDiagnosticState | null) => void;
  public onLocalTrackEnded?: (error: MicError) => void;
  private signalingUnsubs: Array<() => void> = [];

  // Real-time remote peer voice recognition analysers (shared AudioContext)
  private peerAnalysers: Map<
    string,
    { analyser: AnalyserNode; source: MediaStreamAudioSourceNode; timer: ReturnType<typeof setInterval> }
  > = new Map();

  constructor() { }

  /**
   * Determine W3C Perfect Negotiation politeness deterministically
   */
  private isPolite(peerUserId: string, peerSocketId: string): boolean {
    const myId = this.currentUser?.id || "";
    if (myId && peerUserId && myId !== peerUserId) {
      return myId.localeCompare(peerUserId) > 0;
    }
    const mySocketId = socketService.getSocketId() || "";
    return mySocketId.localeCompare(peerSocketId) > 0;
  }

  private getMediaEnvironment() {
    const isBrowser = typeof window !== "undefined";
    return {
      isSecureContext: isBrowser ? Boolean(window.isSecureContext) : true,
      hasGetUserMedia: Boolean(
        typeof navigator !== "undefined" &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === "function"
      ),
    };
  }

  private attachLocalTrackEndedHandler(track: MediaStreamTrack): void {
    track.onended = () => {
      const err = classifyMicError({
        name: "DeviceUnplugged",
        message: "Microphone disconnected during the call.",
      });
      this.onLocalTrackEnded?.(err);
    };
  }

  private async acquireLocalAudioStream(
    deviceId?: string,
    exact = false
  ): Promise<MediaStream> {
    const env = this.getMediaEnvironment();
    if (!env.isSecureContext || !env.hasGetUserMedia) {
      throw classifyMicError(null, env);
    }

    const constraints: MediaStreamConstraints = {
      audio: buildAudioConstraints(deviceId, {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        exact,
      }),
      video: false,
    };

    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const audioTrack = stream.getAudioTracks()[0];
      if (!audioTrack) {
        stream.getTracks().forEach((track) => track.stop());
        throw classifyMicError({
          name: "NotFoundError",
          message: "The selected input device did not provide an audio track.",
        });
      }
      return stream;
    } catch (err) {
      const classified = classifyMicError(err, env);
      if (exact && deviceId && classified.type === "Overconstrained") {
        const fallbackStream = await navigator.mediaDevices.getUserMedia({
          audio: buildAudioConstraints(undefined, {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          }),
          video: false,
        });
        const fallbackTrack = fallbackStream.getAudioTracks()[0];
        if (!fallbackTrack) {
          fallbackStream.getTracks().forEach((track) => track.stop());
          throw classifyMicError({
            name: "NotFoundError",
            message: "No audio track was provided by the default microphone.",
          });
        }
        return fallbackStream;
      }
      throw classified;
    }
  }

  /**
   * Initialize local audio media stream from microphone
   */
  public async initLocalMedia(deviceId?: string): Promise<MediaStream> {
    if (this.localStream?.getAudioTracks().some((t) => t.readyState === "live")) {
      return this.localStream;
    }

    // Do not create a silent "successful" call when microphone access fails.
    // Let the UI show the real typed permission/device error and allow the user to retry.
    const expectedEpoch = this.joinEpoch;
    const stream = await this.acquireLocalAudioStream(deviceId, false);
    if (this.joinEpoch !== expectedEpoch) {
      stream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      throw new DOMException("Media initialization aborted", "AbortError");
    }
    this.localStream = stream;
    stream.getAudioTracks().forEach((track) => this.attachLocalTrackEndedHandler(track));

    // Apply initial mute state
    this.setMuted(this.isMuted);

    return stream;
  }

  /**
   * Re-acquire local microphone audio and replace active sender tracks while preserving mute state.
   */
  public async retryLocalMedia(deviceId?: string): Promise<MediaStream> {
    const newStream = await this.acquireLocalAudioStream(deviceId, false);
    const newAudioTrack = newStream.getAudioTracks()[0];
    this.attachLocalTrackEndedHandler(newAudioTrack);
    newAudioTrack.enabled = !this.isMuted;

    const oldTracks = this.localStream?.getAudioTracks() ?? [];

    try {
      await Promise.all(
        Array.from(this.peers.values()).map(async (pc) => {
          if (pc.signalingState === "closed") return;
          const sender =
            pc.getSenders().find((item) => item.track?.kind === "audio") ||
            pc.getTransceivers().find((t) => t.receiver.track?.kind === "audio")?.sender;
          if (sender) {
            await sender.replaceTrack(newAudioTrack);
          }
        })
      );
    } catch (error) {
      newStream.getTracks().forEach((track) => track.stop());
      throw classifyMicError(error, this.getMediaEnvironment());
    }

    if (this.localStream) {
      oldTracks.forEach((track) => {
        track.onended = null;
        this.localStream!.removeTrack(track);
      });
      this.localStream.addTrack(newAudioTrack);
    } else {
      this.localStream = newStream;
    }
    oldTracks.forEach((track) => track.stop());

    return this.localStream;
  }

  public getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  /**
   * Switch audio input device dynamically in real-time
   */
  public async switchAudioInput(deviceId: string): Promise<void> {
    try {
      const useExact = Boolean(deviceId && deviceId !== "default");
      const newStream = await this.acquireLocalAudioStream(deviceId, useExact);
      const newAudioTrack = newStream.getAudioTracks()[0];
      this.attachLocalTrackEndedHandler(newAudioTrack);

      const oldTracks = this.localStream?.getAudioTracks() ?? [];
      newAudioTrack.enabled = !this.isMuted;

      try {
        await Promise.all(
          Array.from(this.peers.values()).map(async (pc) => {
            if (pc.signalingState === "closed") return;
            const sender =
              pc.getSenders().find((item) => item.track?.kind === "audio") ||
              pc.getTransceivers().find((t) => t.receiver.track?.kind === "audio")?.sender;
            if (sender) await sender.replaceTrack(newAudioTrack);
          })
        );
      } catch (error) {
        newStream.getTracks().forEach((track) => track.stop());
        throw error;
      }

      if (this.localStream) {
        oldTracks.forEach((track) => {
          track.onended = null;
          this.localStream!.removeTrack(track);
        });
        this.localStream.addTrack(newAudioTrack);
      } else {
        this.localStream = newStream;
      }
      oldTracks.forEach((track) => track.stop());
    } catch (err) {
      console.error("[WebRTC] Could not switch audio input device:", err);
      throw err;
    }
  }

  public getRemoteScreenStream(userId: string): MediaStream | null {
    if (!userId) return null;
    const cached = this.remoteVideoStreams.get(userId);
    if (cached && cached.getVideoTracks().some((t) => t.readyState === "live")) {
      return cached;
    }
    for (const [socketId, uid] of this.socketUserMap.entries()) {
      if (uid !== userId) continue;
      const pc = this.peers.get(socketId);
      if (!pc) continue;
      const videoReceiver = pc
        .getReceivers()
        .find((r) => r.track && r.track.kind === "video" && r.track.readyState === "live");
      if (videoReceiver?.track) {
        const stream = new MediaStream([videoReceiver.track]);
        this.remoteVideoStreams.set(userId, stream);
        return stream;
      }
    }
    return null;
  }

  /**
   * Add or remove screen sharing video track across all peer connections
   */
  public async shareScreen(stream: MediaStream | null): Promise<void> {
    this.screenStream = stream;
    const videoTrack = stream ? stream.getVideoTracks()[0] : null;

    for (const [socketId, pc] of this.peers.entries()) {
      try {
        const transceivers = pc.getTransceivers();
        const videoTransceiver = transceivers.find(
          (t) => t.receiver.track.kind === "video" || t.sender.track?.kind === "video"
        );

        if (videoTransceiver) {
          if (videoTrack && stream) {
            await videoTransceiver.sender.replaceTrack(videoTrack);
            videoTransceiver.direction = "sendrecv";
            await this.createOfferToPeer(socketId, "");
          } else {
            await videoTransceiver.sender.replaceTrack(null);
            videoTransceiver.direction = "recvonly";
            await this.createOfferToPeer(socketId, "");
          }
        } else if (videoTrack && stream) {
          pc.addTrack(videoTrack, stream);
          await this.createOfferToPeer(socketId, "");
        }
      } catch (err) {
        console.warn(`[WebRTC] Failed to update screen share track for peer ${socketId}:`, err);
      }
    }

    if (this.roomId) {
      socketService.setScreenShare(this.roomId, !!stream).catch((err) => {
        console.warn("[WebRTC] Screen share ack warning:", err);
      });
    }
  }

  /**
   * Toggle or set mute state for microphone track
   */
  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
    }
  }

  /**
   * Toggle or set deafen state (muting all incoming remote peer audio)
   */
  public setDeafened(deafened: boolean): void {
    this.isDeafened = deafened;
    this.audioElements.forEach((audio) => {
      audio.muted = deafened;
    });
  }

  /** Retry remote audio playback after an explicit user gesture. */
  public async resumeRemoteAudio(): Promise<void> {
    await resumeSharedAudioContext().catch(() => { });
    const results = await Promise.allSettled(
      Array.from(this.audioElements.values()).map(async (audio) => {
        audio.muted = this.isDeafened;
        await audio.play();
      })
    );
    const blocked = results.some((result) => result.status === "rejected");
    this.onAudioPlaybackBlocked?.(blocked);
  }

  /**
   * Resolve dynamic ICE configuration from backend without throwing or interrupting active calls
   */
  public async refreshIceConfiguration(forceRefresh: boolean = false): Promise<IceDiagnosticState | null> {
    const generation = this.iceGeneration;
    const result = await getIceConfiguration({ forceRefresh });
    if (generation !== this.iceGeneration) {
      return null;
    }
    this.currentIceConfig = result.config;
    this.currentIceMode = result.turnEnabled
      ? "turn"
      : result.diagnostic?.mode === "endpoint-unavailable"
        ? "unavailable"
        : "stun-only";
    this.onIceDiagnostic?.(result.diagnostic);
    return result.diagnostic;
  }

  /**
   * Join a room and initialize WebRTC mesh
   */
  public async joinRoom(roomId: string, user?: Partial<User>): Promise<void> {
    this.roomId = roomId;
    this.currentUser = user || null;
    const joinGeneration = ++this.iceGeneration;
    const epoch = ++this.joinEpoch;

    // Resolve dynamic ICE configuration and acquire mic stream
    await Promise.all([
      this.refreshIceConfiguration(false),
      this.initLocalMedia(),
    ]);

    if (
      this.roomId !== roomId ||
      this.iceGeneration !== joinGeneration ||
      this.joinEpoch !== epoch
    ) {
      return;
    }

    // Register socket listeners BEFORE emitting room.join so room.snapshot is never missed
    socketService.connect();
    this.setupSocketSignaling(epoch);

    try {
      await socketService.joinRoom(roomId);
      if (
        this.roomId !== roomId ||
        this.iceGeneration !== joinGeneration ||
        this.joinEpoch !== epoch
      ) {
        this.clearSignalingListeners();
        socketService.leaveRoom(roomId).catch(() => { });
      }
    } catch (err) {
      this.clearSignalingListeners();
      if (this.roomId === roomId) {
        this.roomId = null;
      }
      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
        this.localStream = null;
      }
      throw err;
    }
  }

  private clearSignalingListeners(): void {
    this.signalingUnsubs.forEach((unsub) => {
      try {
        unsub();
      } catch { }
    });
    this.signalingUnsubs = [];
  }

  private setupSocketSignaling(epoch: number = this.joinEpoch): void {
    this.clearSignalingListeners();

    // 1. Existing peers in room (newcomer): register & prepare peer connections only.
    // Existing peers initiate the single offer on room.member_joined to avoid dual-offer glare.
    this.signalingUnsubs.push(
      socketService.onEvent("room.snapshot", (data: RoomSnapshotDTO) => {
        if (epoch !== this.joinEpoch) return;
        if (this.roomId && data.roomId !== this.roomId) return;
        const mySocketId = socketService.getSocketId();
        const peers = Array.isArray(data.peers) ? data.peers : [];
        console.log(`[WebRTC] Received ${peers.length} existing peers:`, peers);
        for (const peer of peers) {
          if (epoch !== this.joinEpoch) return;
          if (!peer?.socketId || peer.socketId === mySocketId) continue;
          if (peer.userId) {
            this.socketUserMap.set(peer.socketId, peer.userId);
          }
          this.getOrCreatePeerConnection(peer.socketId, peer.userId);
        }
      })
    );

    // 1b. New peer arrived in room: existing peer initiates the single offer to the newcomer
    this.signalingUnsubs.push(
      socketService.onEvent(
        "room.member_joined",
        async (data: RoomMemberJoinedDTO) => {
          if (epoch !== this.joinEpoch) return;
          if (this.roomId && data.roomId !== this.roomId) return;
          if (data.socketId === socketService.getSocketId()) return;
          const existing = this.peers.get(data.socketId);
          if (existing && existing.signalingState !== "closed") {
            if (data.userId) {
              this.socketUserMap.set(data.socketId, data.userId);
            }
            return;
          }
          console.log(
            `[WebRTC] New peer joined room (${data.socketId}, ${data.userId}), initiating offer...`
          );
          await this.createOfferToPeer(data.socketId, data.userId, false, epoch);
        }
      )
    );

    // 2. Incoming SDP Offer
    this.signalingUnsubs.push(
      socketService.onEvent("webrtc.offer", async (data: WebRTCOfferDTO) => {
        if (epoch !== this.joinEpoch) return;
        if (this.roomId && data.roomId !== this.roomId) return;
        console.log(
          `[WebRTC] Received offer from ${data.senderSocketId} (${data.senderUserId})`
        );
        await this.handleOffer(data.senderSocketId, data.senderUserId, data.sdp, epoch);
      })
    );

    // 3. Incoming SDP Answer
    this.signalingUnsubs.push(
      socketService.onEvent("webrtc.answer", async (data: WebRTCAnswerDTO) => {
        if (epoch !== this.joinEpoch) return;
        if (this.roomId && data.roomId !== this.roomId) return;
        console.log(`[WebRTC] Received answer from ${data.senderSocketId}`);
        await this.handleAnswer(data.senderSocketId, data.sdp, epoch);
      })
    );

    // 4. Incoming ICE Candidate
    this.signalingUnsubs.push(
      socketService.onEvent(
        "webrtc.ice_candidate",
        async (data: WebRTCIceCandidateDTO) => {
          if (epoch !== this.joinEpoch) return;
          if (this.roomId && data.roomId !== this.roomId) return;
          await this.handleIceCandidate(data.senderSocketId, data.candidate, epoch);
        }
      )
    );

    // 5. Peer Left
    this.signalingUnsubs.push(
      socketService.onEvent("room.member_left", (data: RoomMemberLeftDTO) => {
        if (epoch !== this.joinEpoch) return;
        if (this.roomId && data.roomId !== this.roomId) return;
        console.log(`[WebRTC] Peer ${data.socketId} left room`);
        this.closePeer(data.socketId, data.userId);
      })
    );
  }

  /**
   * Handle automatic ICE restart when connection drops or fails (bounded & debounced)
   */
  private async handleIceFailure(
    targetSocketId: string,
    userId: string,
    epoch: number = this.joinEpoch
  ): Promise<void> {
    if (epoch !== this.joinEpoch) return;
    const attempts = this.iceRestartAttempts.get(targetSocketId) ?? 0;
    if (attempts >= WebRTCMeshManager.MAX_ICE_RESTART_ATTEMPTS) {
      this.lastPeerErrors.set(
        targetSocketId,
        `ICE restart limit reached (${WebRTCMeshManager.MAX_ICE_RESTART_ATTEMPTS})`
      );
      return;
    }

    const now = Date.now();
    const lastRestart = this.lastIceRestartTime.get(targetSocketId) || 0;
    if (now - lastRestart < WebRTCMeshManager.ICE_RESTART_COOLDOWN_MS) {
      return; // Debounce restarts to at most once per 6 seconds
    }
    this.lastIceRestartTime.set(targetSocketId, now);
    this.iceRestartAttempts.set(targetSocketId, attempts + 1);

    const pc = this.peers.get(targetSocketId);
    if (!pc || pc.signalingState === "closed") return;

    console.log(
      `[WebRTC] Peer ${targetSocketId} connection failed. Triggering automatic ICE restart (${attempts + 1}/${WebRTCMeshManager.MAX_ICE_RESTART_ATTEMPTS})...`
    );
    try {
      await this.refreshIceConfiguration(false);
      if (epoch !== this.joinEpoch) return;
      const activePc = this.peers.get(targetSocketId);
      if (!activePc || activePc !== pc || activePc.signalingState === "closed") return;
      if (typeof activePc.setConfiguration === "function") {
        try {
          activePc.setConfiguration(this.currentIceConfig);
        } catch (configErr) {
          console.warn(`[WebRTC] Failed to apply refreshed ICE config for ${targetSocketId}:`, configErr);
        }
      }
      if (typeof activePc.restartIce === "function") {
        activePc.restartIce();
      }
      await this.createOfferToPeer(targetSocketId, userId, true, epoch);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ICE restart failed";
      this.lastPeerErrors.set(targetSocketId, msg);
      console.warn(`[WebRTC] ICE restart failed for ${targetSocketId}:`, err);
    }
  }

  /**
   * Create RTCPeerConnection for a target peer
   */
  private getOrCreatePeerConnection(targetSocketId: string, userId: string): RTCPeerConnection {
    if (userId) {
      this.socketUserMap.set(targetSocketId, userId);
    }

    let pc = this.peers.get(targetSocketId);
    if (pc && pc.signalingState !== "closed") {
      return pc;
    }

    if (pc) {
      try {
        pc.close();
      } catch { }
      this.peers.delete(targetSocketId);
    }

    pc = new RTCPeerConnection(this.currentIceConfig);
    this.peers.set(targetSocketId, pc);

    // 1. Audio track / transceiver (m-line 0: audio)
    if (this.localStream && this.localStream.getAudioTracks().length > 0) {
      this.localStream.getAudioTracks().forEach((track) => {
        pc?.addTrack(track, this.localStream!);
      });
    } else {
      pc.addTransceiver("audio", { direction: "sendrecv" });
    }

    // 2. Video track / transceiver (m-line 1: video)
    // Fixing transceivers upfront ensures m-line order remains stable and never conflicts
    if (this.screenStream && this.screenStream.getVideoTracks().length > 0) {
      this.screenStream.getVideoTracks().forEach((track) => {
        pc?.addTrack(track, this.screenStream!);
      });
    } else {
      pc.addTransceiver("video", { direction: "recvonly" });
    }

    // Trickle ICE Candidate Handler
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socketService
          .sendIceCandidate({
            targetSocketId,
            candidate: event.candidate.toJSON(),
          })
          .catch((err) => {
            console.warn(
              `[WebRTC] Failed to relay ICE candidate to ${targetSocketId}:`,
              err
            );
          });
      }
    };

    // Connection State Change
    const pcEpoch = this.joinEpoch;
    pc.onconnectionstatechange = () => {
      if (pcEpoch !== this.joinEpoch || this.peers.get(targetSocketId) !== pc) return;
      console.log(`[WebRTC] Peer ${targetSocketId} connection state: ${pc?.connectionState}`);
      this.onConnectionStateChange?.(targetSocketId, pc!.connectionState);
      if (pc?.connectionState === "connected") {
        this.iceRestartAttempts.delete(targetSocketId);
        this.lastPeerErrors.delete(targetSocketId);
      } else if (pc?.connectionState === "failed") {
        const effectiveUserId = userId || this.socketUserMap.get(targetSocketId) || "";
        this.handleIceFailure(targetSocketId, effectiveUserId, pcEpoch);
      }
    };

    // ICE Connection State Change
    pc.oniceconnectionstatechange = () => {
      if (pcEpoch !== this.joinEpoch || this.peers.get(targetSocketId) !== pc) return;
      console.log(`[WebRTC] Peer ${targetSocketId} ICE state: ${pc?.iceConnectionState}`);
      if (pc?.iceConnectionState === "connected" || pc?.iceConnectionState === "completed") {
        this.iceRestartAttempts.delete(targetSocketId);
        this.lastPeerErrors.delete(targetSocketId);
      } else if (pc?.iceConnectionState === "failed") {
        const effectiveUserId = userId || this.socketUserMap.get(targetSocketId) || "";
        this.handleIceFailure(targetSocketId, effectiveUserId, pcEpoch);
      }
    };

    // Incoming Remote Stream Track
    pc.ontrack = (event) => {
      let stream = event.streams && event.streams[0];
      if (!stream) {
        stream = new MediaStream([event.track]);
      }

      const effectiveUserId = userId || this.socketUserMap.get(targetSocketId) || "";

      if (event.track.kind === "video") {
        console.log(`[WebRTC] Received remote screen share track from ${targetSocketId} (User: ${effectiveUserId})`);
        const videoStream = new MediaStream([event.track]);
        if (effectiveUserId) {
          this.remoteVideoStreams.set(effectiveUserId, videoStream);
        }
        this.onRemoteScreenStream?.({
          socketId: targetSocketId,
          userId: effectiveUserId,
          stream: videoStream,
        });

        event.track.onunmute = () => {
          const uid = userId || this.socketUserMap.get(targetSocketId) || effectiveUserId;
          if (uid) {
            this.remoteVideoStreams.set(uid, videoStream);
          }
          this.onRemoteScreenStream?.({
            socketId: targetSocketId,
            userId: uid,
            stream: videoStream,
          });
        };

        event.track.onended = () => {
          const uid = userId || this.socketUserMap.get(targetSocketId) || effectiveUserId;
          if (uid) {
            this.remoteVideoStreams.delete(uid);
          }
          this.onRemoteScreenStream?.({
            socketId: targetSocketId,
            userId: uid,
            stream: null,
          });
        };
        return;
      }

      console.log(`[WebRTC] Received remote audio track from ${targetSocketId} (User: ${effectiveUserId})`);
      this.peerStreams.set(targetSocketId, stream);

      // Play audio in dedicated element
      let audioEl = this.audioElements.get(targetSocketId);
      if (!audioEl) {
        audioEl = document.createElement("audio");
        audioEl.autoplay = true;
        (audioEl as any).playsInline = true;
        audioEl.muted = this.isDeafened;
        audioEl.style.display = "none";
        document.body.appendChild(audioEl);
        this.audioElements.set(targetSocketId, audioEl);
      }

      audioEl.srcObject = stream;
      audioEl.play().then(
        () => this.onAudioPlaybackBlocked?.(false),
        (err) => {
          console.warn(`[WebRTC] Auto-play was prevented for peer ${targetSocketId}:`, err);
          this.onAudioPlaybackBlocked?.(true);
        }
      );

      this.onRemoteStream?.({
        socketId: targetSocketId,
        userId: effectiveUserId,
        stream,
        connectionState: pc!.connectionState,
      });

      // Analyze remote audio in real-time to detect when this peer is speaking
      this.setupRemoteAudioAnalysis(targetSocketId, effectiveUserId, stream);
    };

    return pc;
  }

  /**
   * Initiate WebRTC SDP offer to target peer using Perfect Negotiation
   */
  public async createOfferToPeer(
    targetSocketId: string,
    userId: string,
    isRestartIce = false,
    epoch: number = this.joinEpoch
  ): Promise<void> {
    if (epoch !== this.joinEpoch) return;
    try {
      const pc = this.getOrCreatePeerConnection(targetSocketId, userId);

      // Re-entrancy guard: defer if already making an offer
      if (this.makingOffer.get(targetSocketId)) {
        console.warn(`[WebRTC] Already making offer to ${targetSocketId}, queueing pending renegotiation`);
        this.pendingRenegotiation.set(targetSocketId, true);
        return;
      }

      // WebRTC: Only create offer if in stable state
      if (pc.signalingState !== "stable") {
        console.warn(
          `[WebRTC] Deferring offer to ${targetSocketId}: connection state is '${pc.signalingState}', not 'stable'`
        );
        this.pendingRenegotiation.set(targetSocketId, true);
        return;
      }

      this.makingOffer.set(targetSocketId, true);

      const offer = await pc.createOffer(isRestartIce ? { iceRestart: true } : undefined);
      if (epoch !== this.joinEpoch || this.peers.get(targetSocketId) !== pc) return;

      if (pc.signalingState !== "stable") {
        console.warn(`[WebRTC] Aborting setLocalDescription(offer) to ${targetSocketId}: state transitioned to '${pc.signalingState}'`);
        return;
      }

      await pc.setLocalDescription(offer);
      if (epoch !== this.joinEpoch || this.peers.get(targetSocketId) !== pc) return;

      socketService
        .sendOffer({
          targetSocketId,
          sdp: pc.localDescription || offer,
          user: this.currentUser as any,
        })
        .catch((err) => {
          console.warn(
            `[WebRTC] Failed to relay offer to ${targetSocketId}:`,
            err
          );
        });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create offer";
      this.lastPeerErrors.set(targetSocketId, msg);
      console.error(`[WebRTC] Failed to create offer to ${targetSocketId}:`, err);
    } finally {
      this.makingOffer.set(targetSocketId, false);
    }
  }

  /**
   * Handle incoming WebRTC SDP offer with W3C Perfect Negotiation glare handling
   */
  public async handleOffer(
    senderSocketId: string,
    userId: string,
    sdp: RTCSessionDescriptionInit,
    epoch: number = this.joinEpoch
  ): Promise<void> {
    if (epoch !== this.joinEpoch) return;
    try {
      const pc = this.getOrCreatePeerConnection(senderSocketId, userId);
      const isPolite = this.isPolite(userId, senderSocketId);
      const isMakingOffer = !!this.makingOffer.get(senderSocketId);

      // Glare / collision check
      const offerCollision = sdp.type === "offer" && (isMakingOffer || pc.signalingState !== "stable");
      const shouldIgnore = !isPolite && offerCollision;

      if (shouldIgnore) {
        console.log(`[WebRTC] Glare detected with ${senderSocketId}. Impolite peer ignoring colliding offer.`);
        return;
      }

      if (offerCollision) {
        console.log(`[WebRTC] Glare detected with ${senderSocketId}. Polite peer rolling back local description.`);
        try {
          if (pc.signalingState !== "stable") {
            await pc.setLocalDescription({ type: "rollback" });
          }
        } catch (rollbackErr) {
          console.warn("[WebRTC] Rollback error:", rollbackErr);
        }
        if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;
      }

      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;

      // Flush any queued ICE candidates for this peer
      await this.flushQueuedCandidates(senderSocketId, pc, epoch);
      if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;

      if (pc.signalingState === "have-remote-offer") {
        const answer = await pc.createAnswer();
        if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;
        if (pc.signalingState !== "have-remote-offer") {
          console.warn(`[WebRTC] Skipping setLocalDescription(answer): state transitioned to '${pc.signalingState}'`);
          return;
        }
        await pc.setLocalDescription(answer);
        if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;

        socketService
          .sendAnswer({
            targetSocketId: senderSocketId,
            sdp: answer,
          })
          .catch((err) => {
            console.warn(
              `[WebRTC] Failed to relay answer to ${senderSocketId}:`,
              err
            );
          });
      } else {
        console.warn(`[WebRTC] Skipping answer creation: signalingState is '${pc.signalingState}', expected 'have-remote-offer'`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to handle offer";
      this.lastPeerErrors.set(senderSocketId, msg);
      console.error(`[WebRTC] Failed to handle offer from ${senderSocketId}:`, err);
    }
  }

  /**
   * Handle incoming WebRTC SDP answer
   */
  public async handleAnswer(
    senderSocketId: string,
    sdp: RTCSessionDescriptionInit,
    epoch: number = this.joinEpoch
  ): Promise<void> {
    if (epoch !== this.joinEpoch) return;
    try {
      const pc = this.peers.get(senderSocketId);
      if (!pc) return;

      // WebRTC Spec: An answer can ONLY be set when connection is in "have-local-offer" state.
      if (pc.signalingState !== "have-local-offer") {
        console.warn(
          `[WebRTC] Ignoring SDP answer from ${senderSocketId}: connection state is '${pc.signalingState}', not 'have-local-offer'`
        );
        return;
      }

      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;
      await this.flushQueuedCandidates(senderSocketId, pc, epoch);
      if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;

      // If pending renegotiation was queued while in non-stable state, trigger now
      if (this.pendingRenegotiation.get(senderSocketId)) {
        this.pendingRenegotiation.delete(senderSocketId);
        await this.createOfferToPeer(senderSocketId, "", false, epoch);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to handle answer";
      this.lastPeerErrors.set(senderSocketId, msg);
      console.error(`[WebRTC] Failed to handle answer from ${senderSocketId}:`, err);
    }
  }

  /**
   * Handle incoming trickle ICE candidate with resilient bounded queueing
   */
  public async handleIceCandidate(
    senderSocketId: string,
    candidate: RTCIceCandidateInit,
    epoch: number = this.joinEpoch
  ): Promise<void> {
    if (epoch !== this.joinEpoch) return;
    const pc = this.peers.get(senderSocketId);
    if (!pc || !pc.remoteDescription || pc.signalingState === "closed") {
      // Queue candidate until remote description is set (capped per peer)
      const queue = this.queuedCandidates.get(senderSocketId) || [];
      if (queue.length < WebRTCMeshManager.MAX_QUEUED_ICE_CANDIDATES) {
        queue.push(candidate);
        this.queuedCandidates.set(senderSocketId, queue);
      }
      return;
    }

    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (err: any) {
      if (!err?.message?.includes("closed")) {
        console.warn(`[WebRTC] Could not add ICE candidate from ${senderSocketId}:`, err?.message);
      }
    }
  }

  private async flushQueuedCandidates(
    senderSocketId: string,
    pc: RTCPeerConnection,
    epoch: number = this.joinEpoch
  ): Promise<void> {
    const queued = this.queuedCandidates.get(senderSocketId);
    if (!queued || queued.length === 0) return;
    this.queuedCandidates.delete(senderSocketId);

    for (const cand of queued) {
      if (epoch !== this.joinEpoch || this.peers.get(senderSocketId) !== pc) return;
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (err) {
        console.warn(`[WebRTC] Could not add flushed ICE candidate:`, err);
      }
    }
  }

  /**
   * Set up real-time audio analysis on remote peer stream using the singleton shared AudioContext
   */
  private setupRemoteAudioAnalysis(socketId: string, userId: string, stream: MediaStream): void {
    try {
      this.cleanupRemoteAudioAnalysis(socketId);
      const ctx = getSharedAudioContext();
      if (!ctx) return;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.45;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let lastSpeaking = false;

      const timer = setInterval(() => {
        if (ctx.state === "closed") return;
        analyser.getByteFrequencyData(dataArray);

        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sum += dataArray[i];
        }
        const avg = sum / dataArray.length;
        const normalizedVolume = Math.min(100, Math.round((avg / 128) * 100));
        const speakingNow = normalizedVolume > 12;

        if (speakingNow !== lastSpeaking) {
          lastSpeaking = speakingNow;
          const effectiveUserId = userId || this.socketUserMap.get(socketId) || "";
          this.onPeerSpeaking?.(socketId, effectiveUserId, speakingNow, normalizedVolume);
        }
      }, 60);

      this.peerAnalysers.set(socketId, { analyser, source, timer });
    } catch {
      // AudioContext fallback
    }
  }

  private cleanupRemoteAudioAnalysis(socketId: string): void {
    const existing = this.peerAnalysers.get(socketId);
    if (existing) {
      clearInterval(existing.timer);
      try {
        existing.source.disconnect();
        existing.analyser.disconnect();
      } catch { }
      this.peerAnalysers.delete(socketId);
    }
  }

  /**
   * Collect a strictly sanitized, secret-free WebRTC diagnostics snapshot for dev tooling.
   */
  public async getDiagnosticsSnapshot(): Promise<WebRTCDiagnosticsSnapshot> {
    const localAudioTrack = this.localStream?.getAudioTracks()[0];
    const localTrackState = localAudioTrack ? localAudioTrack.readyState : "none";

    const peers = await Promise.all(
      Array.from(this.peers.entries()).map(async ([remoteSocketId, pc]) => {
        const peerId = this.socketUserMap.get(remoteSocketId) || remoteSocketId;
        const remoteAudioTrack = this.peerStreams.get(remoteSocketId)?.getAudioTracks()[0];
        const remoteTrackState = remoteAudioTrack ? remoteAudioTrack.readyState : "none";

        let extractedStats = extractPeerStats(null);
        if (typeof pc.getStats === "function" && pc.signalingState !== "closed") {
          try {
            const report = await pc.getStats();
            extractedStats = extractPeerStats(report);
          } catch {
            // Keep zeroed defaults if stats report fails during teardown
          }
        }

        return {
          peerId,
          remoteSocketId,
          signalingState: pc.signalingState,
          iceConnectionState: pc.iceConnectionState,
          connectionState: pc.connectionState,
          candidatePairType: extractedStats.candidatePairType,
          localTrackState,
          remoteTrackState,
          iceRestartAttempts: this.iceRestartAttempts.get(remoteSocketId) ?? 0,
          lastError: this.lastPeerErrors.get(remoteSocketId) ?? null,
          stats: {
            rttMs: extractedStats.rttMs,
            packetsSent: extractedStats.packetsSent,
            packetsReceived: extractedStats.packetsReceived,
            packetsLost: extractedStats.packetsLost,
            bytesSent: extractedStats.bytesSent,
            bytesReceived: extractedStats.bytesReceived,
          },
        };
      })
    );

    const totalIceRestarts = Array.from(this.iceRestartAttempts.values()).reduce(
      (sum, count) => sum + count,
      0
    );

    return buildSanitizedDiagnosticsSnapshot({
      socketId: socketService.getSocketId() || "",
      sessionGeneration: this.iceGeneration,
      joinEpoch: this.joinEpoch,
      iceMode: this.currentIceMode,
      reconnectAttempts: totalIceRestarts,
      capturedAt: new Date().toISOString(),
      peers,
    });
  }

  /**
   * Close connection with a specific peer
   */
  public closePeer(socketId: string, userId?: string): void {
    this.cleanupRemoteAudioAnalysis(socketId);

    const pc = this.peers.get(socketId);
    if (pc) {
      pc.close();
      this.peers.delete(socketId);
    }

    const audioEl = this.audioElements.get(socketId);
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
      if (audioEl.parentNode) {
        audioEl.parentNode.removeChild(audioEl);
      }
      this.audioElements.delete(socketId);
    }

    this.peerStreams.delete(socketId);
    if (userId) {
      this.remoteVideoStreams.delete(userId);
    }
    this.queuedCandidates.delete(socketId);
    this.socketUserMap.delete(socketId);
    this.makingOffer.delete(socketId);
    this.pendingRenegotiation.delete(socketId);
    this.lastIceRestartTime.delete(socketId);
    this.iceRestartAttempts.delete(socketId);
    this.lastPeerErrors.delete(socketId);

    if (userId) {
      this.onPeerDisconnected?.(socketId, userId);
    }
  }

  /**
   * Cleanly leave room, close all peer connections, stop local tracks, and notify socket server.
   * Does NOT call track.stop() on remote peerStreams tracks.
   */
  public destroy(options?: { notifyServer?: boolean }): void {
    const notifyServer = options?.notifyServer ?? true;
    // 0. Unbind WebRTC signaling socket listeners & invalidate any in-flight async callbacks
    this.clearSignalingListeners();
    this.joinEpoch += 1;
    this.iceGeneration += 1;

    // Clean up remote peer audio analysers (disconnects nodes only; shared AudioContext stays open)
    this.peerAnalysers.forEach((_, socketId) => this.cleanupRemoteAudioAnalysis(socketId));
    this.peerAnalysers.clear();
    this.socketUserMap.clear();

    // 1. Close all peer connections
    this.peers.forEach((pc) => {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.close();
    });
    this.peers.clear();

    // 2. Stop and detach audio elements
    this.audioElements.forEach((audio) => {
      audio.pause();
      audio.srcObject = null;
      if (audio.parentNode) {
        audio.parentNode.removeChild(audio);
      }
    });
    this.audioElements.clear();

    // 3. Stop local and screen tracks only (never call track.stop() on remote peerStreams)
    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      this.localStream = null;
    }
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((track) => track.stop());
      this.screenStream = null;
    }

    this.peerStreams.clear();
    this.remoteVideoStreams.clear();
    this.queuedCandidates.clear();
    this.makingOffer.clear();
    this.pendingRenegotiation.clear();
    this.lastIceRestartTime.clear();
    this.iceRestartAttempts.clear();
    this.lastPeerErrors.clear();

    // 4. Clear callbacks & reset ICE config
    this.currentIceConfig = STUN_ONLY_ICE_SERVERS;
    this.currentIceMode = "stun-only";
    this.onRemoteStream = undefined;
    this.onRemoteScreenStream = undefined;
    this.onPeerDisconnected = undefined;
    this.onConnectionStateChange = undefined;
    this.onPeerSpeaking = undefined;
    this.onAudioPlaybackBlocked = undefined;
    this.onIceDiagnostic = undefined;
    this.onLocalTrackEnded = undefined;

    // 5. Notify socket server only on explicit leave (not Strict Mode cleanup)
    if (notifyServer) {
      if (this.roomId) {
        socketService.leaveRoom(this.roomId).catch(() => { });
      } else {
        socketService.leaveRoom().catch(() => { });
      }
    }
    this.roomId = null;
  }
}

export const webrtcMeshManager = new WebRTCMeshManager();

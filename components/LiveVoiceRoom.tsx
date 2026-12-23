"use client";

import React, { useState, useRef, useEffect } from "react";
import { toast } from "sonner";
import { useVoiceRoom, useMessenger, useSpeakingDetection } from "@/hooks";
import { useAuthStore, useRoomStore, useUIStore, useVoiceStore } from "@/stores";
import { VoiceRoom } from "@/types";
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Share2,
  Hand,
  PhoneOff,
  Send,
  Headphones,
  Sparkles,
  MessageSquare,
  Smile,
  Copy,
  Check,
  Paperclip,
  X,
  Loader2,
  Lock,
  ShieldCheck,
  UserX,
  AlertTriangle,
  Wifi,
  RefreshCw,
  Activity,
  Monitor,
  MonitorOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { motion, AnimatePresence } from "framer-motion";
import { FloatingReactionItem, FloatingReactions } from "./motion/FloatingReaction";
import { MotionButton } from "./motion/MotionButton";
import { TacticalEqualizer } from "./motion/TacticalEqualizer";
import { SpeakingRipple } from "./motion/SpeakingRipple";
import { ImageLightbox } from "./ImageLightbox";
import { socketService } from "@/lib/socket";
import { webrtcMeshManager } from "@/lib/webrtc";
import type { MicError } from "@/lib/media-errors.mjs";
import type { WebRTCDiagnosticsSnapshot } from "@/lib/webrtc-diagnostics.mjs";

const isDevDiagnosticsEnabled = process.env.NODE_ENV === "development";

function truncateId(value: string, head = 6, tail = 4): string {
  if (!value) return "—";
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

function getCandidatePairBadgeClass(type: string): string {
  switch (type) {
    case "relay":
      return "bg-[#22c55e]/15 text-[#22c55e] border border-[#22c55e]/30";
    case "srflx":
      return "bg-amber-400/15 text-[#fbbf24] border border-amber-400/30";
    case "host":
      return "bg-[#242a32] text-[#dde3ed] border border-[#2a3340]";
    default:
      return "bg-[#1a2027] text-[#94a3b8] border border-[#2a3340]";
  }
}

interface LiveVoiceRoomProps {
  room: VoiceRoom;
}

const AVAILABLE_REACTIONS = ["👍", "❤️", "😂", "👏", "🔥", "💡", "🎉"] as const;

function getReactionCounts(reactions?: Record<string, string[]> | string[]): {
  emoji: string;
  count: number;
  users: string[];
}[] {
  if (!reactions) return [];
  if (Array.isArray(reactions)) {
    const counts: Record<string, number> = {};
    reactions.forEach((e) => {
      counts[e] = (counts[e] || 0) + 1;
    });
    return Object.entries(counts).map(([emoji, count]) => ({
      emoji,
      count,
      users: [],
    }));
  }
  return Object.entries(reactions)
    .filter(([_, users]) => Array.isArray(users) && users.length > 0)
    .map(([emoji, users]) => ({
      emoji,
      count: users.length,
      users,
    }));
}

export function LiveVoiceRoom({ room }: LiveVoiceRoomProps) {
  const voiceRoom = useVoiceRoom(room);
  const {
    room: currentRoom,
    isMuted,
    isDeafened,
    isScreenSharing,
    handRaised,
    networkLatency,
    formattedDuration,
    speakingMap,
    audioLevels,
    localStream,
    remoteScreenStream,
    remoteScreenStreams,
    isSocketConnected,
    mediaError,
    audioPlaybackBlocked,
    iceDiagnostic,
    isRetryingIce,
    retryIceLookup,
    dismissIceDiagnostic,
    resumeRemoteAudio,
    toggleMute,
    toggleDeafen,
    toggleScreenShare,
    setScreenSharing,
    toggleHandRaised,
    shareScreen,
    leaveRoom,
  } = voiceRoom;

  // Extension hooks forwarded by useWebRTC (Phase 05-03)
  const voiceRoomExt = voiceRoom as typeof voiceRoom & {
    isRetryingMic?: boolean;
    retryMicrophone?: (deviceId?: string) => Promise<boolean>;
    getDiagnosticsSnapshot?: () => Promise<WebRTCDiagnosticsSnapshot>;
  };

  const typedMediaError: MicError | null = !mediaError
    ? null
    : typeof mediaError === "string"
      ? {
          type: "Unknown",
          name: "Error",
          message: mediaError,
          title: "Microphone unavailable",
          description: mediaError,
          retryable: true,
        }
      : mediaError;

  const [localRetryingMic, setLocalRetryingMic] = useState(false);
  const isRetryingMic = voiceRoomExt.isRetryingMic ?? localRetryingMic;

  // Dev-only secret-free WebRTC diagnostics state
  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);
  const [diagnosticsSnapshot, setDiagnosticsSnapshot] = useState<WebRTCDiagnosticsSnapshot | null>(
    null
  );
  const [copiedDiagnostics, setCopiedDiagnostics] = useState(false);

  const { messages, sendMessage, uploadAttachment, sendReaction, reactToMessage } = useMessenger(
    currentRoom?.id || room.id,
    currentRoom?.messages || room.messages
  );

  const user = useAuthStore((s) => s.user);
  const openLeaveConfirm = useUIStore((s) => s.openLeaveConfirm);

  // Guardrail: Intercept accidental tab close or page reload during active call
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
      return "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  // Messenger local input & media state
  const [inputText, setInputText] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [activeMessagePicker, setActiveMessagePicker] = useState<string | null>(null);
  const [activeLightboxImage, setActiveLightboxImage] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingFilePreview, setPendingFilePreview] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Floating live emoji reactions
  const [floatingReactions, setFloatingReactions] = useState<FloatingReactionItem[]>([]);
  const seenReactionIdsRef = useRef<Set<string>>(new Set());

  // Screen share streams
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const remoteScreenVideoRef = useRef<HTMLVideoElement>(null);
  const [selectedScreenUserId, setSelectedScreenUserId] = useState<string | null>(null);
  const [screenShareAllowed, setScreenShareAllowed] = useState<boolean>(true);
  const [isScreenPolicyPending, setIsScreenPolicyPending] = useState(false);
  const [copiedSeatIndex, setCopiedSeatIndex] = useState<number | null>(null);
  const effectiveHostId = currentRoom?.host?.id ?? room.host?.id;
  const isHost = Boolean(user?.id && effectiveHostId === user.id);
  const [isLocked, setIsLocked] = useState(Boolean(currentRoom?.hasFreeSeats === false));
  const [isLockPending, setIsLockPending] = useState(false);
  const [pendingKickUserId, setPendingKickUserId] = useState<string | null>(null);
  const [isModerationPending, setIsModerationPending] = useState(false);

  // Hook into real WebRTC microphone stream for speaking detection
  const { isSpeaking } = useSpeakingDetection(localStream);

  // Sync real-time canonical moderation, lifecycle, and floating reaction events
  useEffect(() => {
    const activeRoomId = currentRoom?.id || room.id;

    const unsubs: Array<() => void> = [
      socketService.onEvent("voice.mute_changed", (data) => {
        if (
          data.roomId === activeRoomId &&
          data.userId === user?.id &&
          data.forcedByHost
        ) {
          useVoiceStore.getState().setMuted(data.isMuted);
          if (data.isMuted) {
            toast.warning(data.reason || "You were muted by the room host.");
          }
        }
      }),
      socketService.onEvent("moderation.participant_kicked", (data) => {
        if (data.roomId === activeRoomId && data.targetUserId === user?.id) {
          toast.error(
            data.reason || "You were removed from this room by the host."
          );
          useRoomStore.getState().leaveRoom();
          void leaveRoom();
        }
      }),
      socketService.onEvent("moderation.room_locked", (data) => {
        if (data.roomId === activeRoomId) {
          setIsLocked(Boolean(data.isLocked));
        }
      }),
      socketService.onEvent("room.deleted", (data) => {
        if (data.roomId === activeRoomId) {
          toast.info(data.reason || "Room was closed by the host.");
          useRoomStore.getState().leaveRoom();
          void leaveRoom();
        }
      }),
      socketService.onEvent("room.host_changed", (data) => {
        if (data.roomId === activeRoomId) {
          useRoomStore.getState().updateRoomHost(activeRoomId, data.newHostId);
        }
      }),
      socketService.onEvent("chat.message_created", (data) => {
        if (data.roomId !== activeRoomId || data.type !== "REACTION") return;
        const seen = seenReactionIdsRef.current;
        if (
          seen.has(data.id) ||
          (data.clientMessageId && seen.has(data.clientMessageId))
        ) {
          return;
        }
        seen.add(data.id);
        if (data.clientMessageId) {
          seen.add(data.clientMessageId);
        }
        if (seen.size > 200) {
          const oldest = seen.values().next().value;
          if (oldest !== undefined) seen.delete(oldest);
        }

        const emoji = String(data.content || "").trim().split(/\s+/)[0] || "👍";
        const newReaction: FloatingReactionItem = {
          id: data.id || `${Date.now()}-${Math.random()}`,
          emoji,
          xOffset: (Math.random() - 0.5) * 160,
        };
        setFloatingReactions((prev) => [...prev.slice(-8), newReaction]);
      }),
    ];

    return () => {
      unsubs.forEach((unsub) => unsub());
    };
  }, [currentRoom?.id, room.id, user?.id, leaveRoom]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Connect local screen share video element & keep ref synced for unmount cleanup
  useEffect(() => {
    screenStreamRef.current = screenStream;
    if (screenVideoRef.current && screenStream) {
      screenVideoRef.current.srcObject = screenStream;
    }
  }, [screenStream]);

  // Ensure active local screen-share tracks stop on unmount (RTC-04)
  useEffect(() => {
    return () => {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((track) => track.stop());
        screenStreamRef.current = null;
      }
    };
  }, []);

  // Poll secret-free WebRTC diagnostics only in development while panel is open (RTC-05)
  useEffect(() => {
    if (!isDevDiagnosticsEnabled || !isDiagnosticsOpen) {
      return;
    }

    let cancelled = false;
    const managerExt = webrtcMeshManager as typeof webrtcMeshManager & {
      getDiagnosticsSnapshot?: () => Promise<WebRTCDiagnosticsSnapshot>;
    };

    const poll = async () => {
      const getter =
        voiceRoomExt.getDiagnosticsSnapshot ??
        (typeof managerExt.getDiagnosticsSnapshot === "function"
          ? () => managerExt.getDiagnosticsSnapshot!()
          : null);
      if (!getter) return;
      try {
        const snapshot = await getter();
        if (!cancelled) {
          setDiagnosticsSnapshot(snapshot);
        }
      } catch {
        // Diagnostics polling is best-effort in development
      }
    };

    void poll();
    const interval = setInterval(() => {
      void poll();
    }, 1500);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isDiagnosticsOpen, voiceRoomExt.getDiagnosticsSnapshot]);

  const handleRetryMicrophone = async () => {
    if (isRetryingMic || !typedMediaError?.retryable) return;
    if (voiceRoomExt.retryMicrophone) {
      await voiceRoomExt.retryMicrophone();
      return;
    }
    const managerExt = webrtcMeshManager as typeof webrtcMeshManager & {
      retryLocalMedia?: () => Promise<unknown>;
    };
    if (typeof managerExt.retryLocalMedia !== "function") return;
    setLocalRetryingMic(true);
    try {
      await managerExt.retryLocalMedia();
    } catch {
      // Errors remain surfaced via mediaError state
    } finally {
      setLocalRetryingMic(false);
    }
  };

  const handleResumeRemoteAudio = async () => {
    try {
      const result: unknown = await resumeRemoteAudio();
      if (result === false) {
        toast.error("Audio playback is still blocked. Click anywhere and try again.");
      }
    } catch {
      toast.error("Audio playback is still blocked. Click anywhere and try again.");
    }
  };

  const handleCopyDiagnosticsJson = async () => {
    if (!diagnosticsSnapshot || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(diagnosticsSnapshot, null, 2));
      setCopiedDiagnostics(true);
      setTimeout(() => setCopiedDiagnostics(false), 2000);
    } catch {
      toast.error("Failed to copy diagnostics JSON.");
    }
  };

  // Connect remote peer screen share video element
  useEffect(() => {
    if (remoteScreenVideoRef.current && remoteScreenStream?.stream) {
      remoteScreenVideoRef.current.srcObject = remoteScreenStream.stream;
    }
  }, [remoteScreenStream]);

  // Handle dynamic screen share
  const handleToggleScreenShare = async () => {
    if (screenStream) {
      screenStream.getTracks().forEach((t) => t.stop());
      setScreenStream(null);
      setSelectedScreenUserId((prev) => (prev === "local" ? null : prev));
      await shareScreen(null);
      setScreenSharing(false);
    } else {
      if (!screenShareAllowed && !isHost) {
        toast.error("Screen sharing is currently disabled by the host.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        setScreenStream(stream);
        setSelectedScreenUserId("local");
        await shareScreen(stream);
        setScreenSharing(true);

        stream.getVideoTracks()[0].onended = async () => {
          setScreenStream(null);
          setSelectedScreenUserId((prev) => (prev === "local" ? null : prev));
          await shareScreen(null);
          setScreenSharing(false);
        };
      } catch {
        // User cancelled picker
      }
    }
  };

  // Subscribe to host screen-share policy changes & forced stop targeting us
  useEffect(() => {
    const activeRoomId = currentRoom?.id || room.id;
    const unsubPolicy = socketService.onEvent("screen_share.policy_updated", (data) => {
      if (!data || data.roomId !== activeRoomId) return;
      setScreenShareAllowed(Boolean(data.allowed));
      if (!data.allowed && !isHost && screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
        setScreenStream(null);
        setSelectedScreenUserId((prev) => (prev === "local" ? null : prev));
        void shareScreen(null);
        setScreenSharing(false);
        toast.info("Host disabled screen sharing for participants.");
      }
    });
    const unsubStopped = socketService.onEvent("screen_share.stopped", (data) => {
      if (!data || data.roomId !== activeRoomId) return;
      if (data.userId === user?.id && screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
        setScreenStream(null);
        setSelectedScreenUserId((prev) => (prev === "local" ? null : prev));
        void shareScreen(null);
        setScreenSharing(false);
        toast.info("Host stopped your screen share.");
      } else if (data.userId === selectedScreenUserId) {
        setSelectedScreenUserId(null);
      }
    });
    return () => {
      unsubPolicy();
      unsubStopped();
    };
  }, [currentRoom?.id, room.id, isHost, user?.id, selectedScreenUserId, shareScreen, setScreenSharing]);

  const activeSharers = React.useMemo(() => {
    const list: Array<{ key: string; userId: string; label: string; isLocal: boolean; stream: MediaStream }> = [];
    if (screenStream) {
      list.push({ key: "local", userId: user?.id || "local", label: "You", isLocal: true, stream: screenStream });
    }
    const roomParts = currentRoom?.participants || room.participants || [];
    Object.entries(remoteScreenStreams || {}).forEach(([uid, stream]) => {
      const p = roomParts.find((item) => item.id === uid);
      list.push({
        key: uid,
        userId: uid,
        label: p?.name || "Participant",
        isLocal: false,
        stream,
      });
    });
    return list;
  }, [screenStream, remoteScreenStreams, user?.id, currentRoom?.participants, room.participants]);

  const activeScreenItem =
    activeSharers.find((item) => item.key === selectedScreenUserId) || activeSharers[0] || null;

  const handleCopyInvite = (seatIndex: number) => {
    if (typeof window !== "undefined") {
      navigator.clipboard.writeText(window.location.href).catch(() => {});
      setCopiedSeatIndex(seatIndex);
      setTimeout(() => {
        setCopiedSeatIndex((prev) => (prev === seatIndex ? null : prev));
      }, 2500);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Please select an image file (PNG, JPEG, WebP, GIF)");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("File size exceeds 10MB limit");
      return;
    }
    setPendingFile(file);
    const objectUrl = URL.createObjectURL(file);
    setPendingFilePreview(objectUrl);
  };

  const handleClearPendingFile = () => {
    if (pendingFilePreview) {
      URL.revokeObjectURL(pendingFilePreview);
    }
    setPendingFile(null);
    setPendingFilePreview(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputText.trim() && !pendingFile) return;

    if (pendingFile) {
      setIsUploading(true);
      try {
        const uploaded = await uploadAttachment(pendingFile);
        if (uploaded?.url) {
          await sendMessage(inputText, {
            url: uploaded.url,
            type: uploaded.contentType || pendingFile.type || "image/png",
          });
          setInputText("");
          handleClearPendingFile();
        }
      } catch (err) {
        console.error("Failed to send message with attachment:", err);
      } finally {
        setIsUploading(false);
      }
    } else {
      sendMessage(inputText);
      setInputText("");
    }
  };

  const handleTriggerReaction = (emoji: string) => {
    void sendReaction(emoji);
  };

  const participantsList = currentRoom?.participants || room.participants;
  const maxSlots = currentRoom?.maxSlots || room.maxSlots;

  return (
    <div className="w-full px-2.5 sm:px-4 md:px-6 py-2.5 sm:py-3.5 max-w-[1720px] mx-auto flex flex-col gap-3.5 animate-fade-in relative">
      {/* Floating Reactions Overlay */}
      <FloatingReactions reactions={floatingReactions} />

      {typedMediaError && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <MicOff className="mt-0.5 h-4 w-4 shrink-0 text-[#ef4444]" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-semibold text-red-100">{typedMediaError.title}</p>
              <p className="mt-0.5 text-xs sm:text-sm text-red-200/90 leading-snug">
                {typedMediaError.description}
              </p>
            </div>
          </div>
          {typedMediaError.retryable && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRetryingMic}
              onClick={() => void handleRetryMicrophone()}
              className="border-red-400/40 bg-red-500/15 text-red-100 hover:bg-red-500/25 hover:text-red-100 shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRetryingMic ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>{isRetryingMic ? "Retrying..." : "Retry Microphone"}</span>
            </Button>
          )}
        </div>
      )}

      {audioPlaybackBlocked && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-100"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <VolumeX className="h-4 w-4 shrink-0 text-[#fbbf24]" aria-hidden="true" />
            <span className="text-sm font-normal text-amber-100">
              Browser blocked remote audio playback.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleResumeRemoteAudio()}
            className="rounded-lg bg-amber-300 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 cursor-pointer"
          >
            Click to enable audio
          </button>
        </div>
      )}

      {iceDiagnostic && (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2 text-sm ${
            iceDiagnostic.mode === "endpoint-unavailable"
              ? "border-amber-400/40 bg-amber-400/10 text-[#fef3c7]"
              : "border-[#2a3340] bg-[#1a2027] text-[#94a3b8]"
          }`}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
            {iceDiagnostic.mode === "endpoint-unavailable" ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#fbbf24] sm:mt-0" aria-hidden="true" />
            ) : (
              <Wifi className="mt-0.5 h-4 w-4 shrink-0 text-[#94a3b8] sm:mt-0" aria-hidden="true" />
            )}
            <p className="min-w-0 break-words leading-6">{iceDiagnostic.message}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {iceDiagnostic.mode === "endpoint-unavailable" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isRetryingIce}
                onClick={() => void retryIceLookup()}
                className="border-amber-400/40 bg-amber-400/15 text-[#fef3c7] hover:bg-amber-400/25 hover:text-[#fef3c7]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRetryingIce ? "animate-spin" : ""}`} aria-hidden="true" />
                <span>{isRetryingIce ? "Checking ICE Servers" : "Retry ICE Lookup"}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={dismissIceDiagnostic}
              aria-label="Dismiss ICE diagnostic"
              className={
                iceDiagnostic.mode === "endpoint-unavailable"
                  ? "text-[#fef3c7] hover:bg-amber-400/20 hover:text-[#fef3c7]"
                  : "text-[#94a3b8] hover:bg-[#242a32] hover:text-[#dde3ed]"
              }
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {/* ================= 1. COMPACT TOP ROOM CONTROL BAR ================= */}
      <header className="w-full bg-[#161c23]/95 backdrop-blur-md rounded-xl sm:rounded-2xl px-3 sm:px-4 md:px-5 py-2 sm:py-2.5 border border-[#2a3340]/80 shadow-xl flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-4 relative z-20">
        {/* Room Context & Identity with Hover Tooltip */}
        <div className="group relative flex items-center gap-2.5 min-w-0 cursor-pointer">
          <div className="flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-[#242a32] text-[#22c55e] border border-[#2a3340] shrink-0 shadow-inner">
            <span className="text-base sm:text-lg">{currentRoom?.flag || room.flag || "🎙️"}</span>
          </div>

          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h1 className="font-bold text-xs sm:text-sm md:text-base text-[#dde3ed] truncate max-w-[200px] sm:max-w-xs md:max-w-md">
                {currentRoom?.title || room.title}
              </h1>
              <span className="hidden xs:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#242a32] text-[#22c55e] border border-[#2a3340] text-[10px] sm:text-xs font-semibold">
                <span>{currentRoom?.language || room.language}</span> •{" "}
                <span>{currentRoom?.levelLabel || room.levelLabel}</span>
              </span>
            </div>

            <div className="flex items-center gap-2 text-[#94a3b8] text-[10px] sm:text-xs mt-0.5">
              <span className="inline-flex items-center gap-1 font-semibold text-[#dde3ed]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22c55e] animate-ping" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#22c55e] -ml-2.5" />
                <span>Live: {formattedDuration}</span>
              </span>
              <span>•</span>
              <span className="text-[#94a3b8]">
                {participantsList.length}/{maxSlots} seats
              </span>
            </div>
          </div>

          {/* Interactive Room Details Tooltip on Hover */}
          <div className="absolute top-full left-0 mt-2 z-50 w-72 sm:w-80 p-3 bg-[#12171e]/98 backdrop-blur-xl border border-[#2a3340] rounded-xl shadow-2xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 pointer-events-none">
            <div className="flex items-start gap-2.5 pb-2 border-b border-[#2a3340]/60">
              <div className="w-9 h-9 rounded-lg bg-[#242a32] text-[#22c55e] border border-[#2a3340] flex items-center justify-center font-bold text-lg shrink-0">
                {currentRoom?.flag || room.flag || "🎙️"}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-bold text-xs text-[#dde3ed] leading-snug line-clamp-2">
                  {currentRoom?.title || room.title}
                </div>
                <div className="text-[11px] text-[#94a3b8] mt-0.5">
                  {currentRoom?.language || room.language} • {currentRoom?.levelLabel || room.levelLabel}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 text-[11px]">
              <div className="flex flex-col">
                <span className="text-[#94a3b8]">Active Room Duration</span>
                <span className="font-semibold text-[#22c55e] flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22c55e] animate-pulse" />
                  {formattedDuration}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[#94a3b8]">Live Occupancy</span>
                <span className="font-semibold text-[#dde3ed]">
                  {participantsList.length} of {maxSlots} Seats Filled
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[#94a3b8]">Mesh Latency</span>
                <span className="font-semibold text-[#22c55e]">{networkLatency} ms</span>
              </div>
              <div className="flex flex-col">
                <span className="text-[#94a3b8]">Host Peer</span>
                <span className="font-semibold text-[#dde3ed] truncate">
                  {currentRoom?.host?.name || room.host.name}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Central Audio & Tactical Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap shrink-0 ml-auto">
          {/* Mic Toggle (independent of hardware/permission error state) */}
          <motion.button
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => {
              if (typedMediaError) {
                if (typedMediaError.retryable) {
                  void handleRetryMicrophone();
                }
                return;
              }
              toggleMute();
            }}
            disabled={Boolean(typedMediaError && (!typedMediaError.retryable || isRetryingMic))}
            title={typedMediaError ? "Microphone unavailable — retry" : isMuted ? "Unmute microphone" : "Mute microphone"}
            aria-label={typedMediaError ? "Microphone unavailable — retry" : isMuted ? "Unmute microphone" : "Mute microphone"}
            className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl border transition-colors cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed ${
              typedMediaError
                ? "bg-red-500/15 text-red-200 border-red-500/40 hover:bg-red-500/25"
                : !isMuted
                  ? "bg-[#22c55e] border-[#22c55e] text-[#003915] hover:bg-[#4be277] shadow-[0_0_12px_rgba(34,197,94,0.35)]"
                  : "bg-[#242a32] text-[#ef4444] border-[#ef4444]/40 hover:bg-[#2f353d]"
            }`}
          >
            {typedMediaError ? (
              <MicOff className="w-4 h-4 text-[#ef4444]" />
            ) : !isMuted ? (
              <Mic className="w-4 h-4" />
            ) : (
              <MicOff className="w-4 h-4" />
            )}
          </motion.button>

          {/* Deafen Toggle */}
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={toggleDeafen}
            className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl border transition-colors cursor-pointer ${
              isDeafened
                ? "bg-[#ef4444]/20 border-[#ef4444] text-[#ef4444]"
                : "bg-[#1a2027] border-[#2a3340] text-[#dde3ed] hover:bg-[#242a32]"
            }`}
            title={isDeafened ? "Sound Muted (Deafened)" : "Sound Active"}
          >
            {isDeafened ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </motion.button>

          {/* Screen Share Toggle */}
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            disabled={!screenShareAllowed && !isHost && !screenStream}
            onClick={handleToggleScreenShare}
            className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              screenStream || isScreenSharing
                ? "bg-[#22c55e]/20 border-[#22c55e] text-[#22c55e]"
                : "bg-[#1a2027] border-[#2a3340] text-[#dde3ed] hover:bg-[#242a32]"
            }`}
            title={
              !screenShareAllowed && !isHost && !screenStream
                ? "Screen sharing is disabled by the host"
                : screenStream
                ? "Stop sharing screen"
                : "Share screen / window"
            }
          >
            {!screenShareAllowed && !isHost && !screenStream ? (
              <MonitorOff className="w-4 h-4" />
            ) : (
              <Share2 className="w-4 h-4" />
            )}
          </motion.button>

          {/* Dev-Only WebRTC Diagnostics Toggle */}
          {isDevDiagnosticsEnabled && (
            <button
              type="button"
              onClick={() => setIsDiagnosticsOpen((prev) => !prev)}
              aria-expanded={isDiagnosticsOpen}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 sm:py-2 rounded-lg sm:rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                isDiagnosticsOpen
                  ? "border-[#22c55e]/50 text-[#22c55e] bg-[#22c55e]/10"
                  : "bg-[#1a2027] border-[#2a3340] text-[#94a3b8] hover:text-[#dde3ed]"
              }`}
              title="Toggle WebRTC Diagnostics (DEV ONLY)"
            >
              <Activity className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden md:inline">Diagnostics</span>
            </button>
          )}

          {/* Leave Room Action */}
          <MotionButton
            variant="danger"
            size="sm"
            onClick={() => openLeaveConfirm()}
            className="px-2.5 sm:px-3 py-1.5"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Leave</span>
          </MotionButton>
        </div>
      </header>

      {/* ================= DEV-ONLY WEBRTC DIAGNOSTICS PANEL ================= */}
      {isDevDiagnosticsEnabled && isDiagnosticsOpen && (
        <section
          aria-label="WebRTC Diagnostics"
          className="w-full sm:w-[420px] max-h-[360px] overflow-y-auto z-30 bg-[#161c23]/95 backdrop-blur-md border border-[#2a3340] rounded-xl p-3 text-xs shadow-2xl space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#2a3340]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-[#dde3ed]">WebRTC Diagnostics</span>
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#242a32] text-[#94a3b8] border border-[#2a3340]">
                DEV ONLY
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!diagnosticsSnapshot}
                onClick={() => void handleCopyDiagnosticsJson()}
                className="h-7 px-2 text-[11px] bg-[#1a2027] border-[#2a3340] text-[#dde3ed] hover:bg-[#242a32]"
              >
                {copiedDiagnostics ? (
                  <>
                    <Check className="w-3 h-3 text-[#22c55e]" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" aria-hidden="true" />
                    <span>Copy JSON</span>
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => setIsDiagnosticsOpen(false)}
                aria-label="Close diagnostics"
                className="h-7 w-7 text-[#94a3b8] hover:text-[#dde3ed] hover:bg-[#242a32]"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>

          {diagnosticsSnapshot ? (
            <>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 p-2 rounded-lg bg-[#1a2027] border border-[#2a3340] font-mono text-[11px]">
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">socketId</span>
                  <span className="text-[#dde3ed] truncate" title={diagnosticsSnapshot.socketId}>
                    {truncateId(diagnosticsSnapshot.socketId)}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">iceMode</span>
                  <span className="text-[#dde3ed]">{diagnosticsSnapshot.iceMode}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">sessionGen</span>
                  <span className="text-[#dde3ed]">{diagnosticsSnapshot.sessionGeneration}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#94a3b8]">joinEpoch</span>
                  <span className="text-[#dde3ed]">{diagnosticsSnapshot.joinEpoch}</span>
                </div>
                <div className="flex justify-between gap-2 col-span-2">
                  <span className="text-[#94a3b8]">reconnectAttempts</span>
                  <span className="text-[#dde3ed]">{diagnosticsSnapshot.reconnectAttempts}</span>
                </div>
              </div>

              {diagnosticsSnapshot.peers.length === 0 ? (
                <p className="text-[#94a3b8] text-[11px] py-2">No active peer connections.</p>
              ) : (
                <div className="space-y-2">
                  {diagnosticsSnapshot.peers.map((peer) => (
                    <div
                      key={peer.remoteSocketId || peer.peerId}
                      className="p-2 rounded-lg bg-[#1a2027] border border-[#2a3340] font-mono text-[11px] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[#dde3ed] font-semibold truncate"
                          title={`peerId: ${peer.peerId} | socket: ${peer.remoteSocketId}`}
                        >
                          {truncateId(peer.peerId)} / {truncateId(peer.remoteSocketId)}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${getCandidatePairBadgeClass(
                            peer.candidatePairType
                          )}`}
                        >
                          {peer.candidatePairType}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px]">
                        <div className="text-[#94a3b8]">
                          sig: <span className="text-[#dde3ed]">{peer.signalingState}</span>
                        </div>
                        <div className="text-[#94a3b8]">
                          ice: <span className="text-[#dde3ed]">{peer.iceConnectionState}</span>
                        </div>
                        <div className="text-[#94a3b8]">
                          conn: <span className="text-[#dde3ed]">{peer.connectionState}</span>
                        </div>
                        <div className="text-[#94a3b8]">
                          tracks:{" "}
                          <span className="text-[#dde3ed]">
                            {peer.localTrackState}/{peer.remoteTrackState}
                          </span>
                        </div>
                        <div className="text-[#94a3b8]">
                          RTT:{" "}
                          <span className="text-[#dde3ed]">
                            {peer.stats.rttMs !== null ? `${Math.round(peer.stats.rttMs)}ms` : "—"}
                          </span>
                        </div>
                        <div className="text-[#94a3b8]">
                          lost: <span className="text-[#dde3ed]">{peer.stats.packetsLost}</span>
                        </div>
                        <div className="text-[#94a3b8]">
                          tx: <span className="text-[#dde3ed]">{peer.stats.packetsSent}</span>
                        </div>
                        <div className="text-[#94a3b8]">
                          rx: <span className="text-[#dde3ed]">{peer.stats.packetsReceived}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="text-[#94a3b8] text-[11px] py-2">No active peer connections.</p>
          )}
        </section>
      )}

      {/* ================= 2. MAIN ACTIVE WORKSPACE ================= */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 sm:gap-4 md:gap-5 items-start">
        {/* ================= PARTICIPANT STAGE (col-span-8) ================= */}
        <section className="lg:col-span-8 flex flex-col gap-3 min-w-0">
          {/* Live Screen Share Stream (Multi-user WebRTC DisplayMedia) */}
          {activeScreenItem && (
            <motion.div
              initial={{ opacity: 0, y: -10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              className="w-full bg-[#0d1217] border border-[#22c55e]/50 rounded-xl sm:rounded-2xl p-2.5 sm:p-3 shadow-2xl relative flex flex-col gap-2 overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 px-2 pt-0.5 text-xs text-[#94a3b8] flex-wrap">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <span className="w-2 h-2 rounded-full bg-[#22c55e] animate-ping shrink-0" />
                  <span className="font-bold text-[#dde3ed] text-xs sm:text-sm truncate">
                    {activeScreenItem.isLocal
                      ? "You are sharing your screen"
                      : `${activeScreenItem.label}'s Screen`}
                  </span>
                  {activeSharers.length > 1 && (
                    <div className="flex items-center gap-1 ml-1">
                      {activeSharers.map((sharer) => (
                        <button
                          key={sharer.key}
                          type="button"
                          onClick={() => setSelectedScreenUserId(sharer.key)}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border transition-colors cursor-pointer ${
                            activeScreenItem.key === sharer.key
                              ? "bg-[#22c55e]/20 border-[#22c55e] text-[#22c55e]"
                              : "bg-[#1a2027] border-[#2a3340] text-[#94a3b8] hover:text-[#dde3ed]"
                          }`}
                        >
                          {sharer.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {activeScreenItem.isLocal ? (
                  <button
                    onClick={handleToggleScreenShare}
                    className="px-2.5 py-1 rounded-lg bg-[#ef4444]/20 hover:bg-[#ef4444]/30 text-[#ef4444] font-semibold transition-colors cursor-pointer text-xs"
                  >
                    Stop Sharing
                  </button>
                ) : isHost ? (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await socketService.setScreenShare(currentRoom?.id || room.id, false, activeScreenItem.userId);
                        toast.success(`Stopped ${activeScreenItem.label}'s screen share.`);
                      } catch (err: any) {
                        toast.error(err?.message || "Failed to stop screen share.");
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#ef4444]/20 hover:bg-[#ef4444]/30 text-[#ef4444] font-semibold transition-colors cursor-pointer text-xs flex items-center gap-1"
                  >
                    <MonitorOff className="w-3.5 h-3.5" />
                    Stop Share
                  </button>
                ) : null}
              </div>
              <div className="relative rounded-lg sm:rounded-xl overflow-hidden bg-black aspect-video max-h-[460px] flex items-center justify-center border border-[#2a3340]">
                <video
                  key={activeScreenItem.key}
                  ref={(el) => {
                    if (activeScreenItem.isLocal) {
                      (screenVideoRef as any).current = el;
                    } else {
                      (remoteScreenVideoRef as any).current = el;
                    }
                    if (el && activeScreenItem.stream && el.srcObject !== activeScreenItem.stream) {
                      el.srcObject = activeScreenItem.stream;
                      el.play().catch(() => {});
                    }
                  }}
                  autoPlay
                  playsInline
                  muted={activeScreenItem.isLocal}
                  className="w-full h-full object-contain"
                />
              </div>
            </motion.div>
          )}

          {/* Host Moderation Controls Bar */}
          {isHost && (
            <div className="w-full bg-[#161c23] border border-[#22c55e]/30 rounded-xl p-2.5 sm:p-3 flex items-center justify-between gap-3 shadow-md">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#22c55e]" />
                <span className="text-xs font-bold text-[#dde3ed]">Host Controls</span>
                <span className="text-[11px] text-[#94a3b8] hidden sm:inline">• Manage conversation flow and participant access</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isScreenPolicyPending}
                  onClick={async () => {
                    const activeRoomId = currentRoom?.id || room.id;
                    const nextAllowed = !screenShareAllowed;
                    setIsScreenPolicyPending(true);
                    try {
                      const ack = await socketService.setScreenSharePolicy(activeRoomId, nextAllowed);
                      setScreenShareAllowed(Boolean(ack?.allowed ?? nextAllowed));
                      toast.success(
                        nextAllowed
                          ? "Participants can share their screen."
                          : "Screen sharing disabled for participants."
                      );
                    } catch (err: any) {
                      toast.error(err?.message || "Failed to update screen share policy.");
                    } finally {
                      setIsScreenPolicyPending(false);
                    }
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                    !screenShareAllowed
                      ? "bg-[#ef4444]/20 border-[#ef4444] text-[#ef4444]"
                      : "bg-[#242a32] border-[#2a3340] text-[#94a3b8] hover:text-[#dde3ed]"
                  }`}
                >
                  {isScreenPolicyPending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : screenShareAllowed ? (
                    <Monitor className="w-3.5 h-3.5" />
                  ) : (
                    <MonitorOff className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {screenShareAllowed ? "Screen Share On" : "Screen Share Off"}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isLockPending}
                  onClick={async () => {
                    const activeRoomId = currentRoom?.id || room.id;
                    const nextLocked = !isLocked;
                    setIsLockPending(true);
                    try {
                      const ack = await socketService.lockRoom(activeRoomId, nextLocked);
                      const committedLocked = Boolean(ack?.isLocked ?? nextLocked);
                      setIsLocked(committedLocked);
                      toast.success(
                        committedLocked
                          ? "Room locked. New learners cannot join."
                          : "Room unlocked."
                      );
                    } catch (err: any) {
                      toast.error(err?.message || "Failed to update room lock.");
                    } finally {
                      setIsLockPending(false);
                    }
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                    isLocked
                      ? "bg-[#ef4444]/20 border-[#ef4444] text-[#ef4444]"
                      : "bg-[#242a32] border-[#2a3340] text-[#94a3b8] hover:text-[#dde3ed]"
                  }`}
                >
                  {isLockPending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isLockPending ? "Updating..." : isLocked ? "Room Locked" : "Lock Room"}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Compact Participants Matrix */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3.5 w-full">
            {participantsList.map((p) => {
              const isCurrentUser = p.id === user?.id;
              const isSpeakingNow =
                (isCurrentUser && !isMuted && isSpeaking) ||
                Boolean(p.isSpeaking) ||
                Boolean(speakingMap?.[p.id]);
              const speakerActive = isSpeakingNow && !p.isMuted;

              return (
                <motion.div
                  key={p.id}
                  layout="position"
                  className={`relative rounded-xl sm:rounded-2xl p-3 sm:p-3.5 shadow-lg flex flex-col justify-between min-h-[145px] sm:min-h-[155px] transition-colors border ${
                    speakerActive
                      ? "bg-[#1a2027] border-[#22c55e] shadow-[0_0_20px_rgba(34,197,94,0.18)]"
                      : "bg-[#161c23] border-[#2a3340]/80"
                  }`}
                >
                  {/* Speaking Radial Glow */}
                  {speakerActive && (
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="absolute inset-0 bg-gradient-to-br from-[#22c55e]/12 via-transparent to-transparent pointer-events-none rounded-xl sm:rounded-2xl"
                    />
                  )}

                  {/* Tile Top Header */}
                  <div className="relative z-10 flex items-center justify-between w-full">
                    <div className="flex items-center gap-1.5">
                      {p.isHost && (
                        <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#242a32] text-[#22c55e] font-bold text-[10px] border border-[#2a3340]">
                          <Sparkles className="w-2.5 h-2.5 text-[#22c55e]" />
                          HOST
                        </span>
                      )}
                      {isCurrentUser && (
                        <span className="px-1.5 py-0.5 rounded-md bg-[#22c55e]/20 text-[#22c55e] font-bold text-[10px] border border-[#22c55e]/30">
                          YOU
                        </span>
                      )}
                      {/* Host Moderation Quick Buttons */}
                      {isHost && !isCurrentUser && !p.isHost && (
                        <div className="flex items-center gap-1 ml-1.5">
                          <button
                            type="button"
                            disabled={isModerationPending}
                            onClick={async (e) => {
                              e.stopPropagation();
                              setIsModerationPending(true);
                              try {
                                await socketService.muteUser(
                                  currentRoom?.id || room.id,
                                  p.id
                                );
                                toast.success(`Muted ${p.name}.`);
                              } catch (err: any) {
                                toast.error(
                                  err?.message || `Failed to mute ${p.name}.`
                                );
                              } finally {
                                setIsModerationPending(false);
                              }
                            }}
                            title="Mute Participant"
                            className="p-1 rounded bg-[#242a32] hover:bg-[#ef4444]/20 text-[#94a3b8] hover:text-[#ef4444] transition-colors border border-[#2a3340] disabled:opacity-50"
                          >
                            <MicOff className="w-3 h-3" />
                          </button>
                          {pendingKickUserId === p.id ? (
                            <div
                              className="flex items-center gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={isModerationPending}
                                onClick={async () => {
                                  setIsModerationPending(true);
                                  try {
                                    await socketService.kickUser(
                                      currentRoom?.id || room.id,
                                      p.id
                                    );
                                    setPendingKickUserId(null);
                                    toast.success(`Removed ${p.name} from the room.`);
                                  } catch (err: any) {
                                    toast.error(
                                      err?.message || `Failed to kick ${p.name}.`
                                    );
                                  } finally {
                                    setIsModerationPending(false);
                                  }
                                }}
                                className="px-1.5 py-0.5 rounded bg-[#ef4444] text-white text-[10px] font-bold hover:bg-[#dc2626] transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                disabled={isModerationPending}
                                onClick={() => setPendingKickUserId(null)}
                                className="px-1.5 py-0.5 rounded bg-[#242a32] text-[#94a3b8] text-[10px] font-semibold hover:text-[#dde3ed] border border-[#2a3340] transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isModerationPending}
                              onClick={(e) => {
                                e.stopPropagation();
                                setPendingKickUserId(p.id);
                              }}
                              title="Kick Participant"
                              className="p-1 rounded bg-[#242a32] hover:bg-[#ef4444]/20 text-[#94a3b8] hover:text-[#ef4444] transition-colors border border-[#2a3340] disabled:opacity-50"
                            >
                              <UserX className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {(p.isScreenSharing || (isCurrentUser && Boolean(screenStream)) || Boolean(remoteScreenStreams?.[p.id])) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedScreenUserId(isCurrentUser ? "local" : p.id);
                          }}
                          title={isCurrentUser ? "View your screen share" : `View ${p.name}'s screen`}
                          className="flex items-center gap-1 bg-[#22c55e]/15 hover:bg-[#22c55e]/25 px-1.5 py-0.5 rounded-md border border-[#22c55e]/50 text-[#22c55e] text-[9px] font-bold uppercase cursor-pointer transition-colors"
                        >
                          <Monitor className="w-2.5 h-2.5" />
                          <span>Screen</span>
                        </button>
                      )}
                      {isHost && !isCurrentUser && (p.isScreenSharing || Boolean(remoteScreenStreams?.[p.id])) && (
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await socketService.setScreenShare(currentRoom?.id || room.id, false, p.id);
                              toast.success(`Stopped ${p.name}'s screen share.`);
                            } catch (err: any) {
                              toast.error(err?.message || "Failed to stop screen share.");
                            }
                          }}
                          title={`Stop ${p.name}'s screen share`}
                          className="p-1 rounded bg-[#242a32] hover:bg-[#ef4444]/20 text-[#94a3b8] hover:text-[#ef4444] transition-colors border border-[#2a3340] cursor-pointer"
                        >
                          <MonitorOff className="w-2.5 h-2.5" />
                        </button>
                      )}
                      {p.isMuted && !speakerActive && (
                        <div className="flex items-center gap-1 bg-[#090f15]/80 px-1.5 py-0.5 rounded-md border border-[#2a3340]">
                          <MicOff className="w-2.5 h-2.5 text-[#ef4444]" />
                          <span className="text-[#ef4444] font-medium text-[9px] uppercase">
                            Muted
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Compact Tile Center Avatar & Identity */}
                  <div className="relative z-10 flex items-center gap-3 my-2">
                    <div className="relative flex items-center justify-center shrink-0">
                      {speakerActive && <SpeakingRipple size={60} isActive={true} />}

                      <div
                        className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-full p-0.5 transition-all ${
                          speakerActive
                            ? "bg-gradient-to-tr from-[#22c55e] to-[#4be277] shadow-[0_0_14px_rgba(34,197,94,0.45)] scale-105"
                            : "bg-[#242a32]"
                        }`}
                      >
                        <img
                          src={
                            p.avatarUrl ||
                            "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80"
                          }
                          alt={p.name}
                          className="w-full h-full object-cover rounded-full"
                        />
                      </div>

                      {/* Floating Mic status marker */}
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 sm:w-5 sm:h-5 rounded-full flex items-center justify-center shadow-md border border-[#161c23] ${
                          p.isMuted ? "bg-[#ef4444] text-white" : "bg-[#22c55e] text-[#003915]"
                        }`}
                      >
                        {p.isMuted ? <MicOff className="w-2.5 h-2.5" /> : <Mic className="w-2.5 h-2.5" />}
                      </span>
                    </div>

                    <div className="flex flex-col min-w-0">
                      <span className="font-bold text-xs sm:text-sm text-[#dde3ed] truncate">
                        {p.name}
                      </span>
                      <span className="text-[10px] sm:text-xs text-[#94a3b8] truncate">
                        {p.location || "Global"} • {p.learningLanguage || room.language} (
                        {p.cefrPortfolio?.[room.language] || "Learner"})
                      </span>
                    </div>
                  </div>

                  {/* Tile Bottom Waveform / Status */}
                  <div className="relative z-10 w-full flex items-center justify-between pt-1.5 border-t border-[#2a3340]/60">
                    <span className="text-[10px] text-[#94a3b8] font-mono">
                      Native: {p.nativeLanguage || "English"}
                    </span>

                    {speakerActive && (
                      <TacticalEqualizer isActive={true} barCount={4} size="sm" />
                    )}
                  </div>
                </motion.div>
              );
            })}

            {/* Compact Empty Slots */}
            {Array.from({ length: Math.max(0, maxSlots - participantsList.length) }).map(
              (_, index) => (
                <div
                  key={`stage-empty-${index}`}
                  className="rounded-xl sm:rounded-2xl p-3 sm:p-4 border border-dashed border-[#2a3340] bg-[#161c23]/35 flex items-center justify-between gap-3 min-h-[145px] sm:min-h-[155px]"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#1a2027] border border-[#2a3340] flex items-center justify-center text-[#94a3b8] shrink-0">
                      <span className="material-symbols-outlined text-lg opacity-60">person_add</span>
                    </div>
                    <div>
                      <span className="font-semibold text-xs sm:text-sm text-[#dde3ed] block">
                        Empty Seat
                      </span>
                      <span className="text-[10px] sm:text-xs text-[#94a3b8] block">
                        Open for learners
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => handleCopyInvite(index)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#242a32] hover:bg-[#2f353d] text-[11px] font-semibold text-[#dde3ed] border border-[#2a3340] transition-colors cursor-pointer shrink-0"
                  >
                    {copiedSeatIndex === index ? (
                      <>
                        <Check className="w-3 h-3 text-[#22c55e]" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-[#22c55e]" />
                        <span>Invite</span>
                      </>
                    )}
                  </button>
                </div>
              )
            )}
          </div>
        </section>

        {/* ================= 3. FIXED BACKCHANNEL MESSENGER (col-span-4) ================= */}
        <aside className="lg:col-span-4 bg-[#161c23] border border-[#2a3340] rounded-xl sm:rounded-2xl p-3 sm:p-4 flex flex-col justify-between shadow-2xl md:sticky md:top-20 md:h-[calc(100vh-6rem)] md:max-h-[750px] min-h-[480px]">
          {/* Header (Clean, extra descriptions removed) */}
          <div className="flex items-center justify-between pb-2.5 border-b border-[#2a3340]">
            <span className="font-bold text-xs sm:text-sm text-[#dde3ed] flex items-center gap-1.5">
              <MessageSquare className="w-4 h-4 text-[#22c55e]" />
              Room Backchannel
            </span>
            <span className="text-[10px] sm:text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#242a32] text-[#22c55e]">
              {messages.length} messages
            </span>
          </div>

          {/* Quick Floating Reaction Bar */}
          <div className="flex items-center justify-between py-2 border-b border-[#2a3340]/60 gap-1 overflow-x-auto">
            {["🎯", "👏", "❤️", "😂", "🔥", "💡"].map((emoji) => (
              <motion.button
                key={emoji}
                whileHover={{ scale: 1.2 }}
                whileTap={{ scale: 0.9 }}
                onClick={() => handleTriggerReaction(emoji)}
                className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-[#1a2027] hover:bg-[#242a32] transition-colors text-sm sm:text-base flex items-center justify-center border border-[#2a3340] cursor-pointer"
                title={`Send ${emoji}`}
              >
                {emoji}
              </motion.button>
            ))}
          </div>

          {/* Messages Stream with Individual Message Reactions */}
          <div className="flex-1 overflow-y-auto py-2.5 space-y-2.5 pr-1">
            {messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-center p-4 gap-2.5 text-[#94a3b8]">
                <div className="w-10 h-10 rounded-full bg-[#1a2027] border border-[#2a3340] flex items-center justify-center text-[#22c55e]">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <span className="font-bold text-xs sm:text-sm text-[#dde3ed] block">
                    Backchannel Ready
                  </span>
                  <span className="text-[11px]">Send vocabulary, phrases, or quick icebreakers</span>
                </div>
                <div className="flex flex-wrap gap-1.5 justify-center mt-1">
                  {["Hello everyone! 👋", "Can everyone hear me? 🎙️", "Ready to practice! 🚀"].map(
                    (starter) => (
                      <button
                        key={starter}
                        onClick={() => sendMessage(starter)}
                        className="px-2 py-0.5 rounded-md bg-[#242a32] hover:bg-[#2f353d] text-[#dde3ed] text-[10px] sm:text-xs border border-[#2a3340] transition-colors cursor-pointer"
                      >
                        {starter}
                      </button>
                    )
                  )}
                </div>
              </div>
            ) : (
              <AnimatePresence initial={false}>
                {messages.map((msg) => {
                  const isSenderHost =
                    msg.sender?.id === (currentRoom?.host?.id || room.host.id) ||
                    msg.sender?.name === (currentRoom?.host?.name || room.host.name);

                  const reactionData = getReactionCounts(msg.reactions);

                  return (
                    <motion.div
                      key={msg.id}
                      initial={{ opacity: 0, y: 8, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={{ type: "spring", stiffness: 450, damping: 25 }}
                      className={`group/msg relative p-2.5 rounded-xl flex gap-2.5 text-xs border transition-colors ${
                        msg.isHighlighted
                          ? "bg-[#22c55e]/10 border-[#22c55e]/40 text-[#dde3ed]"
                          : isSenderHost
                          ? "bg-[#1a2027] border-[#2a3340] text-[#dde3ed]"
                          : "bg-[#1a2027]/70 border-[#2a3340]/60 text-[#dde3ed]"
                      }`}
                    >
                      {/* Avatar */}
                      <div className="shrink-0 pt-0.5">
                        {msg.sender?.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={msg.sender.avatarUrl}
                            alt={msg.sender.name || "User"}
                            className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover border border-[#2a3340]"
                          />
                        ) : (
                          <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#242a32] border border-[#2a3340] flex items-center justify-center font-bold text-xs text-[#22c55e]">
                            {msg.sender?.name ? msg.sender.name.charAt(0).toUpperCase() : "?"}
                          </div>
                        )}
                      </div>

                      {/* Message Content Body */}
                      <div className="flex-1 min-w-0 flex flex-col gap-1">
                        {/* Header */}
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`font-semibold text-xs truncate ${
                                isSenderHost ? "text-[#22c55e]" : "text-[#dde3ed]"
                              }`}
                            >
                              {msg.sender?.name || "Learner"}
                            </span>
                            {isSenderHost && (
                              <span className="text-[8px] uppercase px-1 py-0.2 rounded bg-[#242a32] text-[#22c55e] border border-[#2a3340] font-bold shrink-0">
                                Host
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[9px] text-[#94a3b8] font-mono">
                              {(() => {
                                const parsed = new Date(msg.createdAt);
                                return Number.isNaN(parsed.getTime())
                                  ? msg.createdAt
                                  : parsed.toLocaleTimeString([], {
                                      hour: "numeric",
                                      minute: "2-digit",
                                    });
                              })()}
                            </span>
                          </div>
                        </div>

                        {/* Hover Quick Reaction Toolbar (Discord-style) */}
                        <div className="absolute right-2 -top-2.5 hidden group-hover/msg:flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-[#12171e] border border-[#2a3340] shadow-xl z-20">
                          {AVAILABLE_REACTIONS.slice(0, 5).map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => reactToMessage(msg.id, emoji)}
                              className="w-5 h-5 flex items-center justify-center rounded hover:bg-[#242a32] text-xs transition-transform hover:scale-125 cursor-pointer"
                              title={`React with ${emoji}`}
                            >
                              {emoji}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setActiveMessagePicker(
                                activeMessagePicker === msg.id ? null : msg.id
                              )
                            }
                            className="p-0.5 rounded hover:bg-[#242a32] text-[#94a3b8] hover:text-[#22c55e] transition-colors cursor-pointer"
                            title="More reactions"
                          >
                            <Smile className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Text Message */}
                        {msg.content && (
                          <p className="text-xs leading-relaxed break-words font-sans text-[#c0c7d4] whitespace-pre-wrap">
                            {msg.content}
                          </p>
                        )}

                        {/* Inline Image Attachment Thumbnail */}
                        {msg.mediaUrl && (
                          <div className="mt-1">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={msg.mediaUrl}
                              alt="Attachment preview"
                              onClick={() => setActiveLightboxImage(msg.mediaUrl!)}
                              className="max-h-56 max-w-full rounded-xl object-cover cursor-pointer border border-[#2a3340] hover:border-[#22c55e] transition-all shadow-md hover:scale-[1.01]"
                            />
                          </div>
                        )}

                        {/* Floating Emoji Picker Popover */}
                        {activeMessagePicker === msg.id && (
                          <div className="flex items-center gap-1 bg-[#12171e] p-1.5 rounded-lg border border-[#2a3340] shadow-xl mt-1 w-fit z-30">
                            {AVAILABLE_REACTIONS.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => {
                                  reactToMessage(msg.id, emoji);
                                  setActiveMessagePicker(null);
                                }}
                                className="w-6 h-6 flex items-center justify-center rounded hover:bg-[#242a32] text-sm hover:scale-125 transition-transform cursor-pointer"
                                title={`React with ${emoji}`}
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Display Active Reaction Pill Badges */}
                        {reactionData.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap pt-0.5 mt-0.5">
                            {reactionData.map((r) => {
                              const isUserReacted = r.users.includes(user?.id || "");
                              return (
                                <button
                                  key={r.emoji}
                                  type="button"
                                  onClick={() => reactToMessage(msg.id, r.emoji)}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ${
                                    isUserReacted
                                      ? "bg-[#22c55e]/20 border-[#22c55e] text-[#22c55e] shadow-sm font-bold hover:bg-[#22c55e]/30"
                                      : "bg-[#242a32] border-[#2a3340] text-[#dde3ed] hover:border-[#94a3b8]/50 hover:bg-[#2c333e]"
                                  }`}
                                  title={
                                    isUserReacted
                                      ? `You reacted with ${r.emoji} (click to remove)`
                                      : `Click to react with ${r.emoji}`
                                  }
                                >
                                  <span className="text-xs">{r.emoji}</span>
                                  <span className="font-mono">{r.count}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Chat Input & Media Attachment Controls */}
          <form onSubmit={handleSendMessage} className="pt-2.5 border-t border-[#2a3340] relative">
            {/* Pending Attachment Preview Chip */}
            {pendingFile && (
              <div className="mb-2 p-1.5 rounded-lg bg-[#242a32] border border-[#2a3340] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {pendingFilePreview && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={pendingFilePreview}
                      alt="Preview"
                      className="w-9 h-9 rounded-md object-cover border border-[#2a3340] shrink-0"
                    />
                  )}
                  <div className="flex flex-col min-w-0">
                    <span className="text-[11px] font-medium text-[#dde3ed] truncate max-w-[180px]">
                      {pendingFile.name}
                    </span>
                    <span className="text-[9px] text-[#94a3b8]">
                      {(pendingFile.size / 1024).toFixed(1)} KB
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClearPendingFile}
                  disabled={isUploading}
                  className="p-1 rounded-md hover:bg-[#1a2027] text-[#94a3b8] hover:text-red-400 transition-colors cursor-pointer"
                  title="Remove image"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Hidden File Input */}
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelect}
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
            />

            <div className="relative flex items-center">
              {/* Paperclip Button */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading}
                className="absolute left-2 p-1 rounded-md text-[#94a3b8] hover:text-[#22c55e] hover:bg-[#242a32] transition-colors cursor-pointer disabled:opacity-40"
                title="Attach image (PNG, JPEG, WebP, GIF)"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={isUploading}
                placeholder={isUploading ? "Uploading attachment..." : "Type a message or press Enter..."}
                className="w-full bg-[#1a2027] text-[#dde3ed] placeholder:text-[#94a3b8] text-xs sm:text-sm pl-9 pr-10 py-2 rounded-lg sm:rounded-xl border border-[#2a3340] focus:outline-none focus:border-[#22c55e] focus:ring-1 focus:ring-[#22c55e] transition-all disabled:opacity-50"
              />

              <motion.button
                whileHover={{ scale: 1.1 }}
                whileTap={{ scale: 0.9 }}
                type="submit"
                disabled={(!inputText.trim() && !pendingFile) || isUploading}
                className="absolute right-1.5 p-1.5 rounded-lg bg-[#22c55e] text-[#003915] hover:bg-[#4be277] disabled:opacity-40 disabled:hover:bg-[#22c55e] transition-colors cursor-pointer flex items-center justify-center"
              >
                {isUploading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
              </motion.button>
            </div>
          </form>
        </aside>
      </div>

      {/* High-Resolution Interactive Image Lightbox Modal */}
      <ImageLightbox
        imageUrl={activeLightboxImage}
        onClose={() => setActiveLightboxImage(null)}
      />
    </div>
  );
}

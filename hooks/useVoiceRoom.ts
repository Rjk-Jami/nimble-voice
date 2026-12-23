"use client";

import { useEffect, useState, useCallback } from "react";
import { useRoomStore, useVoiceStore, useLobbyStore } from "@/stores";
import { VoiceRoom } from "@/types";
import { useWebRTC } from "./useWebRTC";
import { webrtcMeshManager } from "@/lib/webrtc";
import { apiClient } from "@/lib/axios";
import { API_PATHS } from "@/constants";


export function useVoiceRoom(room: VoiceRoom | null) {
  const currentRoom = useRoomStore((s) => s.currentRoom) || room;
  const leaveRoom = useRoomStore((s) => s.leaveRoom);

  // Initialize WebRTC peer mesh and Socket.io signaling
  const {
    localStream,
    remotePeers,
    remoteScreenStream,
    remoteScreenStreams,
    isSocketConnected,
    connectionStatus,
    mediaError,
    isRetryingMic,
    retryMicrophone,
    audioPlaybackBlocked,
    iceDiagnostic,
    isRetryingIce,
    retryIceLookup,
    dismissIceDiagnostic,
    getDiagnosticsSnapshot,
    resumeRemoteAudio,
    shareScreen,
    switchAudioInput,
  } = useWebRTC(currentRoom?.id);

  const {
    isMuted,
    isDeafened,
    isScreenSharing,
    handRaised,
    networkLatency,
    speakingMap,
    audioLevels,
    toggleMute,
    toggleDeafen,
    toggleScreenShare,
    setScreenSharing,
    toggleHandRaised,
    resetVoiceState,
  } = useVoiceStore();

  // Synchronized active room duration based on room's creation timestamp
  const calculateElapsedSeconds = useCallback(() => {
    if (!currentRoom?.startedAt) return (currentRoom?.activeSinceMinutes || 0) * 60;
    const startedMs = new Date(currentRoom.startedAt).getTime();
    if (isNaN(startedMs)) return (currentRoom?.activeSinceMinutes || 0) * 60;
    return Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
  }, [currentRoom?.startedAt, currentRoom?.activeSinceMinutes]);

  const [callDurationSeconds, setCallDurationSeconds] = useState<number>(calculateElapsedSeconds);

  // Live in-call timer ticking every second
  useEffect(() => {
    setCallDurationSeconds(calculateElapsedSeconds());

    const timer = setInterval(() => {
      setCallDurationSeconds(calculateElapsedSeconds());
    }, 1000);

    return () => clearInterval(timer);
  }, [calculateElapsedSeconds]);

  // Format call timer into mm:ss or hh:mm:ss
  const formatDuration = useCallback((seconds: number) => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (hrs > 0) {
      return `${hrs.toString().padStart(2, "0")}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
    }
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }, []);

  const handleLeave = useCallback(async () => {
    const leavingRoomId = currentRoom?.id;
    const isLastParticipant =
      (currentRoom?.participants?.length ?? currentRoom?.currentSlots ?? 1) <= 1;
    if (leavingRoomId && isLastParticipant) {
      useLobbyStore.getState().applyRoomDeleted(leavingRoomId);
    }
    await Promise.resolve(webrtcMeshManager.destroy());
    resetVoiceState();
    leaveRoom();
    if (leavingRoomId) {
      try {
        const res = await apiClient.post(API_PATHS.ROOMS.LEAVE(leavingRoomId));
        const remaining =
          res?.data?.data?.remainingSlots ?? res?.data?.remainingSlots;
        if (remaining === 0) {
          useLobbyStore.getState().applyRoomDeleted(leavingRoomId);
        }
      } catch (err) {
        console.warn("Backend leave notice:", err);
      }
    }
}, [currentRoom?.id, currentRoom?.participants?.length, currentRoom?.currentSlots, resetVoiceState, leaveRoom]);


return {
  room: currentRoom,
  isMuted,
  isDeafened,
  isScreenSharing,
  handRaised,
  networkLatency,
  speakingMap,
  audioLevels,
  formattedDuration: formatDuration(callDurationSeconds),
  toggleMute,
  toggleDeafen,
  toggleScreenShare,
  setScreenSharing,
  toggleHandRaised,
  localStream,
  remotePeers,
  remoteScreenStream,
  remoteScreenStreams,
  isSocketConnected,
  connectionStatus,
  mediaError,
  isRetryingMic,
  retryMicrophone,
  audioPlaybackBlocked,
  iceDiagnostic,
  isRetryingIce,
  retryIceLookup,
  dismissIceDiagnostic,
  getDiagnosticsSnapshot,
  resumeRemoteAudio,
  shareScreen,
  switchAudioInput,
  leaveRoom: handleLeave,
};
}

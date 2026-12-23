"use client";

import { Language, RoomStatus } from "@/enums";
import { API_PATHS } from "@/lib/apiPaths";
import { apiClient } from "@/lib/axios";
import { normalizeParticipant, normalizeRoom } from "@/lib/normalize";
import { CreateRoomInput } from "@/schemas";
import { useAuthStore, useLobbyStore, useRoomStore } from "@/stores";
import { ensureGuestToken, getStoredAuthToken } from "@/stores/useAuthStore";
import { VoiceRoom } from "@/types";
import { useEffect, useMemo } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { socketService } from "@/lib/socket";
import type {
  PresenceDTO,
  RoomDeletedDTO,
  RoomLobbyUpdateDTO,
  RoomSettingsUpdatedDTO,
  RoomSummaryDTO,
  ServerEventEnvelope,
  VoiceSpeakingChangedDTO,
} from "@/types/socket";

export function useRooms() {
  const roomsById = useLobbyStore((s) => s.roomsById);
  const onlineCount = useLobbyStore((s) => s.onlineCount);
  const searchQuery = useLobbyStore((s) => s.searchQuery);
  const selectedLanguage = useLobbyStore((s) => s.selectedLanguage);
  const activeFilter = useLobbyStore((s) => s.activeFilter);

  const mergeServerRooms = useLobbyStore((s) => s.mergeServerRooms);
  const applyRoomCreated = useLobbyStore((s) => s.applyRoomCreated);
  const applyRoomUpdated = useLobbyStore((s) => s.applyRoomUpdated);
  const applyRoomDeleted = useLobbyStore((s) => s.applyRoomDeleted);
  const setOnlineCount = useLobbyStore((s) => s.setOnlineCount);
  const setSearchQuery = useLobbyStore((s) => s.setSearchQuery);
  const setSelectedLanguage = useLobbyStore((s) => s.setSelectedLanguage);
  const setActiveFilter = useLobbyStore((s) => s.setActiveFilter);

  const user = useAuthStore((s) => s.user);
  const joinRoomInStore = useRoomStore((s) => s.joinRoom);
  const setCurrentRoom = useRoomStore((s) => s.setCurrentRoom);

  // 1. SWR Cold Bootstrap & Reconnect Revalidation (Zero Polling)
  const { data: serverResponse, mutate } = useSWR<any>(API_PATHS.ROOMS.LIST, {
    refreshInterval: 0,
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
  });

  // Extract raw rooms array from backend { rooms: [...], pagination: {...} } or array
  const serverRooms = useMemo<VoiceRoom[] | null>(() => {
    if (!serverResponse) return null;
    const rawList = Array.isArray(serverResponse)
      ? serverResponse
      : Array.isArray(serverResponse?.rooms)
        ? serverResponse.rooms
        : null;
    return rawList ? rawList.map(normalizeRoom) : null;
  }, [serverResponse]);

  // Merge server rooms monotonically without clobbering active updates or resurrecting deleted rooms
  useEffect(() => {
    if (serverRooms && Array.isArray(serverRooms)) {
      mergeServerRooms(serverRooms);
    }
  }, [serverRooms, mergeServerRooms]);

  // 2. Real-time Socket.IO global presence and lobby room state updates
  useEffect(() => {
    let active = true;

    const connectAndSubscribe = async () => {
      const token =
        getStoredAuthToken() ||
        (await ensureGuestToken({
          name: useAuthStore.getState().user?.name || "Guest Learner",
          nativeLanguage: useAuthStore.getState().user?.nativeLanguage || "English",
          learningLanguage: useAuthStore.getState().user?.learningLanguage || "Spanish",
        }));
      if (!active || !token) return;
      socketService.connect();
      socketService.joinLobby().catch(() => { });
    };

    void connectAndSubscribe();

    const handlePresence = (payload: PresenceDTO) => {
      if (payload && typeof payload.onlineCount === "number") {
        setOnlineCount(payload.onlineCount);
      }
    };

    const handleRoomCreated = (
      payload: RoomSummaryDTO,
      env?: ServerEventEnvelope<RoomSummaryDTO, "lobby.room_created">
    ) => {
      if (!payload?.id) return;
      applyRoomCreated(normalizeRoom(payload), env?.version);
    };

    const handleRoomUpdated = (
      payload: RoomLobbyUpdateDTO,
      env?: ServerEventEnvelope<RoomLobbyUpdateDTO, "lobby.room_updated">
    ) => {
      if (!payload?.roomId) return;
      const updates: Partial<VoiceRoom> = {};
      if (typeof payload.currentSlots === "number") {
        updates.currentSlots = payload.currentSlots;
      }
      if (typeof payload.maxSlots === "number" && payload.maxSlots > 0) {
        updates.maxSlots = payload.maxSlots;
      }
      if (typeof payload.isLocked === "boolean") {
        (updates as VoiceRoom & { isLocked?: boolean }).isLocked = payload.isLocked;
      }
      if (typeof payload.hasFreeSeats === "boolean") {
        updates.hasFreeSeats = payload.isLocked ? false : payload.hasFreeSeats;
      } else if (typeof payload.isLocked === "boolean" && payload.isLocked) {
        updates.hasFreeSeats = false;
      }
      if (typeof payload.status === "string" && payload.status.length > 0) {
        updates.status = payload.status as RoomStatus;
      }
      applyRoomUpdated(payload.roomId, updates, env?.version);
    };

    const handleRoomDeleted = (
      payload: RoomDeletedDTO,
      env?: ServerEventEnvelope<RoomDeletedDTO, "lobby.room_deleted">
    ) => {
      if (!payload?.roomId) return;
      applyRoomDeleted(payload.roomId, env?.version);
    };

    const handleRoomSettingsUpdated = (
      payload: RoomSettingsUpdatedDTO,
      env?: ServerEventEnvelope<RoomSettingsUpdatedDTO, "room.settings_updated">
    ) => {
      if (!payload?.roomId) return;
      const updates: Partial<VoiceRoom> = {};
      if (typeof payload.title === "string") updates.title = payload.title;
      if (typeof payload.topic === "string") updates.topic = payload.topic;
      if (typeof payload.status === "string") {
        updates.status = payload.status as RoomStatus;
      }
      if (typeof payload.maxSlots === "number" && payload.maxSlots > 0) {
        updates.maxSlots = payload.maxSlots;
      }
      if (typeof payload.hasFreeSeats === "boolean") {
        updates.hasFreeSeats = payload.hasFreeSeats;
      }
      applyRoomUpdated(payload.roomId, updates, env?.version);
      useRoomStore.getState().updateRoomSettings(payload.roomId, updates);
    };

    const handleSpeakingChanged = (payload: VoiceSpeakingChangedDTO) => {
      if (!payload?.roomId || !payload?.userId) return;
      const room = useLobbyStore.getState().roomsById[payload.roomId];
      if (room && room.participants) {
        const updatedParticipants = room.participants.map((p) =>
          p.id === payload.userId ? { ...p, isSpeaking: payload.isSpeaking } : p
        );
        applyRoomUpdated(payload.roomId, { participants: updatedParticipants });
      }
    };

    const unsubs: Array<() => void> = [
      socketService.onEvent("presence.snapshot", handlePresence),
      socketService.onEvent("presence.updated", handlePresence),
      socketService.onEvent("lobby.room_created", handleRoomCreated),
      socketService.onEvent("lobby.room_updated", handleRoomUpdated),
      socketService.onEvent("lobby.room_deleted", handleRoomDeleted),
      socketService.onEvent("room.settings_updated", handleRoomSettingsUpdated),
      socketService.onEvent("voice.speaking_changed", handleSpeakingChanged),
    ];

    return () => {
      active = false;
      unsubs.forEach((unsub) => unsub());
      socketService.leaveLobby().catch(() => { });
    };
  }, [
    setOnlineCount,
    applyRoomCreated,
    applyRoomUpdated,
    applyRoomDeleted,
  ]);

  // Guaranteed flat array of VoiceRoom items derived from normalized roomsById
  const roomsList = useMemo<VoiceRoom[]>(() => {
    return Object.values(roomsById);
  }, [roomsById]);

  // Filter computation
  const filteredRooms = useMemo(() => {
    return roomsList.filter((room) => {
      // Language filter
      if (selectedLanguage !== Language.ALL && room.language !== selectedLanguage) {
        return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const matchesTitle = room.title.toLowerCase().includes(query);
        const matchesLang = room.language.toLowerCase().includes(query);
        const matchesTag = room.tags.some((t) => t.toLowerCase().includes(query));
        const matchesHost = room.host.name.toLowerCase().includes(query);
        if (!matchesTitle && !matchesLang && !matchesTag && !matchesHost) {
          return false;
        }
      }

      // Filter pills
      if (activeFilter === "free-seats" && !room.hasFreeSeats) return false;
      if (activeFilter === "beginner" && !room.isBeginnerFriendly) return false;
      if (activeFilter === "native" && !room.hasNativeSpeaker) return false;

      return true;
    });
  }, [roomsList, selectedLanguage, searchQuery, activeFilter]);

  // Derived live stats for backward compatibility with LobbyView
  const liveStats = useMemo(() => {
    const uniqueLanguages = new Set<string>();
    roomsList.forEach((r) => {
      if (r.language) uniqueLanguages.add(r.language);
    });
    return {
      onlineCount: onlineCount ?? 0,
      activeRoomsCount: roomsList.length,
      liveLanguagesCount: uniqueLanguages.size,
    };
  }, [onlineCount, roomsList]);

  // Helper to ensure guest JWT exists before calling protected endpoints (deduped via useAuthStore)
  const ensureAuthToken = async () => {
    if (typeof window === "undefined") return null;
    const existing = getStoredAuthToken();
    if (existing) return existing;
    return ensureGuestToken({
      name: user?.name || "Guest Learner",
      nativeLanguage: user?.nativeLanguage || "English",
      learningLanguage: user?.learningLanguage || "Spanish",
    });
  };

  // Authoritative room creation: authenticate -> REST POST -> lobby upsert -> socket room.join ack -> enter stage
  const createRoom = async (
    input: CreateRoomInput,
    _ignoredHostUser?: unknown
  ): Promise<VoiceRoom> => {
    void _ignoredHostUser;
    const token = await ensureAuthToken();
    if (!token) {
      const err = new Error("Authentication required to create a room.");
      toast.error(err.message);
      throw err;
    }

    let rawRoom: any;
    try {
      const res: any = await apiClient.post(API_PATHS.ROOMS.CREATE, input);
      rawRoom = res?.room ?? res;
    } catch (err: any) {
      const message =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        "Failed to create room.";
      toast.error(message);
      throw err;
    }

    if (!rawRoom?.id) {
      const err = new Error("Server did not return a valid room ID.");
      toast.error(err.message);
      throw err;
    }

    const canonicalRoom = normalizeRoom(rawRoom);
    applyRoomCreated(canonicalRoom, rawRoom.version ?? 1);

    let joinAck;
    try {
      joinAck = await socketService.joinRoom(canonicalRoom.id);
    } catch (err: any) {
      const message = err?.message || "Failed to join created room.";
      toast.error(message);
      throw new Error(message);
    }

    const snapshotParticipants = Array.isArray(joinAck?.snapshot?.peers)
      ? joinAck.snapshot.peers.map(normalizeParticipant)
      : canonicalRoom.participants;

    const snapshotRoom: VoiceRoom = {
      ...canonicalRoom,
      participants:
        snapshotParticipants.length > 0
          ? snapshotParticipants
          : canonicalRoom.participants,
      currentSlots: Math.max(
        canonicalRoom.currentSlots,
        snapshotParticipants.length
      ),
    };

    const currentUser = useAuthStore.getState().user;
    setCurrentRoom(snapshotRoom);
    joinRoomInStore(snapshotRoom, currentUser);
    mutate(
      (curr: any) => {
        if (curr && Array.isArray(curr.rooms)) {
          return {
            ...curr,
            rooms: [
              snapshotRoom,
              ...curr.rooms.filter((r: any) => r.id !== snapshotRoom.id),
            ],
          };
        }
        if (Array.isArray(curr)) {
          return [
            snapshotRoom,
            ...curr.filter((r: any) => r.id !== snapshotRoom.id),
          ];
        }
        return { rooms: [snapshotRoom, ...roomsList] };
      },
      false
    );

    return snapshotRoom;
  };

  // Authoritative room join: authenticate -> REST POST /join (handles 404/409/423/401) -> socket room.join ack -> enter stage
  const joinRoom = async (room: VoiceRoom): Promise<boolean> => {
    const token = await ensureAuthToken();
    if (!token) {
      toast.error("Please sign in or try again to join this room.");
      return false;
    }

    try {
      await apiClient.post(API_PATHS.ROOMS.JOIN(room.id));
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404) {
        applyRoomDeleted(room.id);
        toast.error("Room no longer exists.");
      } else if (status === 423) {
        toast.error("Room is locked by the host.");
      } else if (status === 409) {
        toast.error("Room is currently full.");
      } else if (status === 401) {
        toast.error("Session expired. Please retry joining.");
      } else {
        toast.error(
          err?.response?.data?.message ||
            err?.response?.data?.error ||
            "Unable to join room."
        );
      }
      return false;
    }

    let ack;
    try {
      ack = await socketService.joinRoom(room.id);
    } catch (err: any) {
      toast.error(err?.message || "Could not connect to room session.");
      return false;
    }

    const snapshotParticipants = Array.isArray(ack?.snapshot?.peers)
      ? ack.snapshot.peers.map(normalizeParticipant)
      : room.participants;

    const authoritativeRoom: VoiceRoom = {
      ...room,
      participants:
        snapshotParticipants.length > 0
          ? snapshotParticipants
          : room.participants,
      currentSlots: Math.max(room.currentSlots, snapshotParticipants.length),
    };

    const currentUser = useAuthStore.getState().user;
    setCurrentRoom(authoritativeRoom);
    joinRoomInStore(authoritativeRoom, currentUser);
    return true;
  };

  return {
    rooms: filteredRooms,
    totalRoomsCount: roomsList.length,
    searchQuery,
    selectedLanguage,
    activeFilter,
    liveStats,
    setSearchQuery,
    setSelectedLanguage,
    setActiveFilter,
    createRoom,
    joinRoom,
    refreshRooms: () => mutate(),
  };
}

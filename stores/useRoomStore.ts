import { create } from "zustand";
import { VoiceRoom, Participant, User } from "@/types";
import { useAuthStore } from "./useAuthStore";

interface RoomState {
  currentRoom: VoiceRoom | null;
  isJoining: boolean;
  isHost: boolean;
  setCurrentRoom: (room: VoiceRoom | null) => void;
  joinRoom: (room: VoiceRoom, user?: User | null) => void;
  leaveRoom: () => void;
  updateRoomSettings: (roomId: string, updates: Partial<VoiceRoom>) => void;
  updateRoomHost: (roomId: string, newHostId: string) => void;
  updateParticipant: (participantId: string, updates: Partial<Participant>) => void;
  addParticipant: (participant: Participant) => void;
  removeParticipant: (participantId: string) => void;
}

export const useRoomStore = create<RoomState>((set, get) => ({
  currentRoom: null,
  isJoining: false,
  isHost: false,

  setCurrentRoom: (currentRoom) => {
    const currentUserId = useAuthStore.getState().user?.id ?? null;
    set({
      currentRoom,
      isHost:
        !!currentUserId &&
        (currentRoom?.host?.id === currentUserId ||
          (currentRoom?.participants.some((p) => p.id === currentUserId && p.isHost) ?? false)),
    });
  },

  joinRoom: (room, currentUser) => {
    const user = currentUser !== undefined ? currentUser : useAuthStore.getState().user;
    const currentUserId = user?.id ?? null;
    const isHost =
      !!currentUserId &&
      (room.host?.id === currentUserId ||
        room.participants.some((p) => p.id === currentUserId && p.isHost));

    // Deduplicate participants strictly by persistent userId (p.id === user.id)
    const seenIds = new Set<string>();
    let participants: Participant[] = [];
    for (const p of room.participants) {
      if (!p?.id || seenIds.has(p.id)) continue;
      seenIds.add(p.id);
      participants.push(
        currentUserId && p.id === currentUserId ? { ...p, ...(user || {}), isHost } : p
      );
    }
    if (user && user.id && !seenIds.has(user.id)) {
      const userParticipant: Participant = {
        ...user,
        isHost,
        isSpeaking: false,
        isMuted: false,
        isDeafened: false,
        handRaised: false,
      };
      // Place current user at front for stage preview
      participants = [userParticipant, ...participants];
    }

    set({
      currentRoom: {
        ...room,
        participants,
        currentSlots: Math.max(room.currentSlots, participants.length),
      },
      isHost,
      isJoining: false,
    });
  },

  leaveRoom: () =>
    set({
      currentRoom: null,
      isHost: false,
      isJoining: false,
    }),

  updateRoomSettings: (roomId, updates) => {
    const { currentRoom } = get();
    if (!currentRoom || currentRoom.id !== roomId) return;

    set({
      currentRoom: {
        ...currentRoom,
        ...updates,
      },
    });
  },

  updateRoomHost: (roomId, newHostId) => {
    const { currentRoom } = get();
    if (!currentRoom || currentRoom.id !== roomId) return;

    const currentUserId = useAuthStore.getState().user?.id ?? null;
    const nextHostParticipant = currentRoom.participants.find(
      (p) => p.id === newHostId
    );
    const nextHost = nextHostParticipant
      ? { ...currentRoom.host, ...nextHostParticipant }
      : { ...currentRoom.host, id: newHostId };
    const updatedParticipants = currentRoom.participants.map((p) => ({
      ...p,
      isHost: p.id === newHostId,
    }));

    set({
      currentRoom: {
        ...currentRoom,
        host: nextHost,
        participants: updatedParticipants,
      },
      isHost: !!currentUserId && newHostId === currentUserId,
    });
  },

  updateParticipant: (participantId, updates) => {
    const { currentRoom } = get();
    if (!currentRoom) return;

    const updatedParticipants = currentRoom.participants.map((p) =>
      p.id === participantId ? { ...p, ...updates } : p
    );

    set({
      currentRoom: {
        ...currentRoom,
        participants: updatedParticipants,
      },
    });
  },

  addParticipant: (participant) => {
    const { currentRoom } = get();
    if (!currentRoom) return;

    // Check if already added: if so, update their record
    if (currentRoom.participants.some((p) => p.id === participant.id)) {
      const updated = currentRoom.participants.map((p) =>
        p.id === participant.id ? { ...p, ...participant } : p
      );
      set({
        currentRoom: {
          ...currentRoom,
          participants: updated,
        },
      });
      return;
    }

    const updated = [...currentRoom.participants, participant];
    set({
      currentRoom: {
        ...currentRoom,
        participants: updated,
        currentSlots: updated.length,
      },
    });
  },

  removeParticipant: (participantId) => {
    const { currentRoom } = get();
    if (!currentRoom) return;

    const updated = currentRoom.participants.filter((p) => p.id !== participantId);
    set({
      currentRoom: {
        ...currentRoom,
        participants: updated,
        currentSlots: updated.length,
      },
    });
  },
}));

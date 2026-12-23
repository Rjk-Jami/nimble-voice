import { create } from "zustand";
import { DeviceInfo } from "@/types";

interface DeviceState {
  audioInputId: string;
  audioOutputId: string;
  microphones: DeviceInfo[];
  speakers: DeviceInfo[];
  permissionStatus: "prompt" | "granted" | "denied";

  setAudioInputId: (id: string) => void;
  setAudioOutputId: (id: string) => void;
  setMicrophones: (mics: DeviceInfo[]) => void;
  setSpeakers: (speakers: DeviceInfo[]) => void;
  setPermissionStatus: (status: "prompt" | "granted" | "denied") => void;
}

export const useDeviceStore = create<DeviceState>((set) => ({
  audioInputId: "",
  audioOutputId: "",
  microphones: [],
  speakers: [],
  permissionStatus: "prompt",

  setAudioInputId: (audioInputId) => set({ audioInputId }),
  setAudioOutputId: (audioOutputId) => set({ audioOutputId }),
  setMicrophones: (microphones) => set({ microphones }),
  setSpeakers: (speakers) => set({ speakers }),
  setPermissionStatus: (permissionStatus) => set({ permissionStatus }),
}));

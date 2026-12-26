import { z } from "zod";
import { Language, CEFRLevel } from "@/enums";
import { ROOM_DEFAULT_MAX_PARTICIPANTS } from "@/constants/constant";

export const createRoomSchema = z.object({
  title: z
    .string()
    .min(3, { message: "Room title must be at least 3 characters" })
    .max(80, { message: "Room title cannot exceed 80 characters" }),
  language: z.nativeEnum(Language),
  cefrLevel: z.nativeEnum(CEFRLevel),
  maxSlots: z
    .number()
    .min(2, {
      message: `Participants must be between 2 and ${ROOM_DEFAULT_MAX_PARTICIPANTS}.`,
    })
    .max(ROOM_DEFAULT_MAX_PARTICIPANTS, {
      message: `Participants must be between 2 and ${ROOM_DEFAULT_MAX_PARTICIPANTS}.`,
    })
    .default(ROOM_DEFAULT_MAX_PARTICIPANTS),
  topicTag: z.string().min(1, { message: "Please select a category tag" }),
  isBeginnerFriendly: z.boolean().default(true),
});

export type CreateRoomInput = z.infer<typeof createRoomSchema>;

export const joinRoomSchema = z.object({
  roomId: z.string().min(1),
  password: z.string().optional(),
});

export type JoinRoomInput = z.infer<typeof joinRoomSchema>;

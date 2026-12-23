/**
 * NimbleVoice — Centralized Frontend Environment Variables
 * Single source of truth for runtime configurations, endpoints, and flags.
 */

const parsedRoomDefaultMaxParticipants = Number(
  process.env.NEXT_PUBLIC_ROOM_DEFAULT_MAX_PARTICIPANTS
);

export const ROOM_DEFAULT_MAX_PARTICIPANTS =
  Number.isInteger(parsedRoomDefaultMaxParticipants) &&
  parsedRoomDefaultMaxParticipants >= 2 &&
  parsedRoomDefaultMaxParticipants <= 20
    ? parsedRoomDefaultMaxParticipants
    : 6;

export const ENV = {
  /**
   * HTTP REST API Base URL
   * Default: http://localhost:8080 (Go Gin Backend)
   */
  API_URL:
    (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080").replace(
      /\/api\/?$/,
      ""
    ),

  /**
   * Real-Time Socket.IO Gateway Host
   * Default: http://localhost:8080 (Go Socket Gateway)
   */
  SOCKET_URL:
    process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:8080",

  /**
   * Socket.IO Gateway Path
   * Default: /socket.io/
   */
  SOCKET_PATH:
    process.env.NEXT_PUBLIC_SOCKET_PATH || "/socket.io/",

  /** Native WebSocket endpoint used for application wide presence. */
  PRESENCE_WS_URL:
    process.env.NEXT_PUBLIC_PRESENCE_WS_URL ||
    `${(process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080").replace(/^http/, "ws").replace(/\/api(?:\/v\d+)?\/?$/, "")}/ws/presence`,

  /**
   * Application Metadata
   */
  APP_NAME: "NimbleVoice",
  APP_DESCRIPTION: "Real-time multilingual voice exchange platform",
  SITE_URL:
    process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000",

  /**
   * Node Environment Flags
   */
  IS_PRODUCTION: process.env.NODE_ENV === "production",
  IS_DEVELOPMENT: process.env.NODE_ENV === "development",
} as const;

export type EnvConfig = typeof ENV;

export const {
  API_URL,
  SOCKET_URL,
  SOCKET_PATH,
  PRESENCE_WS_URL,
  APP_NAME,
  APP_DESCRIPTION,
  SITE_URL,
  IS_PRODUCTION,
  IS_DEVELOPMENT,
} = ENV;

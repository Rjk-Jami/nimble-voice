export type MicErrorType =
  | "PermissionDenied"
  | "NotFound"
  | "DeviceBusy"
  | "Overconstrained"
  | "InsecureContext"
  | "Unsupported"
  | "DeviceUnplugged"
  | "Unknown";

export interface MicError {
  type: MicErrorType;
  name: string;
  message: string;
  title: string;
  description: string;
  retryable: boolean;
}

export interface MicErrorEnvironment {
  isSecureContext?: boolean;
  hasGetUserMedia?: boolean;
}

export interface AudioConstraintOptions {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  exact?: boolean;
}

export declare function classifyMicError(
  err: unknown,
  env?: MicErrorEnvironment
): MicError;

export declare function buildAudioConstraints(
  deviceId?: string | null,
  options?: AudioConstraintOptions
): MediaTrackConstraints;

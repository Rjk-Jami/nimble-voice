/**
 * Pure typed microphone error classifier and safe getUserMedia audio constraint builder.
 * Never fabricates silent fallback audio tracks and never emits { exact: "default" }.
 */

const MIC_ERROR_COPY = Object.freeze({
  PermissionDenied: Object.freeze({
    title: "Microphone access blocked",
    description: "Allow microphone permission in your browser site settings, then click Retry.",
    retryable: true,
  }),
  NotFound: Object.freeze({
    title: "No microphone found",
    description: "Connect a microphone or headset, then click Retry.",
    retryable: true,
  }),
  DeviceBusy: Object.freeze({
    title: "Microphone is in use",
    description: "Close other apps or browser tabs using your microphone, then click Retry.",
    retryable: true,
  }),
  Overconstrained: Object.freeze({
    title: "Microphone settings unavailable",
    description:
      "The selected microphone does not support the requested audio settings. Check your audio device and retry.",
    retryable: true,
  }),
  InsecureContext: Object.freeze({
    title: "Secure connection required",
    description:
      "Microphone access requires HTTPS or localhost. Reopen this room over a secure URL.",
    retryable: false,
  }),
  Unsupported: Object.freeze({
    title: "Microphone not supported",
    description: "This browser does not support live audio capture. Switch to a modern browser.",
    retryable: false,
  }),
  DeviceUnplugged: Object.freeze({
    title: "Microphone disconnected",
    description: "Your microphone was unplugged or stopped responding. Reconnect it and click Retry.",
    retryable: true,
  }),
  Unknown: Object.freeze({
    title: "Microphone unavailable",
    description: "Unable to access your microphone. Check your audio device and click Retry.",
    retryable: true,
  }),
});

function buildMicError(type, rawName, rawMessage) {
  const copy = MIC_ERROR_COPY[type] || MIC_ERROR_COPY.Unknown;
  return {
    type,
    name: rawName || type,
    message: rawMessage || copy.description,
    title: copy.title,
    description: copy.description,
    retryable: copy.retryable,
  };
}

/**
 * Classifies a DOMException / error thrown by getUserMedia or track teardown
 * into a structured, UI-ready MicError object matching 05-UI-SPEC.md Section 1.
 *
 * @param {unknown} err
 * @param {{ isSecureContext?: boolean; hasGetUserMedia?: boolean }} [env]
 */
export function classifyMicError(err, env) {
  const rawName =
    err && typeof err === "object" && "name" in err && typeof err.name === "string"
      ? err.name
      : "";
  const rawMessage =
    err && typeof err === "object" && "message" in err && typeof err.message === "string"
      ? err.message
      : typeof err === "string"
        ? err
        : "";

  if (env?.isSecureContext === false) {
    return buildMicError("InsecureContext", rawName || "InsecureContext", rawMessage);
  }

  if (env?.hasGetUserMedia === false) {
    return buildMicError("Unsupported", rawName || "Unsupported", rawMessage);
  }

  switch (rawName) {
    case "InsecureContext":
      return buildMicError("InsecureContext", rawName, rawMessage);
    case "Unsupported":
      return buildMicError("Unsupported", rawName, rawMessage);
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return buildMicError("PermissionDenied", rawName, rawMessage);
    case "NotFoundError":
    case "DevicesNotFoundError":
      return buildMicError("NotFound", rawName, rawMessage);
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return buildMicError("DeviceBusy", rawName, rawMessage);
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return buildMicError("Overconstrained", rawName, rawMessage);
    case "DeviceUnplugged":
    case "TrackEnded":
      return buildMicError("DeviceUnplugged", rawName, rawMessage);
    default:
      return buildMicError("Unknown", rawName || "UnknownError", rawMessage);
  }
}

/**
 * Builds safe MediaTrackConstraints for getUserMedia({ audio }).
 * Omits deviceId whenever empty or "default" and never emits { exact: "default" }.
 *
 * @param {string | null | undefined} deviceId
 * @param {{
 *   echoCancellation?: boolean;
 *   noiseSuppression?: boolean;
 *   autoGainControl?: boolean;
 *   exact?: boolean;
 * }} [options]
 */
export function buildAudioConstraints(deviceId, options = {}) {
  const constraints = {
    echoCancellation: options?.echoCancellation ?? true,
    noiseSuppression: options?.noiseSuppression ?? true,
    autoGainControl: options?.autoGainControl ?? true,
  };

  const normalizedId = typeof deviceId === "string" ? deviceId.trim() : "";
  if (normalizedId && normalizedId !== "default") {
    constraints.deviceId =
      options?.exact === true ? { exact: normalizedId } : { ideal: normalizedId };
  }

  return constraints;
}

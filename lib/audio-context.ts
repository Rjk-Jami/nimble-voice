/**
 * Singleton lazy AudioContext manager for shared VAD and audio analysis.
 *
 * Consumers MUST only disconnect their own AudioNode instances during cleanup
 * and MUST NEVER call `.close()` on the shared AudioContext returned here.
 */

let sharedAudioContext: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext | null {
  if (typeof window === "undefined") {
    return null;
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;

  if (!AudioCtx) {
    return null;
  }

  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    sharedAudioContext = new AudioCtx();
  }

  return sharedAudioContext;
}

export async function resumeSharedAudioContext(): Promise<void> {
  const ctx = getSharedAudioContext();
  if (ctx && ctx.state === "suspended") {
    await ctx.resume();
  }
}

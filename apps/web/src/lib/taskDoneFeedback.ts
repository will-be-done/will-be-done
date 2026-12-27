import { useSyncExternalStore } from "react";

const SOUND_KEY = "will-be-done:task-done-sound";
const SOUND_CHANGED = "will-be-done:task-done-sound-changed";

export function getTaskDoneSoundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setTaskDoneSoundEnabled(enabled: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, String(enabled));
  } catch {
    // The switch still flips for this session.
  }
  window.dispatchEvent(new Event(SOUND_CHANGED));
}

function subscribe(onChange: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key === SOUND_KEY) onChange();
  };
  window.addEventListener(SOUND_CHANGED, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SOUND_CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useTaskDoneSoundEnabled(): boolean {
  return useSyncExternalStore(subscribe, getTaskDoneSoundEnabled, () => true);
}

let audio: AudioContext | undefined;

function playTick() {
  // Safari 16.4+: "ambient" obeys the iPhone's silent switch and mixes with
  // other audio instead of pausing it.
  const session = (navigator as { audioSession?: { type: string } })
    .audioSession;
  if (session) session.type = "ambient";

  audio ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume();
  const now = audio.currentTime;
  for (const [offset, frequency] of [
    [0, 1320],
    [0.045, 1980],
  ] as const) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = frequency;
    const start = now + offset;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.12, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.09);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + 0.1);
  }
}

// Call from the user's gesture, before awaiting the write: browsers only let
// audio start inside one, and the feedback should land with the tap.
export function taskDoneFeedback() {
  try {
    if (window.mobileShell?.haptic) window.mobileShell.haptic().catch(() => {});
    else navigator.vibrate?.(10);
    if (getTaskDoneSoundEnabled()) playTick();
  } catch {
    // Feedback is best effort.
  }
}

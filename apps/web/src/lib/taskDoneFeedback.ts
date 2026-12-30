import { useSyncExternalStore } from "react";
import { useCanEditSpace } from "@/components/spaceRoleContext";

const SOUND_KEY = "will-be-done:task-done-sound";
const SOUND_CHANGED = "will-be-done:task-done-sound-changed";

// Holds the choice for this session when storage is unavailable.
let unsavedSoundEnabled: boolean | undefined;

export function getTaskDoneSoundEnabled(): boolean {
  if (unsavedSoundEnabled !== undefined) return unsavedSoundEnabled;
  try {
    return localStorage.getItem(SOUND_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setTaskDoneSoundEnabled(enabled: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, String(enabled));
    unsavedSoundEnabled = undefined;
  } catch {
    unsavedSoundEnabled = enabled;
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
  // A sine gliding up from 500 to 1400 Hz: a short "bubble pop".
  const start = audio.currentTime + 0.01;
  const end = start + 0.08;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(500, start);
  osc.frequency.exponentialRampToValueAtTime(1400, end);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.18, start + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  osc.connect(gain).connect(audio.destination);
  osc.start(start);
  osc.stop(end + 0.02);
}

// Completing a task often moves its row, which remounts its checkbox already
// checked; this lets the new checkbox still play the pop.
const completedAt = new Map<string, number>();

export function wasJustCompleted(taskId: string) {
  const at = completedAt.get(taskId);
  return at !== undefined && performance.now() - at < 1000;
}

const burstClaimed = new Set<string>();

// True once per completion, so a task shown twice, or a row that remounts,
// bursts a single time.
export function claimCompletionBurst(taskId: string) {
  if (!wasJustCompleted(taskId) || burstClaimed.has(taskId)) return false;
  burstClaimed.add(taskId);
  return true;
}

// Long enough for the pop and most of the burst before the row moves away.
const COMPLETION_DELAY_MS = 500;

const pendingCompletions = new Map<string, ReturnType<typeof setTimeout>>();
const pendingListeners = new Set<() => void>();

function notifyPending() {
  for (const listener of pendingListeners) listener();
}

// Shows the task as done at once and runs commit after its animation, so the
// row doesn't move away first. It runs even if the row unmounts meanwhile.
export function completeAfterAnimation(taskId: string, commit: () => void) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return commit();
  clearTimeout(pendingCompletions.get(taskId));
  pendingCompletions.set(
    taskId,
    setTimeout(() => {
      pendingCompletions.delete(taskId);
      // The pop has played; a row remounted by the move should not replay it.
      completedAt.delete(taskId);
      commit();
      notifyPending();
    }, COMPLETION_DELAY_MS),
  );
  notifyPending();
}

export function cancelPendingCompletion(taskId: string) {
  const timer = pendingCompletions.get(taskId);
  if (timer === undefined) return false;
  clearTimeout(timer);
  pendingCompletions.delete(taskId);
  notifyPending();
  return true;
}

function subscribePending(listener: () => void) {
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
  };
}

export function useCompletionPending(taskId: string | undefined) {
  return useSyncExternalStore(
    subscribePending,
    () => taskId !== undefined && pendingCompletions.has(taskId),
    () => false,
  );
}

function taskDoneFeedback(taskIds: string[]) {
  const now = performance.now();
  for (const [id, at] of completedAt)
    if (now - at >= 1000) completedAt.delete(id);
  for (const id of taskIds) {
    completedAt.set(id, now);
    burstClaimed.delete(id);
  }
  try {
    if (window.mobileShell?.haptic) window.mobileShell.haptic().catch(() => {});
    else navigator.vibrate?.(10);
    if (getTaskDoneSoundEnabled()) playTick();
  } catch {
    // Feedback is best effort.
  }
}

const noFeedback = () => {};

// Call the result from the user's gesture, before awaiting the write: browsers
// only let audio start inside one, and the feedback should land with the tap.
// Viewers get none, since their write is refused.
export function useTaskDoneFeedback(): (taskIds: string[]) => void {
  return useCanEditSpace() ? taskDoneFeedback : noFeedback;
}

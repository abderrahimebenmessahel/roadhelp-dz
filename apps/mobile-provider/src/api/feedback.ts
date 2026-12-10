/**
 * The offer's sound and vibration.
 *
 * WHY THIS IS A MODULE, NOT THREE LINES IN A SCREEN: a sound that never stops, or a haptic that fires
 * on every re-render, is worse than none. The player is created once and reused; the alert itself is
 * best-effort, because failing to vibrate must never block the offer from appearing.
 *
 * AUDIO API: `expo-audio` is SDK 52's supported player (expo-av is deprecated upstream). The sound is
 * a 0.42 s two-tone WAV generated into `assets/offer.wav` — no licence, no download, no asset from a
 * third party.
 */

import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import offerSoundAsset from "../../assets/offer.wav";
import * as Haptics from "expo-haptics";

let offerSound: AudioPlayer | null = null;

/** Create the player once. Safe to call repeatedly; a failure leaves it null. */
export function loadOfferSound(): void {
  if (offerSound !== null) return;
  try {
    offerSound = createAudioPlayer(offerSoundAsset);
  } catch {
    // A device without an audio route still gets the haptic and the offer sheet.
    offerSound = null;
  }
}

/**
 * Fire the alert: a success haptic (which vibrates) and the two-tone sound.
 *
 * Both are best-effort. The offer is already on screen when this runs; a failing speaker or a phone
 * in silent mode is not a reason to reject a job.
 */
export async function alertNewOffer(): Promise<void> {
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    // No haptic motor: the sound and the sheet remain.
  }
  try {
    if (offerSound === null) loadOfferSound();
    const player = offerSound;
    if (player !== null) {
      await player.seekTo(0);
      player.play();
    }
  } catch {
    // No audio route: the haptic and the sheet remain.
  }
}

/** Release the player on sign-out, so a destroyed app does not hold an audio session. */
export function unloadOfferSound(): void {
  const current = offerSound;
  offerSound = null;
  if (current === null) return;
  try {
    current.remove();
  } catch {
    // Already gone.
  }
}

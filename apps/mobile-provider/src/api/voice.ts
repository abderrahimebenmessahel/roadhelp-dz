/**
 * The navigation voice, behind one function.
 *
 * WHY A WRAPPER: `expo-speech` is a native module, and every other file that touches it would need a
 * mock in its test. Here the module is imported LAZILY, so a build without the native module (node
 * tests, a web preview) simply stays silent instead of failing at import time, speaks one sentence at
 * a time, and can be silenced by the voice toggle. The sentence itself is built from the catalog by
 * `api/guidance.ts`.
 *
 * Arabic TTS on Android is usually present as `ar`; a device without it simply stays silent rather
 * than reading Arabic with an English voice. The call is fire-and-forget: a driver must never wait for
 * a voice before the banner updates.
 */

import type { Locale } from "@roadhelp/shared";
import type * as ExpoSpeech from "expo-speech";

type SpeechModule = typeof ExpoSpeech;

async function speech(): Promise<SpeechModule | null> {
  try {
    return await import("expo-speech");
  } catch {
    return null;
  }
}

/** Speak one manoeuvre sentence, replacing whatever was being said. */
export function speak(text: string, locale: Locale): void {
  if (text.trim().length === 0) return;
  void speech().then((module) => {
    if (module === null) return;
    void module.stop().then(() => {
      void module.speak(text, {
        language: locale === "ar" ? "ar" : "fr-FR",
        rate: 0.95,
        pitch: 1,
      });
    });
  });
}

/** Stop the current sentence, when the toggle goes off or the screen closes. */
export function stopSpeaking(): void {
  void speech().then((module) => {
    if (module !== null) void module.stop();
  });
}

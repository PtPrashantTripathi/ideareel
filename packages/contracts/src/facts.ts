import { z } from 'zod';

// UTTERANCE FACTS - what the audio stage reports about one synthesized line; the compiler's only audio input.
// Cache keys (k1/k2/k3) hash the marker-stripped text, voice preset, engine fingerprint and seed;
// anchor markers never reach a cache key.

const SampleCount = z.number().int().nonnegative();

export const WordTimingSchema = z.object({
  /** Display word index into the marker-stripped line text. */
  i: z.number().int().nonnegative(),
  t0: SampleCount,
  t1: SampleCount,
  /** true when the time was estimated (interpolated/proportional) rather than measured. */
  est: z.boolean().optional(),
});

export const PhoneTimingSchema = z.object({ s: z.string(), t0: SampleCount, t1: SampleCount });

export const UtteranceFactsSchema = z.object({
  key: z.string(),
  /** Path of trimmed f32le mono 48 kHz PCM. */
  pcm: z.string(),
  samples: SampleCount,
  rmsDb: z.number(),
  peakDb: z.number(),
  words: z.array(WordTimingSchema),
  phones: z.array(PhoneTimingSchema).optional(),
  timing: z.enum(['native', 'proportional']),
});

export type WordTiming = z.infer<typeof WordTimingSchema>;
export type PhoneTiming = z.infer<typeof PhoneTimingSchema>;
export type UtteranceFacts = z.infer<typeof UtteranceFactsSchema>;

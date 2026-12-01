import { SR } from '@ideareel/contracts';
import { ffmpeg, type ToolPaths } from '../proc.ts';
import { bufferToF32 } from './f32.ts';

export interface DecodeOptions {
  /** Output channels; the result is interleaved when 2. Default 1 (mono). */
  channels?: 1 | 2;
  sampleRate?: number;
  tools?: ToolPaths;
}

/** Decode any audio file ffmpeg understands to f32 samples (mono by default) at 48 kHz. */
export async function decodeToF32(file: string, options: DecodeOptions = {}): Promise<Float32Array> {
  const { stdout } = await ffmpeg(
    ['-i', file, '-vn', '-f', 'f32le', '-acodec', 'pcm_f32le', '-ac', String(options.channels ?? 1), '-ar', String(options.sampleRate ?? SR), 'pipe:1'],
    options.tools,
  );
  return bufferToF32(stdout);
}

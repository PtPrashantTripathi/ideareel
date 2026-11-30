import { describe, expect, it } from 'vitest';
import {
  FPS,
  SPF,
  SR,
  FORMAT_IDS,
  FORMAT_SIZE,
  formatLabel,
  framesToSamples,
  framesToSeconds,
  isInlineAnchorId,
  msToFrames,
  parseFormat,
  parseFormats,
  samplesToFrames,
  samplesToFramesCeil,
  samplesToSeconds,
  secondsToFrames,
  secondsToSamples,
} from '../src/index.ts';

describe('time constants', () => {
  it('has an integer number of samples per frame', () => {
    expect(FPS).toBe(30);
    expect(SR).toBe(48_000);
    expect(SR / FPS).toBe(SPF);
    expect(Number.isInteger(SR / FPS)).toBe(true);
  });

  it('converts seconds, ms, frames and samples consistently', () => {
    expect(secondsToFrames(1)).toBe(30);
    expect(secondsToFrames(0.5)).toBe(15);
    expect(msToFrames(1000)).toBe(30);
    expect(msToFrames(33)).toBe(1);
    expect(framesToSeconds(45)).toBe(1.5);
    expect(framesToSamples(1)).toBe(1600);
    expect(framesToSamples(90)).toBe(144_000);
    expect(samplesToFrames(1600)).toBe(1);
    expect(samplesToFrames(2399)).toBe(1);
    expect(samplesToFrames(2400)).toBe(2); // ties round up
    expect(samplesToFramesCeil(1601)).toBe(2);
    expect(samplesToFramesCeil(1600)).toBe(1);
    expect(secondsToSamples(1)).toBe(48_000);
    expect(samplesToSeconds(24_000)).toBe(0.5);
  });

  it('round-trips whole frames through samples', () => {
    for (const frames of [0, 1, 7, 90, 5400]) {
      expect(samplesToFrames(framesToSamples(frames))).toBe(frames);
      expect(samplesToFramesCeil(framesToSamples(frames))).toBe(frames);
    }
  });
});

describe('formats', () => {
  it('parses every alias, case-insensitively', () => {
    expect(parseFormat('landscape')).toBe('landscape');
    expect(parseFormat('16:9')).toBe('landscape');
    expect(parseFormat(' 9:16 ')).toBe('portrait');
    expect(parseFormat('PORTRAIT')).toBe('portrait');
  });

  it('rejects unknown formats', () => {
    expect(() => parseFormat('square')).toThrow(/unknown format/);
    expect(() => parseFormat('')).toThrow();
  });

  it('parses lists and "both" in a stable order without duplicates', () => {
    expect(parseFormats('both')).toEqual([...FORMAT_IDS]);
    expect(parseFormats('9:16,16:9')).toEqual(['landscape', 'portrait']);
    expect(parseFormats('portrait,portrait')).toEqual(['portrait']);
    expect(parseFormats('16:9')).toEqual(['landscape']);
  });

  it('knows the pixel sizes and labels', () => {
    expect(FORMAT_SIZE.landscape).toEqual({ width: 1920, height: 1080 });
    expect(FORMAT_SIZE.portrait).toEqual({ width: 1080, height: 1920 });
    expect(formatLabel('landscape')).toBe('16:9');
    expect(formatLabel('portrait')).toBe('9:16');
  });
});

describe('anchor ids', () => {
  it('accepts a1..a8 as inline anchors only', () => {
    for (let n = 1; n <= 8; n++) expect(isInlineAnchorId(`a${n}`)).toBe(true);
    for (const bad of ['a0', 'a9', 'start', 'end', 'A1', '', 'a10']) expect(isInlineAnchorId(bad)).toBe(false);
  });
});

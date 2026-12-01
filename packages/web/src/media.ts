import { readdirSync } from 'node:fs';
import path from 'node:path';
import { ApiError, errorResponse } from './http.ts';
import { realDirectory, regularFileInside } from './fsx.ts';
import type { MediaArea, ProjectFile, WebResponse } from './types.ts';

// What a project exposes to the page as files: the render outputs in out/ (videos, captions, credits, QA reports) and the contact
// sheets in work/check/. Names are matched against a strict pattern, resolved inside a fixed directory and served with Range support so
// the <video> element can seek.

/** Letters, digits, dot, underscore, hyphen; a leading dot is refused separately so ".", ".." and dot files never get through. */
const MEDIA_NAME = /^[A-Za-z0-9._-]{1,120}$/;

const TYPES: Record<MediaArea, Record<string, string>> = {
  out: {
    '.mp4': 'video/mp4',
    '.srt': 'text/plain; charset=utf-8',
    '.vtt': 'text/vtt; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
  },
  check: { '.png': 'image/png' },
};

const AREA_PATH: Record<MediaArea, string[]> = { out: ['out'], check: ['work', 'check'] };

export const isMediaArea = (value: string): value is MediaArea => value === 'out' || value === 'check';
export const isMediaName = (name: string): boolean => MEDIA_NAME.test(name) && !name.startsWith('.');

export interface MediaFile {
  /** real path, so the streaming code opens exactly what was checked */
  file: string;
  size: number;
  contentType: string;
}

/** The real path of out/ or work/check/, which must itself stay inside the project (a symlinked out/ must not lead anywhere else). */
function areaDirectory(projectDir: string, area: MediaArea): string | null {
  const dir = realDirectory(path.join(projectDir, ...AREA_PATH[area]));
  return dir !== null && dir.startsWith(projectDir + path.sep) ? dir : null;
}

/** A servable file of a project, or null for anything else: bad name, unknown extension, not a regular file, or a symlink out of the directory. */
export function resolveMedia(projectDir: string, area: MediaArea, name: string): MediaFile | null {
  if (!isMediaName(name)) return null;
  const contentType = TYPES[area][path.extname(name).toLowerCase()];
  const dir = areaDirectory(projectDir, area);
  if (contentType === undefined || dir === null) return null;
  const found = regularFileInside(dir, name);
  return found === null ? null : { file: found.file, size: found.size, contentType };
}

/** Every servable file of a project: out/ first, then the contact sheets, each sorted by name. */
export function listMedia(projectDir: string): ProjectFile[] {
  const files: ProjectFile[] = [];
  for (const area of ['out', 'check'] as const) {
    const dir = areaDirectory(projectDir, area);
    if (dir === null) continue;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const media = resolveMedia(projectDir, area, name);
      if (media !== null) files.push({ name, bytes: media.size, area });
    }
  }
  return files;
}

// ---------------------------------------------------------------- ranges

export interface ByteRange {
  start: number;
  end: number;
}

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Parses a Range header against a file of `size` bytes (RFC 9110 section 14). `null` means "ignore the header and send everything":
 * that is what a server may do with a malformed header, an inverted range or a set of several ranges (answered with a whole 200
 * instead of multipart/byteranges, which no browser needs for video). 'unsatisfiable' means a well-formed range outside the file (416).
 */
export function parseRange(header: string, size: number): ByteRange | 'unsatisfiable' | null {
  const match = SINGLE_RANGE.exec(header.trim());
  if (match === null) return null;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return null;

  if (first === '') {
    const count = Number(last);
    if (!Number.isSafeInteger(count)) return null;
    return count === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - count), end: size - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start)) return null;
  if (last === '') return start >= size ? 'unsatisfiable' : { start, end: size - 1 };
  const end = Number(last);
  if (!Number.isSafeInteger(end) || end < start) return null;
  return start >= size ? 'unsatisfiable' : { start, end: Math.min(end, size - 1) };
}

/** 200 with the whole file, 206 with the requested range, or 416. `If-Range` is ignored by sending the whole file: no validators are issued, so it can never match. */
export function mediaResponse(media: MediaFile, rangeHeader: string | undefined, ifRange: string | undefined): WebResponse {
  const base = { 'content-type': media.contentType, 'accept-ranges': 'bytes' };
  const range = rangeHeader === undefined || ifRange !== undefined ? null : parseRange(rangeHeader, media.size);

  if (range === 'unsatisfiable') {
    return errorResponse(new ApiError(416, 'range_not_satisfiable', `the file has ${media.size} bytes`, { 'accept-ranges': 'bytes', 'content-range': `bytes */${media.size}` }));
  }
  if (media.size === 0) return { status: 200, headers: base, body: '' };
  if (range === null) return { status: 200, headers: base, body: { file: media.file, start: 0, end: media.size - 1, size: media.size } };
  return {
    status: 206,
    headers: { ...base, 'content-range': `bytes ${range.start}-${range.end}/${media.size}` },
    body: { file: media.file, start: range.start, end: range.end, size: media.size },
  };
}

// Collects findings for one validation pass. Every finding gets a stable code, a JSON path, the scene it belongs to and, for closed
// vocabularies, the allowed values (nearest first, at most ALLOWED_LIMIT): exactly what a repair prompt needs.
import type { DiagLevel } from '@ideareel/contracts';
import { ALLOWED_LIMIT } from './constants.ts';
import type { PlannerDiag } from './types.ts';

export interface FindingOpts {
  /** Relative to the scene (or to the script when the collector has a prefix). */
  path?: string;
  allowed?: readonly string[];
  /** Overrides the collector's scene (whole-video passes name the scene per finding). */
  scene?: string;
  ref?: string;
}

/** "s3" + "shots[1].lines[2].text" -> "s3.2.3"; "shots[0].beats[4]" -> "s3.1.beats[4]"; "shots[0].layout.actors[1].pose" -> "s3.1.layout.actors[1]". The same refs the contracts' validators use. */
export function refOf(scene: string | undefined, path: string | undefined): string | undefined {
  if (scene === undefined) return undefined;
  const m = path === undefined ? null : /^shots\[(\d+)\](?:\.lines\[(\d+)\]|\.beats\[(\d+)\]|\.layout\.actors(\[\d+\])?)?/.exec(path);
  if (!m) return scene;
  const shot = `${scene}.${Number(m[1]) + 1}`;
  if (m[2] !== undefined) return `${shot}.${Number(m[2]) + 1}`;
  if (m[3] !== undefined) return `${shot}.beats[${m[3]}]`;
  if (m[0].includes('.layout.actors')) return `${shot}.layout.actors${m[4] ?? ''}`;
  return shot;
}

export class Findings {
  readonly diags: PlannerDiag[] = [];
  private readonly scene: string | undefined;
  private readonly prefix: string;

  constructor(opts: { scene?: string; prefix?: string } = {}) {
    this.scene = opts.scene;
    this.prefix = opts.prefix ?? '';
  }

  add(level: DiagLevel, code: string, msg: string, opts: FindingOpts = {}): void {
    // script findings carry the position-based scene id of "scenes[2]..." so repair can group them like staging findings
    const inScript = opts.path === undefined ? null : /^scenes\[(\d+)\]/.exec(opts.path);
    const scene = opts.scene ?? this.scene ?? (this.prefix === 'script' && inScript ? `s${Number(inScript[1]) + 1}` : undefined);
    const path = this.fullPath(opts.path);
    const diag: PlannerDiag = { level, code, msg };
    const ref = opts.ref ?? refOf(scene, opts.path);
    if (ref !== undefined) diag.ref = ref;
    if (path !== undefined) diag.path = path;
    if (scene !== undefined) diag.scene = scene;
    if (opts.allowed !== undefined && opts.allowed.length > 0) diag.allowed = opts.allowed.slice(0, ALLOWED_LIMIT);
    this.diags.push(diag);
  }

  error(code: string, msg: string, opts?: FindingOpts): void {
    this.add('error', code, msg, opts);
  }

  warn(code: string, msg: string, opts?: FindingOpts): void {
    this.add('warn', code, msg, opts);
  }

  info(code: string, msg: string, opts?: FindingOpts): void {
    this.add('info', code, msg, opts);
  }

  private fullPath(path: string | undefined): string | undefined {
    if (this.prefix === '') return path;
    if (path === undefined || path === '') return this.prefix;
    return path.startsWith('[') ? `${this.prefix}${path}` : `${this.prefix}.${path}`;
  }
}

export const quote = (value: unknown): string => JSON.stringify(value);

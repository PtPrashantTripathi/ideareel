import { readFileSync } from 'node:fs';
import path from 'node:path';
import { catalogView, loadCatalog } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';

// The catalog (data) and the renderer (drawing code) must stay in step: a template, background or transition that exists in only one of
// them fails at render time, in the middle of a video. Source text is scanned instead of importing the React modules, so this runs in
// the unit tier (no browser, no Remotion).

const src = path.resolve(import.meta.dirname, '..', 'src');
const view = catalogView(loadCatalog());
const idsIn = (file: string, pattern: RegExp): string[] => [...readFileSync(path.join(src, file), 'utf8').matchAll(pattern)].map((m) => m[1] as string).sort();

describe('catalog and renderer agree', () => {
  it('every template has a component and every component has a template', () => {
    expect(idsIn('templates/registry.tsx', /^\s*'(tpl\.[a-z0-9_]+)':/gm)).toEqual(view.ids('template'));
  });

  it('every background has a drawing case and every case has a background', () => {
    expect(idsIn('backgrounds/Background.tsx', /case '(bg\.[a-z0-9_]+)':/g)).toEqual(view.ids('background'));
  });

  it('every catalog transition with a presentation can be drawn (the renderer may know more: slide and wipe wait for the catalog)', () => {
    const withPresentation = view.ids('transition').filter((id) => view.transition(id).presentation !== null);
    expect(idsIn('compositions/Video.tsx', /case '(tr\.[a-z0-9_]+)':/g)).toEqual(expect.arrayContaining(withPresentation));
  });
});

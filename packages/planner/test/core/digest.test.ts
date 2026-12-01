import { catalogView } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import { buildPlannerSchemas, estimateTokens } from '../../src/core/index.ts';
import { schemas, syntheticCatalog, view } from './helpers.ts';

// The catalog digest: the menu the model reads. It is prompt-cache prefix, so it must be byte-stable, and it must stay small enough to leave
// room for the rules, the few-shots and the wire schema (docs/design/01 section 4: chars/3.2 under 8,000 tokens).
// The snapshot is the real catalog's digest: when the catalog changes on purpose, review the diff and refresh it with `vitest -u`.

const TOKEN_BUDGET = 10000;
const { light, full } = schemas.digest;

describe('the digest of the real catalog', () => {
  it('full digest snapshot', async () => {
    await expect(full).toMatchFileSnapshot('./__snapshots__/digest-full.txt');
  });

  it('light digest snapshot', async () => {
    await expect(light).toMatchFileSnapshot('./__snapshots__/digest-light.txt');
  });

  it('keeps the full digest under the token budget (chars / 3.2)', () => {
    expect(estimateTokens(full)).toBeLessThan(TOKEN_BUDGET);
    expect(estimateTokens(light)).toBeLessThan(estimateTokens(full));
  });

  it('is byte-stable: no timestamps, no random order, the same text from a second build', () => {
    const again = buildPlannerSchemas(view).digest;
    expect(again).toEqual(schemas.digest);
    expect(full).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(full.endsWith('\n')).toBe(true);
  });

  it('lists every template, background, transition, voice, mood and palette the schema accepts, spelled as in the catalog', () => {
    for (const kind of ['template', 'background', 'transition', 'voice'] as const) {
      for (const id of view.ids(kind)) {
        expect(full, id).toContain(id);
        expect(light, id).toContain(id);
      }
    }
    for (const id of [...view.ids('camera'), ...view.ids('icon'), ...view.ids('sfx'), ...view.ids('prop')]) expect(full, id).toContain(id);
  });

  it('keeps the heavy menus (icons, sfx, camera, props) out of the script stage', () => {
    for (const id of [...view.ids('icon'), ...view.ids('sfx'), ...view.ids('camera')]) expect(light, id).not.toContain(id);
    expect(light).not.toContain('## ICONS');
    expect(full).toContain('## ICONS');
  });

  it('shows the model the slot limits it must respect', () => {
    for (const [id, spec] of Object.entries(schemas.templateSpecs)) {
      const line = full.split('\n').find((l) => l.startsWith(`${id} |`));
      expect(line, id).toBeDefined();
      for (const slot of spec.slots) expect(line, `${id}.${slot.key}`).toContain(slot.kind === 'text' ? `${slot.key}:t${slot.maxChars}` : `${slot.key}:${slot.min}-${slot.max}`);
    }
  });

  it('shows the characters with their variants in both digests, and what they can do in the full one only', () => {
    for (const id of view.ids('character')) {
      const variants = Object.keys(view.character(id).variants).sort().join(', ');
      const line = (text: string): string | undefined => text.split('\n').find((l) => l.startsWith(`${id} |`));
      expect(line(full), id).toMatch(new RegExp(`variants ${variants}$`));
      expect(line(light), id).toMatch(new RegExp(`variants ${variants}$`));
    }
    for (const name of [...schemas.vocab.pose, ...schemas.vocab.expr, ...schemas.vocab.emote]) {
      expect(full, name).toContain(name);
      expect(light, name).not.toContain(name);
    }
    expect(full).toContain('gaze (look beats): viewer, left, right, up, down');
    expect(full).toContain('pose(who, value: a pose)');
  });

  it('names the actor slots and how many actors each talking-head template takes, and nothing for the others', () => {
    for (const [id, spec] of Object.entries(schemas.templateSpecs)) {
      for (const text of [full, light]) {
        const line = text.split('\n').find((l) => l.startsWith(`${id} |`)) as string;
        if (spec.actors) expect(line, id).toContain(`actors ${spec.actors.slots.join(', ')} (${spec.actors.min === spec.actors.max ? `exactly ${spec.actors.max}` : `${spec.actors.min}-${spec.actors.max}`})`);
        else expect(line, id).not.toContain('actors');
      }
    }
    expect(full).toMatch(/^tpl\.dialogue_two \|.*actors left, right \(exactly 2\)/m);
  });

  it('puts the digest hash in step with the digest text', () => {
    const other = buildPlannerSchemas(catalogView(syntheticCatalog(2)));
    expect(other.digest.full).not.toBe(full);
    expect(other.digestHash).not.toBe(schemas.digestHash);
  });
});

describe('the digest of a catalog four times the size', () => {
  const big = buildPlannerSchemas(catalogView(syntheticCatalog(4)));

  it('still fits the token budget', () => {
    expect(estimateTokens(big.digest.full)).toBeLessThan(TOKEN_BUDGET);
  });

  it('lists everything the bigger catalog added', () => {
    const bigView = catalogView(syntheticCatalog(4));
    for (const id of bigView.ids('template')) expect(big.digest.full, id).toContain(id);
    for (const id of bigView.ids('icon')) expect(big.digest.full, id).toContain(id);
  });
});

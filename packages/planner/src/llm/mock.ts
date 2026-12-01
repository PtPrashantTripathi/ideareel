import type { CatalogView } from '@ideareel/catalog';
import type { Storyboard } from '@ideareel/contracts';
import { storyboardToWire } from '../core/index.ts';
import { createScriptedClient, type ScriptedClient } from './scripted.ts';

// A mock model for offline runs (the CLI's --llm mock, and the end-to-end tests): it "writes" the video that an existing storyboard
// already is. The script call returns the storyboard's script, and every scene call (stage, repair, revise, fit) returns that scene's
// own staging, so a whole plan runs without a key, a network or a cent, and ends with the same storyboard the mock was made from.

/** The scene a label names: "s3" -> 2. */
const sceneIndex = (label: string): number => Number(/^s(\d+)$/.exec(label)?.[1] ?? Number.NaN) - 1;

export function createStoryboardMock(storyboard: Storyboard, view: CatalogView): ScriptedClient {
  const wire = storyboardToWire(storyboard, view);
  return createScriptedClient([
    { stage: 'script', respond: { json: wire.script } },
    {
      stage: ['stage', 'repair', 'revise', 'fit'],
      respond: (req) => {
        const body = wire.scenes[sceneIndex(req.label)];
        if (body === undefined) throw new Error(`mock model: the storyboard has no scene "${req.label}" (it has ${wire.scenes.length} scenes)`);
        return { json: body };
      },
    },
  ]);
}

import type { PlannerDiag } from './core/index.ts';
import { finishEdit, loadProject, resolveScene, restageScene, rewriteScene, type RewriteResult } from './edit.ts';
import { PlanFailedError } from './llm/errors.ts';
import { repairScenes, type RepairState } from './repair.ts';
import { finishRun, openRun, provenanceOf, type Run } from './run.ts';
import { sceneIdOf } from './stages/scene.ts';
import type { PlanOptions, PlanResult } from './types.ts';

// revise and restage: change ONE scene of an existing storyboard (docs/design/01 section 9, algorithm H).
//   revise   REWRITE: the model restages the scene as an instruction says and may change its wording ("make it funnier");
//   restage  STAGE: the wording stays, the model chooses the layout, camera and beats again.
// Only the named scene is sent to the model and only it is replaced in storyboard.json (its hash changes, every other scene is
// byte-identical); the whole video is validated again afterwards, so a rewrite that clashes with a neighbour shows up in the report.
// An unscoped revise is an error: rewriting the whole video is a new plan. Locked scenes are left alone unless `force`.

export type ReviseOptions = PlanOptions & { instruction: string; scene: string; force?: boolean };
export type RestageOptions = PlanOptions & { scene: string; force?: boolean };

type Edit = (run: Run, state: RepairState, index: number) => Promise<RewriteResult>;

async function editScene(opts: PlanOptions, kind: 'revise' | 'restage', scene: string, force: boolean, edit: Edit): Promise<PlanResult> {
  const run = openRun(opts, kind);
  const { ctx } = run;
  const loaded = loadProject(run.files);
  const index = resolveScene(loaded.storyboard, scene);
  const id = sceneIdOf(index);

  if (loaded.state.locked[index] === true) {
    if (!force) {
      const skipped: PlannerDiag = { level: 'warn', code: 'SCENE_LOCKED', msg: `${id} is locked (locked: true), so nothing was changed; use --force to ${kind} it anyway`, scene: id, ref: id };
      return finishRun(run, { storyboard: loaded.storyboard, status: 'stopped', diags: [skipped], unchanged: true });
    }
    loaded.state.locked[index] = false; // a forced edit is repaired like any other scene; the stored file keeps the lock
  }

  ctx.emit({ event: 'plan', stage: 'stage', status: 'start', scene: id, detail: kind });
  const answer = await edit(run, loaded.state, index);
  if (!answer.adopted) {
    const why = answer.diags.find((d) => d.level === 'error')?.msg ?? 'no usable answer';
    throw new PlanFailedError(`the model's answer for ${id} could not be used (${why}); the storyboard is unchanged`, answer.diags);
  }
  ctx.emit({ event: 'plan', stage: 'stage', status: 'done', scene: id });

  const edited = new Set([index]);
  ctx.emit({ event: 'plan', stage: 'repair', status: 'start', scene: id });
  const assessment = await repairScenes(ctx, loaded.state, { provenance: provenanceOf(run), only: edited });
  ctx.emit({ event: 'plan', stage: 'repair', status: 'done', scene: id });
  return finishEdit(run, loaded, assessment, edited, answer.diags);
}

export async function revise(opts: ReviseOptions): Promise<PlanResult> {
  if (opts.instruction.trim() === '') throw new Error('the instruction is empty: say what to change, for example "s3: make it funnier"');
  return editScene(opts, 'revise', opts.scene, opts.force === true, (run, state, index) => rewriteScene(run, state, index, opts.instruction, 'revise'));
}

export async function restage(opts: RestageOptions): Promise<PlanResult> {
  return editScene(opts, 'restage', opts.scene, opts.force === true, (run, state, index) => restageScene(run, state, index));
}

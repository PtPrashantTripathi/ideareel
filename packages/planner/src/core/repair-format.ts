// The error list a repair prompt shows (docs/design/01 algorithm E): one line per finding, "[E4 shots[1].beats[2].at] undefined anchor a7;
// allowed: a1, a2, a3". E is the severity (E error, W warning, I info), the digit the validation layer, then the JSON path.
import { layerOf } from './codes.ts';
import type { PlannerDiag } from './types.ts';

const LEVEL_LETTER = { error: 'E', warn: 'W', info: 'I' } as const;

export function formatRepairErrors(diags: readonly PlannerDiag[]): string {
  return diags
    .map((d) => {
      const layer = layerOf(d.code);
      const where = d.path ?? d.scene ?? '';
      const head = `${LEVEL_LETTER[d.level]}${layer ?? ''}${where === '' ? '' : ` ${where}`}`;
      const allowed = d.allowed && d.allowed.length > 0 ? `; allowed: ${d.allowed.join(', ')}` : '';
      return `[${head}] ${d.msg}${allowed}`;
    })
    .join('\n');
}

import type { CatalogView } from './catalog.ts';

// credits.txt for one video: lists ONLY the assets it actually uses, and only those that are third-party
// (anything not authored in this repo) or that require attribution. Original CC0 assets need no credit.

export function creditsText(view: CatalogView, usedIds: readonly string[]): string {
  const lines: string[] = [];
  for (const id of [...new Set(usedIds)].sort()) {
    const m = view.get(id);
    if (!m) continue;
    const third = m.source !== 'original';
    if (!third && !m.attribution_required) continue;
    const credit = m.attribution_text ?? `${m.description_for_llm.replace(/\.$/, '')} by ${m.author}`;
    lines.push(`- ${credit} (${m.license}) - ${m.source}`);
  }
  const header = 'Made with ideareel. Third-party assets used in this video:';
  return lines.length === 0 ? 'Made with ideareel. No third-party assets credited.\n' : `${header}\n${lines.join('\n')}\n`;
}

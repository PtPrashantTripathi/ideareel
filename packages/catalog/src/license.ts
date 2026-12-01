import type { ManifestBase } from './manifest.ts';

// Licence policy (docs/LICENSES.md). The build FAILS on anything outside the allow-list: this repo may be shared online,
// so no non-commercial (NC), no-derivatives (ND), share-alike (SA), GPL-family or unknown licences, and nothing without
// a source and an author. Attribution-required licences must carry the text to credit.

export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  'CC0-1.0',
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'OFL-1.1',
  'CC-BY-4.0',
  'LicenseRef-ideareel-original',
]);

/** Allowed ONLY in a user's gitignored folder; never exported and never valid for assets committed in this repo. */
export const USER_SUPPLIED_LICENSE = 'LicenseRef-user-supplied';

export const ATTRIBUTION_REQUIRED_LICENSES: ReadonlySet<string> = new Set(['CC-BY-4.0']);

/** Problems with one manifest's licence metadata; empty when it is fine. */
export function licenseProblems(m: ManifestBase): string[] {
  const problems: string[] = [];
  if (!ALLOWED_LICENSES.has(m.license)) {
    problems.push(
      m.license === USER_SUPPLIED_LICENSE
        ? `${m.id}: user-supplied assets cannot be committed to the repo catalog`
        : `${m.id}: licence "${m.license}" is not on the allow-list (${[...ALLOWED_LICENSES].join(', ')})`,
    );
  }
  if (!m.redistributable) problems.push(`${m.id}: assets in the repo catalog must be redistributable`);
  if (ATTRIBUTION_REQUIRED_LICENSES.has(m.license) && (!m.attribution_required || !m.attribution_text)) {
    problems.push(`${m.id}: ${m.license} requires attribution_required: true and an attribution_text`);
  }
  if (m.attribution_required && !m.attribution_text) problems.push(`${m.id}: attribution_required but no attribution_text`);
  return problems;
}

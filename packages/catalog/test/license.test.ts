import { describe, expect, it } from 'vitest';
import { ALLOWED_LICENSES, licenseProblems } from '../src/license.ts';
import type { ManifestBase } from '../src/manifest.ts';

const base: ManifestBase = {
  id: 'icon.test.thing',
  kind: 'icon',
  schemaVersion: 1,
  version: '1',
  tags: [],
  description_for_llm: 'A test asset.',
  license: 'CC0-1.0',
  source: 'https://example.com/asset',
  author: 'Someone',
  attribution_required: false,
  redistributable: true,
  files: [],
};
const with_ = (patch: Partial<ManifestBase>): ManifestBase => ({ ...base, ...patch });

describe('licence policy', () => {
  it('accepts every allow-listed licence', () => {
    for (const license of ALLOWED_LICENSES) {
      const patch = license === 'CC-BY-4.0' ? { license, attribution_required: true, attribution_text: 'Thing by Someone' } : { license };
      expect(licenseProblems(with_(patch))).toEqual([]);
    }
  });

  it('rejects non-commercial, no-derivatives, share-alike, GPL-family and unknown licences', () => {
    for (const license of ['CC-BY-NC-4.0', 'CC-BY-ND-4.0', 'CC-BY-SA-4.0', 'GPL-3.0-or-later', 'AGPL-3.0', 'Proprietary', 'UNKNOWN', 'custom']) {
      expect(licenseProblems(with_({ license })).join(), license).toMatch(/not on the allow-list/);
    }
  });

  it('keeps user-supplied assets out of the repo catalog', () => {
    expect(licenseProblems(with_({ license: 'LicenseRef-user-supplied' })).join()).toMatch(/user-supplied assets cannot be committed/);
  });

  it('requires redistributable assets', () => {
    expect(licenseProblems(with_({ redistributable: false })).join()).toMatch(/must be redistributable/);
  });

  it('requires attribution text for CC-BY and whenever attribution is required', () => {
    expect(licenseProblems(with_({ license: 'CC-BY-4.0' })).join()).toMatch(/requires attribution_required: true/);
    expect(licenseProblems(with_({ license: 'CC-BY-4.0', attribution_required: true })).join()).toMatch(/attribution_text/);
    expect(licenseProblems(with_({ attribution_required: true })).join()).toMatch(/no attribution_text/);
    expect(licenseProblems(with_({ license: 'CC-BY-4.0', attribution_required: true, attribution_text: 'x by y' }))).toEqual([]);
  });
});

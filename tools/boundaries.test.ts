import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Dependency rules from docs/ARCHITECTURE.md, enforced here (and by eslint no-restricted-imports):
//   catalog imports nothing internal; contracts -> catalog; planner/audio/compiler -> contracts + catalog
//   (and never each other); renderer -> contracts + catalog; cli/web may import more.
//   remotion/react/@fontsource only in renderer; @anthropic-ai/sdk only in planner; process.env only in cli.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = path.join(root, 'packages');

const ALLOWED_INTERNAL: Record<string, string[]> = {
  catalog: [],
  contracts: ['catalog'],
  planner: ['contracts', 'catalog'],
  audio: ['contracts', 'catalog'],
  compiler: ['contracts', 'catalog'],
  renderer: ['contracts', 'catalog'],
  cli: ['contracts', 'catalog', 'planner', 'audio', 'compiler', 'renderer', 'web'],
  web: ['contracts', 'catalog'],
};

const RENDERER_ONLY = [/^remotion$/, /^@remotion\//, /^react$/, /^react-dom$/, /^@fontsource\//];
const PLANNER_ONLY = [/^@anthropic-ai\/sdk(\/|$)/];

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'generated') out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function importsOf(source: string): string[] {
  const specs: string[] = [];
  const patterns = [/\bfrom\s+['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /\bimport\s+['"]([^'"]+)['"]/g, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g];
  for (const re of patterns) for (const m of source.matchAll(re)) if (m[1]) specs.push(m[1]);
  return specs;
}

const packageNames = readdirSync(packagesDir).filter((d) => existsSync(path.join(packagesDir, d, 'package.json')));

describe('workspace layout', () => {
  it('has the expected packages', () => {
    expect(packageNames).toEqual(expect.arrayContaining(['catalog', 'contracts', 'planner', 'audio', 'compiler', 'renderer', 'cli']));
  });

  it.each(packageNames)('%s is a private ESM workspace package exporting its TypeScript source', (name) => {
    const pkg = JSON.parse(readFileSync(path.join(packagesDir, name, 'package.json'), 'utf8')) as Record<string, unknown>;
    expect(pkg.name).toBe(`@ideareel/${name}`);
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe('module');
    expect(JSON.stringify(pkg.exports)).toContain('./src/');
  });
});

describe('dependency boundaries', () => {
  it.each(packageNames)('%s only depends on and imports what the architecture allows', (name) => {
    const allowed = new Set(ALLOWED_INTERNAL[name] ?? []);
    const pkg = JSON.parse(readFileSync(path.join(packagesDir, name, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    const specs = [
      ...declared,
      ...sourceFiles(path.join(packagesDir, name)).flatMap((f) => importsOf(readFileSync(f, 'utf8'))),
    ];

    const violations: string[] = [];
    for (const spec of specs) {
      const internal = /^@ideareel\/([a-z]+)/.exec(spec)?.[1];
      if (internal && internal !== name && !allowed.has(internal)) violations.push(`${name} must not use @ideareel/${internal}`);
      if (name !== 'renderer' && RENDERER_ONLY.some((re) => re.test(spec))) violations.push(`${name} must not use ${spec} (renderer only)`);
      if (name !== 'planner' && PLANNER_ONLY.some((re) => re.test(spec))) violations.push(`${name} must not use ${spec} (planner only)`);
    }
    expect(violations).toEqual([]);
  });

  it.each(packageNames.filter((n) => n !== 'cli'))('%s never reads process.env (only the CLI does)', (name) => {
    const offenders = sourceFiles(path.join(packagesDir, name, 'src')).filter((f) => /\bprocess\.env\b/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(root, f))).toEqual([]);
  });
});

// ESLint flat config. Two jobs beyond basic hygiene:
//  1. import boundaries between packages (mirrored by tools/boundaries.test.ts, which is the hard gate);
//  2. frame-purity rules for renderer code that runs once per frame (a frame must be a pure function of its
//     frame number, otherwise parallel Chrome tabs render different pictures and the video flickers).
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

const RENDERER_ONLY = ['remotion', '@remotion/*', 'react', 'react-dom', '@fontsource/*'];
const PLANNER_ONLY = ['@anthropic-ai/sdk', '@anthropic-ai/sdk/*'];

const ban = (group, message) => ({ group, message });

// What each package may import from the workspace (everything else under @ideareel/* is banned).
const INTERNAL = ['catalog', 'contracts', 'planner', 'audio', 'compiler', 'renderer', 'cli', 'web'];
const ALLOWED = {
  catalog: [],
  contracts: ['catalog'],
  planner: ['contracts', 'catalog'],
  audio: ['contracts', 'catalog'],
  compiler: ['contracts', 'catalog'],
  renderer: ['contracts', 'catalog'],
  cli: ['contracts', 'catalog', 'planner', 'audio', 'compiler', 'renderer', 'web'],
  web: ['contracts', 'catalog'],
};

const importBoundaryBlocks = INTERNAL.map((name) => {
  const forbiddenInternal = INTERNAL.filter((other) => other !== name && !ALLOWED[name].includes(other));
  const patterns = [
    ...(forbiddenInternal.length > 0
      ? [ban(forbiddenInternal.map((o) => `@ideareel/${o}`).concat(forbiddenInternal.map((o) => `@ideareel/${o}/*`)), `@ideareel/${name} must not import this package (see docs/ARCHITECTURE.md dependency rules)`)]
      : []),
    ...(name === 'renderer' ? [] : [ban(RENDERER_ONLY, 'remotion, react and fontsource may only be imported from packages/renderer')]),
    ...(name === 'planner' ? [] : [ban(PLANNER_ONLY, '@anthropic-ai/sdk may only be imported from packages/planner')]),
  ];
  return {
    files: [`packages/${name}/**/*.{ts,tsx}`],
    rules: patterns.length > 0 ? { 'no-restricted-imports': ['error', { patterns }] } : {},
  };
});

const PROCESS_ENV = {
  selector: "MemberExpression[object.name='process'][property.name='env']",
  message: 'Only packages/cli reads process.env; pass configuration down as parameters.',
};

const FRAME_PURITY_SELECTORS = [
  PROCESS_ENV,
  { selector: "NewExpression[callee.name='Date']", message: 'Frame purity: no Date; derive time from the frame number.' },
  { selector: "CallExpression[callee.object.name='Date']", message: 'Frame purity: no Date.now(); derive time from the frame number.' },
  { selector: "Property[key.name=/^(transition|transitionProperty|transitionDuration|animation|animationName|animationDuration)$/]", message: 'Frame purity: no CSS transitions/animations; drive style from useCurrentFrame().' },
];

export default defineConfig([
  {
    ignores: ['**/node_modules/**', '**/generated/**', '.ideareel/**', 'videos/**', 'coverage/**', '.pnpm-store/**', '.pnpm-cache/**', 'fixtures/**'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      eqeqeq: ['error', 'always'],
    },
  },
  ...importBoundaryBlocks,
  // Only the CLI may read process.env.
  {
    files: ['packages/!(cli)/src/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', PROCESS_ENV] },
  },
  // Renderer code that runs per frame must be pure.
  {
    files: ['packages/renderer/src/{templates,backgrounds,rig,compositions,captions,overlays}/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...FRAME_PURITY_SELECTORS],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Frame purity: use random(seed) from remotion or a seeded noise function.' },
        { object: 'performance', property: 'now', message: 'Frame purity: no wall-clock time.' },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'setTimeout', message: 'Frame purity: no timers.' },
        { name: 'setInterval', message: 'Frame purity: no timers.' },
        { name: 'requestAnimationFrame', message: 'Frame purity: no animation frames; use useCurrentFrame().' },
        { name: 'fetch', message: 'Frame purity: no network in frame code; pass data as props.' },
      ],
    },
  },
]);

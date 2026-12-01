import { ApiError } from './http.ts';
import { isProjectSlug } from './projects.ts';
import { isRecord } from './util.ts';

// The command whitelist behind POST /api/runs. The request names a command and its arguments; this module validates every one of them
// and builds the argv itself. Request data only ever becomes a single argv element (the child is spawned without a shell), a value that
// is not in the table is refused, and the idea cannot start with a hyphen, so no request can add a flag the table does not list.

type Rule =
  | { kind: 'int'; min: number; max: number }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'slug' }
  | { kind: 'flag' };

interface ArgDef {
  name: string;
  flag: string;
  rule: Rule;
}

interface CommandDef {
  /** takes the idea as its first positional argument */
  idea: boolean;
  /** works on an existing project (`-p <slug>`); make and plan create their own */
  project: boolean;
  /** in the order they appear on the command line */
  args: ArgDef[];
}

const FORMATS = ['both', '16:9', '9:16'] as const;
const STYLES = ['explainer', 'cartoon', 'mixed'] as const;

const IDEA_MAX_CHARS = 600;
/** A new project's name: the CLI adds the date itself. Starts with a letter or digit so it can never read as an option. */
const NEW_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

const seconds: ArgDef = { name: 'seconds', flag: '--seconds', rule: { kind: 'int', min: 60, max: 180 } };
const style: ArgDef = { name: 'style', flag: '--style', rule: { kind: 'enum', values: STYLES } };
const formats: ArgDef = { name: 'formats', flag: '--formats', rule: { kind: 'enum', values: FORMATS } };
const slug: ArgDef = { name: 'slug', flag: '--slug', rule: { kind: 'slug' } };
const flag = (name: string, option: string): ArgDef => ({ name, flag: option, rule: { kind: 'flag' } });

const COMMANDS = new Map<string, CommandDef>([
  [
    'make',
    {
      idea: true,
      project: false,
      args: [
        seconds,
        style,
        formats,
        { name: 'engine', flag: '--engine', rule: { kind: 'enum', values: ['say', 'kokoro'] } },
        slug,
        { name: 'maxCost', flag: '--max-cost', rule: { kind: 'number', min: 0.1, max: 20 } },
        flag('yes', '--yes'),
        flag('render', '--render'),
      ],
    },
  ],
  ['plan', { idea: true, project: false, args: [seconds, style, slug, { name: 'stopAfter', flag: '--stop-after', rule: { kind: 'enum', values: ['script', 'stage'] } }] }],
  ['validate', { idea: false, project: true, args: [] }],
  ['compile', { idea: false, project: true, args: [] }],
  ['qa', { idea: false, project: true, args: [] }],
  ['status', { idea: false, project: true, args: [] }],
  ['voice', { idea: false, project: true, args: [{ name: 'engine', flag: '--engine', rule: { kind: 'enum', values: ['say', 'kokoro', 'fake'] } }] }],
  ['check', { idea: false, project: true, args: [formats] }],
  ['render', { idea: false, project: true, args: [formats, flag('draft', '--draft'), flag('allowDevVoice', '--allow-dev-voice')] }],
]);

export interface CommandSpec {
  command: string;
  /** the project directory name the command works on, when it is known up front */
  project: string | null;
  /** everything after `node <script>` */
  argv: string[];
}

const refuse = (code: string, message: string): ApiError => new ApiError(400, code, message);
/** A key the client made up, shown back safely: short and escaped. */
const shown = (key: string): string => JSON.stringify(key.length > 40 ? `${key.slice(0, 40)}...` : key);

function checkKeys(object: Record<string, unknown>, allowed: readonly string[], where: string): void {
  const unknown = Object.keys(object).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw refuse('unknown_argument', `${where} does not take ${shown(unknown)} (allowed: ${allowed.join(', ') || 'nothing'})`);
}

function ideaOf(value: unknown): string {
  if (typeof value !== 'string') throw refuse('invalid_argument', 'idea must be text');
  const idea = value.trim();
  if (idea === '') throw refuse('invalid_argument', 'idea may not be empty');
  if (idea.length > IDEA_MAX_CHARS) throw refuse('invalid_argument', `idea is ${idea.length} characters; the limit is ${IDEA_MAX_CHARS}`);
  if (idea.startsWith('-')) throw refuse('invalid_argument', 'idea may not start with "-" (it would read as a command-line option); start with a word');
  // line breaks and tabs are ordinary in pasted text; any other control character (NUL above all) has no business in a command line
  if (/\p{Cc}/u.test(idea.replace(/[\t\n\r]/g, ' '))) throw refuse('invalid_argument', 'idea may not contain control characters');
  return idea;
}

function argvOf(def: ArgDef, value: unknown): string[] {
  const { name, rule } = def;
  switch (rule.kind) {
    case 'flag':
      if (typeof value !== 'boolean') throw refuse('invalid_argument', `${name} must be true or false`);
      return value ? [def.flag] : [];
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < rule.min || value > rule.max) {
        throw refuse('invalid_argument', `${name} must be a whole number from ${rule.min} to ${rule.max}`);
      }
      return [def.flag, String(value)];
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < rule.min || value > rule.max) {
        throw refuse('invalid_argument', `${name} must be a number from ${rule.min} to ${rule.max}`);
      }
      return [def.flag, String(value)];
    case 'enum':
      if (typeof value !== 'string' || !rule.values.includes(value)) throw refuse('invalid_argument', `${name} must be one of: ${rule.values.join(', ')}`);
      return [def.flag, value];
    case 'slug':
      if (typeof value !== 'string' || !NEW_SLUG.test(value)) {
        throw refuse('invalid_argument', `${name} must be 1-40 characters: lower-case letters, digits and hyphens, starting with a letter or digit`);
      }
      return [def.flag, value];
  }
}

/**
 * Validates a POST /api/runs body and returns the command line to run. `projectExists` tells whether a well-formed project name
 * names a real project (the caller owns the file system, this module stays pure).
 */
export function buildCommand(body: Record<string, unknown>, projectExists: (slug: string) => boolean): CommandSpec {
  checkKeys(body, ['command', 'project', 'args'], 'the request');
  const name = body.command;
  const def = typeof name === 'string' ? COMMANDS.get(name) : undefined;
  if (typeof name !== 'string' || def === undefined) {
    throw refuse('unknown_command', `command must be one of: ${[...COMMANDS.keys()].join(', ')}`);
  }

  let project: string | null = null;
  if (def.project) {
    if (typeof body.project !== 'string' || !isProjectSlug(body.project)) throw refuse('invalid_project', `${name} needs "project": a project name such as 20261130-my-video`);
    if (!projectExists(body.project)) throw new ApiError(404, 'project_not_found', `there is no project ${shown(body.project)}`);
    project = body.project;
  } else if (body.project !== undefined) {
    throw refuse('unknown_argument', `${name} creates its own project; do not send "project"`);
  }

  const rawArgs = body.args === undefined ? {} : body.args;
  if (!isRecord(rawArgs)) throw refuse('invalid_argument', 'args must be an object');
  checkKeys(rawArgs, [...(def.idea ? ['idea'] : []), ...def.args.map((a) => a.name)], `${name}`);

  const argv = [name];
  if (def.idea) {
    if (rawArgs.idea === undefined) throw refuse('invalid_argument', `${name} needs args.idea`);
    argv.push(ideaOf(rawArgs.idea));
  }
  if (project !== null) argv.push('-p', project);
  for (const arg of def.args) {
    const value = rawArgs[arg.name];
    if (value !== undefined) argv.push(...argvOf(arg, value));
  }
  argv.push('--json');
  return { command: name, project, argv };
}

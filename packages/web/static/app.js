// ideareel local page. Plain JavaScript, no build step, no framework. It talks only to this server (same origin, 127.0.0.1) and holds no
// pipeline logic: every action starts a CLI run through POST /api/runs and renders the JSON-lines events the CLI prints.
// All text reaches the DOM through textContent / text nodes (never innerHTML), so storyboard text cannot inject markup.

const app = document.getElementById('app');

// ------------------------------------------------------------------ tiny DOM helper

const BOOLEAN_PROPS = new Set(['checked', 'disabled', 'open', 'controls', 'selected', 'readOnly']);

/** h('div', { class: 'x', onClick: fn }, child, 'text', [more children]) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') el.value = value;
    else if (BOOLEAN_PROPS.has(key)) el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'object' && 'nodeType' in child ? child : document.createTextNode(String(child)));
  }
  return el;
}

const clear = (el) => el.replaceChildren();
const fmtSeconds = (s) => (s === null || s === undefined ? '-' : `${s.toFixed(1)} s`);
const fmtUsd = (v) => `$${v.toFixed(2)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ------------------------------------------------------------------ API

class SessionError extends Error {}
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) throw new SessionError('no session');
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403 && data === null) throw new SessionError('forbidden');
    throw new ApiError(data?.error?.message ?? `${response.status} ${response.statusText}`, response.status);
  }
  return data;
}

// ------------------------------------------------------------------ state

const state = {
  info: null,
  projects: [],
  project: null, // detail of the open project: { summary, storyboard, markdown, report, timeline, files, gates }
  edits: new Map(), // line id -> edited text (only lines that differ from the stored text)
  run: null, // the run being watched (see watchRun)
  toast: null,
};

const EXIT_MESSAGES = {
  1: 'Something unexpected went wrong. The log below has the details.',
  2: 'The storyboard still has problems. It was saved, so you can fix the lines below.',
  3: 'The model declined to write this one. Try rephrasing the idea.',
  4: 'The video did not come out close enough to the length you asked for.',
  5: 'The spending cap was reached, so the run stopped. Nothing more was charged.',
  6: 'Something this step needs is missing (for example the API key, a browser, or an earlier step).',
  7: 'A quality check failed. The details are listed below.',
  8: 'This step needs an approval that was not given.',
};

// ------------------------------------------------------------------ run watching

const STEP_TITLES = {
  script: 'Write the script',
  stage: 'Stage the scenes',
  check: 'Check and repair',
  voice: 'Record the voice',
  compile: 'Time everything to the voice',
  review: 'Ready for your review',
  checkLayout: 'Check the layout',
  audio: 'Master the audio',
  qa: 'Quality checks',
};

function newRun(id, command) {
  const order = {
    make: ['script', 'stage', 'check', 'voice', 'compile', 'review'],
    plan: ['script', 'stage', 'check'],
    voice: ['voice'],
    compile: ['compile'],
    check: ['checkLayout'],
    render: [],
    qa: ['qa'],
    validate: ['check'],
  }[command] ?? [];
  return {
    id,
    command,
    project: null,
    status: 'running',
    exitCode: null,
    steps: order.map((key) => ({ key, title: STEP_TITLES[key] ?? key, status: 'waiting', detail: '', pct: null })),
    cost: null,
    diags: [],
    log: [],
    result: {},
  };
}

function step(run, key, title) {
  let found = run.steps.find((s) => s.key === key);
  if (!found) {
    found = { key, title: title ?? STEP_TITLES[key] ?? key, status: 'waiting', detail: '', pct: null };
    run.steps.push(found);
  }
  return found;
}

function activate(run, key, detail, title) {
  for (const s of run.steps) if (s.status === 'running' && s.key !== key) s.status = 'done';
  const s = step(run, key, title);
  s.status = 'running';
  if (detail !== undefined) s.detail = detail;
  return s;
}

/** Fold one CLI event into the run's progress model. */
function applyEvent(run, e) {
  run.log.push(e);
  if (run.log.length > 400) run.log.shift();
  switch (e.event) {
    case 'created':
      run.project = String(e.project ?? '').split('/').pop() || run.project;
      break;
    case 'plan': {
      const key = e.stage === 'script' ? 'script' : e.stage === 'stage' ? 'stage' : e.stage === 'fit' ? 'compile' : 'check';
      if (e.status === 'start') activate(run, key, e.scene ? `scene ${e.scene}` : e.detail ?? '');
      else {
        const s = step(run, key);
        s.status = 'done';
        if (e.scene) s.detail = `scene ${e.scene} done`;
      }
      break;
    }
    case 'cost':
      run.cost = { usd: e.usd, calls: e.calls, cacheReadTokens: e.cacheReadTokens };
      break;
    case 'diag':
      run.diags.push(e);
      break;
    case 'validate':
      run.diags.push(...(e.diags ?? []));
      activate(run, 'check', e.ok ? 'no errors' : `${plural(e.errors ?? 0, 'error')}`);
      if (e.ok) step(run, 'check').status = 'done';
      break;
    case 'line': {
      const s = activate(run, 'voice', '');
      s.count = (s.count ?? 0) + 1;
      s.detail = plural(s.count, 'line') + (e.cached ? ' (some cached)' : '');
      break;
    }
    case 'voice':
      step(run, 'voice').status = 'done';
      step(run, 'voice').detail = `${e.synthesized} recorded, ${e.cached} reused`;
      run.result.voice = e;
      break;
    case 'compile':
      step(run, 'compile').status = 'done';
      step(run, 'compile').detail = `${(e.seconds ?? 0).toFixed(1)} s`;
      run.diags.push(...(e.diags ?? []));
      run.result.compile = e;
      break;
    case 'check':
      step(run, 'checkLayout').status = e.issues?.length ? 'failed' : 'done';
      step(run, 'checkLayout').detail = e.issues?.length ? plural(e.issues.length, 'layout issue') : 'no layout issues';
      run.result.check = e;
      break;
    case 'progress': {
      const s = activate(run, `render-${e.label}`, '', `Render ${e.label}`);
      s.pct = e.pct;
      s.detail = `${e.pct}%`;
      break;
    }
    case 'render':
      for (const s of run.steps) if (s.key.startsWith('render-')) { s.status = 'done'; s.pct = 100; s.detail = 'done'; }
      run.result.render = e;
      break;
    case 'qa':
      step(run, 'qa').status = e.ok ? 'done' : 'failed';
      run.result.qa = e;
      break;
    case 'review':
      step(run, 'review').status = 'done';
      run.result.review = e;
      break;
    case 'exit':
      run.exitCode = e.code;
      run.status = e.code === 0 ? 'done' : 'failed';
      for (const s of run.steps) if (s.status === 'running') s.status = e.code === 0 ? 'done' : 'failed';
      break;
    default:
      break;
  }
}

/** Start watching a run's event stream. `onChange` is called after every event; resolves when the run exits. */
function watchRun(info, onChange) {
  const run = newRun(info.id, info.command);
  run.project = info.project ?? null;
  state.run = run;
  return new Promise((resolve) => {
    const source = new EventSource(`/api/runs/${encodeURIComponent(info.id)}/events`);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      source.close();
      resolve(run);
    };
    source.onmessage = (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      applyEvent(run, event);
      onChange(run);
      if (event.event === 'exit') finish();
    };
    source.onerror = async () => {
      // the stream closes by itself when the process has exited; make sure we do not reconnect forever
      source.close();
      if (finished) return;
      try {
        const current = await api(`/api/runs/${encodeURIComponent(info.id)}`);
        if (current.status !== 'running') {
          applyEvent(run, { event: 'exit', code: current.exitCode ?? 1 });
          onChange(run);
          finish();
        }
      } catch {
        applyEvent(run, { event: 'exit', code: 1 });
        onChange(run);
        finish();
      }
    };
  });
}

async function startRun(command, args, project, onChange) {
  const info = await api('/api/runs', { method: 'POST', body: { command, ...(project ? { project } : {}), args } });
  return watchRun({ id: info.id, command, project: project ?? null }, onChange);
}

// ------------------------------------------------------------------ shared view pieces

function toast(message, bad = false) {
  state.toast = { message, bad };
  renderToast();
  setTimeout(() => {
    if (state.toast?.message === message) {
      state.toast = null;
      renderToast();
    }
  }, 6000);
}

function renderToast() {
  document.querySelector('.toast')?.remove();
  if (state.toast) document.body.append(h('div', { class: `toast${state.toast.bad ? ' bad' : ''}`, role: 'status' }, state.toast.message));
}

function topbar(extra) {
  return h(
    'div',
    { class: 'topbar' },
    h('button', { class: 'brand', onClick: () => navigate('#/') }, h('img', { src: '/favicon.svg', alt: '' }), 'ideareel'),
    h('div', { class: 'spacer' }),
    extra,
  );
}

function statusPill(stage, label) {
  const cls = stage === 'fresh' ? 'ok' : stage === 'stale' ? 'warn' : 'muted';
  const text = stage === 'fresh' ? 'ready' : stage === 'stale' ? 'out of date' : 'not yet';
  return h('span', { class: `pill ${cls}` }, `${label}: ${text}`);
}

function runPanel(run) {
  const failed = run.status === 'failed';
  const panel = h('div', { class: 'card' });
  panel.append(
    h('h2', null, run.status === 'running' ? 'Working on it...' : failed ? 'That did not finish' : 'Done'),
    h('p', { class: 'sub' }, run.cost ? `${plural(run.cost.calls, 'model call')}, about ${fmtUsd(run.cost.usd)} so far.` : run.status === 'running' ? 'This page updates as each step finishes.' : ''),
  );
  if (failed) panel.append(h('div', { class: 'banner bad' }, EXIT_MESSAGES[run.exitCode] ?? `The run stopped with code ${run.exitCode}.`));
  const list = h('ul', { class: 'steps' });
  for (const s of run.steps) {
    list.append(
      h(
        'li',
        { class: `step ${s.status}` },
        h('span', { class: 'dot' }, s.status === 'done' ? '✓' : s.status === 'failed' ? '!' : ''),
        h('div', null, h('div', null, s.title), s.pct !== null ? h('div', { class: 'bar' }, (() => { const fill = h('div'); fill.style.width = `${s.pct}%`; return fill; })()) : null),
        h('span', { class: 'detail' }, s.detail),
      ),
    );
  }
  panel.append(list);
  const problems = run.diags.filter((d) => d.level === 'error' || d.level === 'warn').slice(0, 12);
  if (problems.length > 0) {
    panel.append(h('h3', null, 'Things to look at'));
    panel.append(diagList(problems));
  }
  panel.append(
    h(
      'details',
      { class: 'log' },
      h('summary', null, `Technical log (${run.log.length} events)`),
      h('pre', { class: 'log' }, run.log.map((e) => JSON.stringify(e).slice(0, 400)).join('\n')),
    ),
  );
  if (run.status === 'running') {
    panel.append(h('div', { class: 'actions' }, h('button', { class: 'btn ghost small', onClick: () => cancelRun(run) }, 'Cancel')));
  }
  return panel;
}

async function cancelRun(run) {
  try {
    await api(`/api/runs/${encodeURIComponent(run.id)}`, { method: 'DELETE' });
  } catch (e) {
    toast(`Could not cancel: ${e.message}`, true);
  }
}

function diagList(diags) {
  const box = h('div');
  for (const d of diags) {
    box.append(
      h('div', { class: 'diag' }, h('span', { class: `pill ${d.level === 'error' ? 'bad' : d.level === 'warn' ? 'warn' : 'muted'}` }, d.level), h('span', null, d.msg), d.ref ? h('code', null, d.ref) : null),
    );
  }
  return box;
}

// ------------------------------------------------------------------ home view

async function showHome() {
  state.project = null;
  state.edits.clear();
  let projects = [];
  try {
    projects = (await api('/api/projects')).projects;
  } catch (e) {
    if (e instanceof SessionError) return showSessionHelp();
    toast(`Could not list videos: ${e.message}`, true);
  }
  state.projects = projects;
  clear(app);
  const shell = h('div', { class: 'shell' }, topbar(null));
  if (state.info && !state.info.info.anthropicKeyPresent) {
    shell.append(
      h(
        'div',
        { class: 'banner' },
        h('b', null, 'No Anthropic API key found. '),
        'Writing a new video needs one: copy ',
        h('code', null, 'env.example'),
        ' to ',
        h('code', null, '.env'),
        ', add your key, and restart ',
        h('code', null, 'pnpm ideareel web'),
        '. You can still open, edit and render the videos below.',
      ),
    );
  }
  const slot = h('div');
  shell.append(h('div', { class: 'grid' }, makeCard(slot), projectsCard(projects)), slot);
  app.append(shell);
  paintRun(slot);
  resumeRun(slot, null);
}

function makeCard(runSlot) {
  const info = state.info.info;
  const idea = h('textarea', { id: 'idea', placeholder: 'For example: how a bill becomes law, explained for a teenager', maxlength: '600' });
  const seconds = h('select', { id: 'seconds' }, h('option', { value: '' }, 'Decide from my words'), [60, 90, 120, 150, 180].map((s) => h('option', { value: String(s) }, `${s} seconds`)));
  const style = h('select', { id: 'style' }, h('option', { value: '' }, 'Decide for me'), h('option', { value: 'explainer' }, 'Narrated explainer'), h('option', { value: 'cartoon', disabled: true }, 'Cartoon (needs characters, coming soon)'));
  const formats = h('select', { id: 'formats' }, h('option', { value: 'both' }, 'Both: 16:9 and 9:16'), h('option', { value: '16:9' }, '16:9 (landscape)'), h('option', { value: '9:16' }, '9:16 (portrait)'));
  const engines = (info.engines ?? ['say']).filter((id) => id !== 'fake');
  const voice = h('select', { id: 'engine' }, engines.map((id) => h('option', { value: id }, id === 'say' ? 'macOS voice (draft quality)' : id === 'kokoro' ? 'Kokoro (natural voice)' : id)));
  const render = h('input', { type: 'checkbox', id: 'render' });
  const button = h('button', { class: 'btn', onClick: () => submit() }, 'Make my video');
  if (!info.anthropicKeyPresent) button.disabled = true;

  async function submit() {
    const text = idea.value.trim();
    if (text.length === 0) return toast('Describe your idea first.', true);
    const args = { idea: text, formats: formats.value, engine: voice.value, yes: true };
    if (seconds.value) args.seconds = Number(seconds.value);
    if (style.value) args.style = style.value;
    if (render.checked) args.render = true;
    button.disabled = true;
    try {
      const run = await startRun('make', args, null, () => paintRun(runSlot));
      paintRun(runSlot);
      button.disabled = false;
      if (run.exitCode === 0 || run.exitCode === 2 || run.exitCode === 4) {
        if (run.project) navigate(`#/p/${encodeURIComponent(run.project)}`);
      }
    } catch (e) {
      button.disabled = false;
      if (e instanceof SessionError) return showSessionHelp();
      toast(e.message, true);
    }
  }

  return h(
    'div',
    { class: 'card' },
    h('h2', null, 'Make a video'),
    h('p', { class: 'sub' }, 'Describe an idea. Claude writes the script and the scenes, a free local voice reads it, and you get a finished video.'),
    h('label', { for: 'idea' }, 'Your idea'),
    idea,
    h('div', { class: 'row' }, h('div', null, h('label', { for: 'seconds' }, 'Length'), seconds), h('div', null, h('label', { for: 'style' }, 'Style'), style)),
    h('div', { class: 'row' }, h('div', null, h('label', { for: 'formats' }, 'Shape'), formats), h('div', null, h('label', { for: 'engine' }, 'Voice'), voice)),
    h('label', { class: 'check' }, render, 'Skip the review and render straight away'),
    h('p', { class: 'hint' }, `Usually about $1 to $1.50 per video with ${info.model}. It stops by itself at ${fmtUsd(info.maxCostUsd)}. Nothing is sent anywhere except your idea and the storyboard to the Anthropic API.`),
    h('div', { class: 'actions' }, button),
  );
}

function paintRun(slot) {
  clear(slot);
  if (state.run) slot.append(runPanel(state.run));
}

/** After a reload: re-attach to a run that is still going (its buffered events are replayed). */
async function resumeRun(slot, projectSlug) {
  let runs;
  try {
    runs = (await api('/api/runs')).runs;
  } catch {
    return;
  }
  const running = runs.find((r) => r.status === 'running' && (projectSlug ? r.project === projectSlug : r.project === null || r.command === 'make' || r.command === 'plan'));
  if (!running || state.run?.id === running.id) return;
  watchRun({ id: running.id, command: running.command, project: running.project }, () => paintRun(slot)).then((run) => {
    if (projectSlug && (run.exitCode === 0 || run.exitCode === 7)) showProject(projectSlug);
  });
}

function projectsCard(projects) {
  const card = h('div', { class: 'card' }, h('h2', null, 'Your videos'), h('p', { class: 'sub' }, 'Open one to read the script, edit lines, render, and watch.'));
  if (projects.length === 0) {
    card.append(h('div', { class: 'empty' }, 'Nothing here yet. Describe an idea on the left to make your first video.'));
    return card;
  }
  const list = h('div', { class: 'projects' });
  for (const p of projects) {
    list.append(
      h(
        'button',
        { class: 'project', onClick: () => navigate(`#/p/${encodeURIComponent(p.slug)}`) },
        h('h3', null, p.title || p.slug),
        h('div', { class: 'meta' }, [p.idea, p.actualSeconds !== null ? fmtSeconds(p.actualSeconds) : null].filter(Boolean).join(' · ')),
        h('div', { class: 'chips' }, statusPill(p.stages.voice, 'voice'), statusPill(p.stages.compile, 'timeline'), statusPill(p.stages.render, 'video'), p.runId ? h('span', { class: 'pill' }, 'running') : null),
      ),
    );
  }
  card.append(list);
  return card;
}

// ------------------------------------------------------------------ project view

async function showProject(slug) {
  let detail;
  try {
    detail = await api(`/api/projects/${encodeURIComponent(slug)}`);
  } catch (e) {
    if (e instanceof SessionError) return showSessionHelp();
    toast(`Could not open ${slug}: ${e.message}`, true);
    return navigate('#/');
  }
  detail.gates = await loadGates(slug, detail.summary.outputs);
  state.project = detail;
  state.edits.clear();
  paintProject();
}

async function loadGates(slug, outputs) {
  const gates = {};
  for (const [tag, label] of [['16x9', '16:9'], ['9x16', '9:16']]) {
    if (!outputs.some((name) => name.includes(`.${tag}.mp4`))) continue;
    try {
      const response = await fetch(`/media/${encodeURIComponent(slug)}/out/qa.${tag}.json`);
      if (response.ok) gates[label] = await response.json();
    } catch {
      /* no gates file yet */
    }
  }
  return gates;
}

function paintProject() {
  const { summary, storyboard, report } = state.project;
  clear(app);
  const shell = h('div', { class: 'shell' }, topbar(h('button', { class: 'btn secondary small', onClick: () => navigate('#/') }, 'All videos')));
  const runSlot = h('div');

  shell.append(
    h(
      'div',
      { class: 'titlebar' },
      h('div', null, h('h1', null, summary.title || summary.slug), h('div', { class: 'idea' }, summary.idea)),
      h('div', { class: 'spacer' }),
      h('div', { class: 'chips' }, statusPill(summary.stages.voice, 'voice'), statusPill(summary.stages.compile, 'timeline'), statusPill(summary.stages.render, 'video')),
    ),
    summaryCard(),
    runSlot,
  );
  if (summary.outputs.length > 0) shell.append(playersCard());
  shell.append(actionsCard(runSlot));
  if (storyboard) shell.append(scenesSection(storyboard), diagsCard(report));
  app.append(shell);
  if (state.run && state.run.project === summary.slug) paintRun(runSlot);
  else if (summary.runId) resumeRun(runSlot, summary.slug);
}

function summaryCard() {
  const { summary, storyboard, report } = state.project;
  const scenes = storyboard?.scenes ?? [];
  const lines = scenes.reduce((n, s) => n + s.shots.reduce((m, sh) => m + sh.lines.length, 0), 0);
  const problems = (report?.diags ?? []).filter((d) => d.level === 'error' || d.level === 'warn');
  const target = summary.targetSeconds;
  const actual = summary.actualSeconds;
  const card = h('div', { class: 'card summary' });
  card.append(
    h('div', { class: 'metric' }, h('b', null, scenes.length), h('span', null, 'scenes')),
    h('div', { class: 'metric' }, h('b', null, lines), h('span', null, 'lines')),
    h('div', { class: 'metric' }, h('b', null, actual !== null ? fmtSeconds(actual) : '-'), h('span', null, target ? `of ${target} s asked` : 'length')),
    h('div', { class: 'metric' }, h('b', null, problems.length), h('span', null, problems.length === 1 ? 'thing to look at' : 'things to look at')),
  );
  if (actual !== null && target) {
    const scale = 200;
    const gauge = h('div', { class: 'gauge' }, h('span', { class: 'hint' }, `Target ${target} s, comfortable range ${Math.round(target * 0.85)} to ${Math.round(target * 1.15)} s (allowed 60 to 180 s)`));
    const track = h('div', { class: 'track' });
    const zone = h('div', { class: 'zone' });
    zone.style.left = `${((target * 0.85) / scale) * 100}%`;
    zone.style.width = `${((target * 0.3) / scale) * 100}%`;
    const needle = h('div', { class: 'needle' });
    needle.style.left = `${Math.min(99, (actual / scale) * 100)}%`;
    track.append(zone, needle);
    gauge.append(track);
    card.append(gauge);
  }
  return card;
}

function playersCard() {
  const { summary, files, gates } = state.project;
  const slug = summary.slug;
  const card = h('div', { class: 'card' }, h('h2', null, 'Your videos'));
  const pick = (tag) => summary.outputs.find((name) => name.includes(`.${tag}.mp4`));
  const landscape = pick('16x9');
  const portrait = pick('9x16');
  const media = (name) => `/media/${encodeURIComponent(slug)}/out/${encodeURIComponent(name)}`;
  const players = h('div', { class: 'players' });
  if (landscape) players.append(playerBlock('16:9', media(landscape), landscape, slug, files));
  if (portrait) players.append(playerBlock('9:16', media(portrait), portrait, slug, files));
  card.append(players);
  for (const [label, list] of Object.entries(gates)) {
    const bad = list.filter((g) => g.status !== 'pass');
    card.append(h('h3', null, `Quality checks ${label}: ${list.length - bad.length} of ${list.length} passed`));
    if (bad.length > 0) {
      const box = h('div', { class: 'gates' });
      for (const g of bad) box.append(h('div', { class: `gate ${g.status}` }, h('b', null, g.id), ': ', g.detail));
      card.append(box);
    }
  }
  const sheets = files.filter((f) => f.area === 'check' && f.name.startsWith('contact-sheet'));
  if (sheets.length > 0) {
    card.append(h('h3', null, 'Contact sheets (one still per shot)'));
    for (const f of sheets) card.append(h('img', { class: 'sheet', src: `/media/${encodeURIComponent(slug)}/check/${encodeURIComponent(f.name)}`, alt: f.name }));
  }
  return card;
}

function playerBlock(label, src, name, slug, files) {
  const base = name.replace(/\.mp4$/, '');
  const link = (file, text) => (files.some((f) => f.area === 'out' && f.name === file) ? h('a', { href: `/media/${encodeURIComponent(slug)}/out/${encodeURIComponent(file)}`, download: file }, text) : null);
  return h(
    'div',
    { class: 'player' },
    h('h3', null, label),
    h('video', { controls: true, preload: 'metadata', src }),
    h('div', { class: 'downloads' }, link(name, 'Download video'), link(`${base}.srt`, 'Captions (.srt)'), link(`${base}.vtt`, 'Captions (.vtt)'), link('credits.txt', 'Credits')),
  );
}

function actionsCard(runSlot) {
  const { summary } = state.project;
  const slug = summary.slug;
  const formats = h('select', { id: 'rformats' }, h('option', { value: 'both' }, 'Both shapes'), h('option', { value: '16:9' }, '16:9 only'), h('option', { value: '9:16' }, '9:16 only'));
  const devVoice = h('input', { type: 'checkbox', checked: true, id: 'devvoice' });
  const apply = h('button', { class: 'btn accent', id: 'apply', disabled: true, onClick: () => applyEdits(slug, runSlot) }, 'Apply my edits');
  const busy = (buttons, on) => buttons.forEach((b) => (b.disabled = on));
  const draft = h('button', { class: 'btn secondary', onClick: () => doRender(true) }, 'Quick preview');
  const final = h('button', { class: 'btn', onClick: () => doRender(false) }, summary.outputs.length > 0 ? 'Render again' : 'Render the video');

  async function doRender(isDraft) {
    busy([draft, final], true);
    try {
      const run = await startRun('render', { formats: formats.value, draft: isDraft, allowDevVoice: devVoice.checked }, slug, () => paintRun(runSlot));
      paintRun(runSlot);
      if (run.exitCode === 0 || run.exitCode === 7) await showProject(slug);
    } catch (e) {
      if (e instanceof SessionError) return showSessionHelp();
      toast(e.message, true);
    }
    busy([draft, final], false);
  }

  const stale = summary.stages.voice === 'stale' || summary.stages.compile === 'stale' || summary.stages.voice === 'missing' || summary.stages.compile === 'missing';
  return h(
    'div',
    { class: 'card' },
    h('h2', null, 'What next?'),
    h('p', { class: 'sub' }, stale ? 'The voice or timeline is out of date. Press "Apply my edits" after editing, or render and I will tell you what is missing.' : 'Read the scenes below and fix any line. Then render.'),
    h('div', { class: 'row' }, h('div', null, h('label', { for: 'rformats' }, 'Shape'), formats), h('div')),
    h('label', { class: 'check' }, devVoice, 'Allow the draft voice (macOS "say") in the final quality checks'),
    h('div', { class: 'actions' }, apply, draft, final),
  );
}

async function applyEdits(slug, runSlot) {
  const edits = [...state.edits].map(([id, text]) => ({ id, text }));
  if (edits.length === 0) return;
  try {
    await api(`/api/projects/${encodeURIComponent(slug)}/lines`, { method: 'PUT', body: { edits } });
    const voice = await startRun('voice', {}, slug, () => paintRun(runSlot));
    paintRun(runSlot);
    if (voice.exitCode !== 0) return;
    const compile = await startRun('compile', {}, slug, () => paintRun(runSlot));
    paintRun(runSlot);
    const recorded = voice.result.voice?.synthesized ?? 0;
    if (compile.exitCode === 0 || compile.exitCode === 4) {
      toast(`Edits applied: ${plural(recorded, 'line')} re-recorded.`);
      await showProject(slug);
    }
  } catch (e) {
    if (e instanceof SessionError) return showSessionHelp();
    toast(e.message, true);
  }
}

function scenesSection(storyboard) {
  const section = h('div', null, h('h2', { class: 'section-title' }, 'The script, scene by scene'));
  section.append(h('p', { class: 'hint' }, 'Edit any line, then press "Apply my edits". Markers like {#a1} tie a picture to the next word: keep them in front of the word they belong to.'));
  for (const scene of storyboard.scenes) {
    for (const shot of scene.shots) {
      const card = h('div', { class: 'card scene' });
      const template = shot.layout?.template ?? '';
      card.append(
        h('header', null, h('h3', null, scene.id), h('span', { class: 'pill' }, scene.kind), h('span', { class: 'pill muted' }, template.replace('tpl.', '')), h('span', { class: 'pill muted' }, scene.bg.replace('bg.', ''))),
        h('p', { class: 'takeaway' }, scene.takeaway),
        slotsView(shot.layout),
      );
      for (const line of shot.lines) card.append(lineEditor(line));
      if (shot.beats.length > 0) {
        card.append(h('div', { class: 'beats' }, shot.beats.map((b) => h('span', { class: 'beat' }, `${b.at} ${b.act}${b.target ? ` ${b.target}` : ''}${b.ref ? ` ${b.ref}` : ''}`))));
      }
      section.append(card);
    }
  }
  return section;
}

function slotsView(layout) {
  const box = h('div', { class: 'slots' });
  for (const [name, value] of Object.entries(layout?.slots ?? {})) {
    if (typeof value === 'string' && value !== '') box.append(h('span', { class: 'slot' }, h('b', null, name), value));
    else if (Array.isArray(value)) value.forEach((item, i) => box.append(h('span', { class: 'slot' }, h('b', null, `${name} ${i + 1}`), item.text ?? String(item))));
  }
  return box;
}

function lineEditor(line) {
  const original = line.text;
  const area = h('textarea', { rows: '2', maxlength: '220', 'aria-label': `Line ${line.id}` });
  area.value = original;
  const wrap = h('div', { class: 'line' }, h('span', { class: 'who' }, line.id), area);
  const grow = () => {
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
  };
  area.addEventListener('input', () => {
    grow();
    if (area.value !== original) {
      state.edits.set(line.id, area.value);
      wrap.classList.add('changed');
    } else {
      state.edits.delete(line.id);
      wrap.classList.remove('changed');
    }
    const apply = document.getElementById('apply');
    if (apply) apply.disabled = state.edits.size === 0;
  });
  queueMicrotask(grow);
  return wrap;
}

function diagsCard(report) {
  const diags = report?.diags ?? [];
  const important = diags.filter((d) => d.level === 'error' || d.level === 'warn');
  const info = diags.filter((d) => d.level === 'info');
  if (important.length === 0 && info.length === 0) return h('div');
  const card = h('div', { class: 'card' }, h('h2', null, 'Notes from the checks'));
  if (important.length > 0) card.append(diagList(important));
  if (info.length > 0) card.append(h('details', { class: 'log' }, h('summary', null, `${plural(info.length, 'note')} for the curious`), diagList(info)));
  return card;
}

// ------------------------------------------------------------------ session help and routing

function showSessionHelp() {
  clear(app);
  app.append(
    h(
      'div',
      { class: 'shell' },
      topbar(null),
      h(
        'div',
        { class: 'card' },
        h('h2', null, 'Open the link from the terminal'),
        h('p', null, 'This page only works with the private link that ', h('code', null, 'pnpm ideareel web'), ' prints (it contains a one-time key for this session). Close this tab and open that link instead.'),
      ),
    ),
  );
}

function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

async function route() {
  const hash = location.hash || '#/';
  const project = /^#\/p\/(.+)$/.exec(hash);
  if (project) return showProject(decodeURIComponent(project[1]));
  return showHome();
}

async function boot() {
  try {
    state.info = await api('/api/state');
  } catch (e) {
    if (e instanceof SessionError) return showSessionHelp();
    clear(app);
    app.append(h('div', { class: 'shell' }, h('div', { class: 'banner bad' }, `Could not reach the local server: ${e.message}`)));
    return;
  }
  window.addEventListener('hashchange', route);
  await route();
}

boot();

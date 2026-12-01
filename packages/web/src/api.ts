import { buildCommand } from './commands.ts';
import { ApiError, json, notFound } from './http.ts';
import { applyLineEdits, parseEdits } from './lines.ts';
import { isMediaArea, isMediaName, mediaResponse, resolveMedia } from './media.ts';
import { isProjectSlug, listProjects, projectDetail, resolveProjectDir } from './projects.ts';
import type { RunRegistry } from './runs.ts';
import type { WebInfo, WebRequest, WebResponse } from './types.ts';
import { isRecord } from './util.ts';

// The routes behind /api/ and /media/. Everything here runs after the security gate in app.ts, so a request that reaches a handler is
// from the page itself and carries the session token. Handlers throw ApiError for anything the client should be told about.

const RUN_ID = /^[a-f0-9]{12}$/;

export interface RoutesDeps {
  repoRoot: string;
  info: WebInfo;
  runs: RunRegistry;
}

export interface Routes {
  /** `segments` are the path segments after /api */
  api(req: WebRequest, segments: string[]): WebResponse;
  /** `segments` are the path segments after /media */
  media(req: WebRequest, segments: string[]): WebResponse;
}

function methodNotAllowed(...allowed: string[]): ApiError {
  return new ApiError(405, 'method_not_allowed', `this address only answers ${allowed.join(' or ')}`, { allow: allowed.join(', ') });
}

function jsonBody(req: WebRequest): unknown {
  if (req.body === null || req.body.length === 0) throw new ApiError(400, 'invalid_json', 'the request body must be a JSON object');
  try {
    return JSON.parse(req.body.toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json', 'the request body is not valid JSON');
  }
}

export function createRoutes(deps: RoutesDeps): Routes {
  const { runs } = deps;

  /** The real directory of a project, or the error to send. Only a well-formed name is ever echoed back. */
  function projectDirOf(slug: string): string {
    if (!isProjectSlug(slug)) throw new ApiError(400, 'invalid_project', 'project names look like 20261130-my-video');
    const dir = resolveProjectDir(deps.repoRoot, slug);
    if (dir === null) throw new ApiError(404, 'project_not_found', `there is no project ${slug}`);
    return dir;
  }

  function runIdOf(id: string): string {
    if (!RUN_ID.test(id)) throw new ApiError(404, 'run_not_found', 'there is no such run');
    return id;
  }

  function projects(req: WebRequest, segments: string[]): WebResponse {
    const [slug, action] = segments;
    if (slug === undefined) {
      if (req.method !== 'GET') throw methodNotAllowed('GET');
      return json(200, { projects: listProjects(deps.repoRoot, runs.activeRunId) });
    }
    const dir = projectDirOf(slug);
    if (segments.length === 1) {
      if (req.method !== 'GET') throw methodNotAllowed('GET');
      return json(200, projectDetail(dir, slug, runs.activeRunId(slug)));
    }
    if (segments.length === 2 && action === 'lines') {
      if (req.method !== 'PUT') throw methodNotAllowed('PUT');
      const edits = parseEdits(jsonBody(req));
      // a running voice or render has read storyboard.json already; changing it underneath would leave outputs that match neither version
      if (runs.activeRunId(slug) !== null) throw new ApiError(409, 'project_busy', 'a run is working on this project: edit its lines once the run has finished');
      return json(200, { changed: applyLineEdits(dir, edits) });
    }
    throw notFound();
  }

  function runsRoute(req: WebRequest, segments: string[]): WebResponse {
    const [id, action] = segments;
    if (id === undefined) {
      if (req.method === 'GET') return json(200, { runs: runs.list() });
      if (req.method !== 'POST') throw methodNotAllowed('GET', 'POST');
      const body = jsonBody(req);
      if (!isRecord(body)) throw new ApiError(400, 'invalid_json', 'the request body must be a JSON object');
      const run = runs.start(buildCommand(body, (slug) => resolveProjectDir(deps.repoRoot, slug) !== null));
      return json(202, { id: run.id });
    }
    const runId = runIdOf(id);
    if (segments.length === 1) {
      if (req.method === 'GET') {
        const run = runs.get(runId);
        if (run === null) throw new ApiError(404, 'run_not_found', 'there is no such run');
        return json(200, run);
      }
      if (req.method !== 'DELETE') throw methodNotAllowed('GET', 'DELETE');
      const cancelled = runs.cancel(runId);
      if (cancelled === null) throw new ApiError(404, 'run_not_found', 'there is no such run');
      return json(200, cancelled);
    }
    if (segments.length === 2 && action === 'events') {
      if (req.method !== 'GET') throw methodNotAllowed('GET');
      const body = runs.events(runId);
      if (body === null) throw new ApiError(404, 'run_not_found', 'there is no such run');
      return { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' }, body };
    }
    throw notFound();
  }

  return {
    api(req, segments) {
      const [resource, ...rest] = segments;
      switch (resource) {
        case 'state':
          if (rest.length > 0) throw notFound();
          if (req.method !== 'GET') throw methodNotAllowed('GET');
          return json(200, { version: 1, info: deps.info, runs: runs.list() });
        case 'projects':
          return projects(req, rest);
        case 'runs':
          return runsRoute(req, rest);
        default:
          throw notFound();
      }
    },

    media(req, segments) {
      const [slug, area, name] = segments;
      if (segments.length !== 3 || slug === undefined || area === undefined || name === undefined) throw notFound();
      if (req.method !== 'GET') throw methodNotAllowed('GET');
      const dir = projectDirOf(slug);
      if (!isMediaArea(area)) throw notFound();
      if (!isMediaName(name)) throw new ApiError(400, 'invalid_name', 'file names use only letters, digits, dots, underscores and hyphens, and do not start with a dot');
      const file = resolveMedia(dir, area, name);
      if (file === null) throw new ApiError(404, 'file_not_found', 'there is no such file');
      return mediaResponse(file, req.headers.range, req.headers['if-range']);
    },
  };
}

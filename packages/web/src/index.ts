// @ideareel/web - the local web page (M2b). A thin shell: it holds no pipeline logic, it spawns the CLI and streams its events.
// `createWebApp` is the whole server as a pure router (WebRequest -> WebResponse); `startWebServer` is the small Node adapter that binds it to 127.0.0.1.
export const PACKAGE_NAME = '@ideareel/web' as const;

export { createWebApp } from './app.ts';
export type { WebApp } from './app.ts';
export { startWebServer } from './server.ts';
export type { StartOptions, StartedServer } from './server.ts';
export type {
  ChildLike,
  FileRangeBody,
  ProjectDetail,
  ProjectFile,
  ProjectSummary,
  RunInfo,
  RunStatus,
  SpawnFn,
  SpawnSettings,
  StageState,
  WebBody,
  WebInfo,
  WebRequest,
  WebResponse,
  WebServerOptions,
} from './types.ts';

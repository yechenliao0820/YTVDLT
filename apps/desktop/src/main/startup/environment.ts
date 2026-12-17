/**
 * startup/environment — the start-up environment resolution for
 * electron-entry (P7 7A, D-304).
 *
 * Moved VERBATIM from `electron-entry.ts::startApplication`: the environment
 * values the whole composition consumes before anything else is assembled —
 * packaged / resourcesPath / runtimeDir / exeDir / dataDir / appDataDir /
 * configDir / logsDir / fixtureDir / appVersion / videosDir / pathEnv.
 *
 * The module stays free of `electron` imports: the values only the real
 * Electron `app` object can answer are handed in as accessor thunks
 * (`StartupEnvironmentInputs`) — the exact seam style `resolveRuntimeDir` /
 * `resolveFixtureDir` / `resolveDataDir` already use, so offline unit tests
 * can answer them without loading the Electron binary (B1/D-39). Everything
 * process-bound (`process.env`, `process.cwd()`, `process.resourcesPath`) is
 * read here directly, exactly where startApplication used to read it. The
 * resolution ORDER is the original one, including the single `await`
 * (`resolveDataDir`'s write probe).
 */
import { dirname, join } from 'node:path';
import { resolveFixtureDir, resolveRuntimeDir } from '../runtime-paths.js';
import { createNodeProbePort, resolveDataDir, type DataDirResolution } from '../data-dir.js';

/**
 * The slice of Electron's `app` the start-up environment needs. electron-entry
 * (the composition root) binds these to the real `app`; each accessor is
 * called exactly once, at the same point of the sequence as the original
 * inline read.
 */
export interface StartupEnvironmentInputs {
  readonly isPackaged: () => boolean;
  /** `app.getPath('exe')` — only consulted when packaged (portable override below). */
  readonly exePath: () => string;
  /** `app.getPath('appData')` — the `<appData>\YTVDLT` fallback root. */
  readonly appDataPath: () => string;
  /** `app.getPath('videos')` — the D-117 known-folder redirect answer. */
  readonly videosPath: () => string;
  /** `app.getVersion()`. */
  readonly appVersion: () => string;
}

/**
 * The environment the rest of the composition reads. Field names are the
 * original locals of `startApplication`, so consumers keep their names.
 */
export interface StartupEnvironment {
  readonly packaged: boolean;
  readonly resourcesPath: string;
  readonly runtimeDir: string;
  readonly exeDir: string;
  /** Full `resolveDataDir` result — `.mode` / `.reason` are logged at boot. */
  readonly dataDir: DataDirResolution;
  readonly appDataDir: string;
  readonly configDir: string;
  readonly logsDir: string;
  readonly fixtureDir: string;
  readonly appVersion: string;
  readonly videosDir: string;
  readonly pathEnv: Record<string, string | undefined>;
}

export async function resolveStartupEnvironment(
  inputs: StartupEnvironmentInputs,
): Promise<StartupEnvironment> {
  const packaged = inputs.isPackaged();
  const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath ?? '';
  const runtimeDir = resolveRuntimeDir({
    isPackaged: () => packaged,
    resourcesPath: () => resourcesPath,
  });
  // Portable target runs from a temp unpack dir; `PORTABLE_EXECUTABLE_DIR`
  // (set by electron-builder's portable launcher) names the folder the user sees.
  const portableDir = process.env['PORTABLE_EXECUTABLE_DIR'] ?? null;
  const exeDir = portableDir ?? (packaged ? dirname(inputs.exePath()) : process.cwd());
  const dataDir = await resolveDataDir(
    { exeDir, fallbackDir: join(inputs.appDataPath(), 'YTVDLT'), isPackaged: packaged, portableDir },
    createNodeProbePort(),
  );
  const appDataDir = dataDir.dataDir;
  const configDir = dataDir.configDir;
  const logsDir = dataDir.logsDir;
  const fixtureDir = resolveFixtureDir(
    { isPackaged: () => packaged, resourcesPath: () => resourcesPath },
    process.cwd(),
  );
  const appVersion = inputs.appVersion();
  /**
   * D-117: the real Windows "Videos" library — `app.getPath('videos')` follows
   * the known-folder redirect (OneDrive, a moved library, a non-ASCII profile)
   * where `%USERPROFILE%\Videos` would silently point at the wrong place. It is
   * handed to the `%VAR%` expander as an extra key rather than written into
   * `process.env`: the latter would leak into every child process and could be
   * shadowed by a real variable of the same name.
   */
  const videosDir = inputs.videosPath();
  const pathEnv: Record<string, string | undefined> = { ...process.env, USERVIDEOS: videosDir };

  return {
    packaged, resourcesPath, runtimeDir, exeDir, dataDir, appDataDir, configDir,
    logsDir, fixtureDir, appVersion, videosDir, pathEnv,
  };
}

/**
 * The renderer's page templates, made again when they are stale. mgu-render 0.7.0 makes its templates once for an
 * HmiMain3D (its `stamp`: the binary, the generator and the surface id) and keeps them: a reinstall of the same version,
 * or a change in the HMI's widget folders (our own pages), changes nothing. It also leaves a wide layout out when a
 * widget folder of the HMI already holds a file defining its page name. On the car 2026-12-20 the renderer offered
 * `page` and `wide` but not `wide-noback` since its install on 2026-12-18, while the generator run on a PC with the same
 * HmiMain3D and clean widget folders makes all three; the likely blocker was a NewsDetailsPlayer page of ours that the
 * HMI had mounted then.
 *   Found in the VM 2026-12-20: the build script finds its own mount over the widget folder by the folder's path as
 * `/mnt/dataro/data/...`, while the unit's mount table shows the real path (`/mnt/dataro/dataro1/...`), so it never
 * knows its own mount and reads the templates mounted at that time (its own and ours) as stock files that define the
 * names: any build with the mounts in place leaves a layout out. So this build runs on a plain bind of the underlying
 * folder (no mounts over it): the widget folders as the HMI ships them.
 *   So the stamp is taken away (the renderer's build step then builds again), the build runs as the install does and
 * our pages are made as after an install. It takes effect at the next HMI start. When this runs:
 *   - at each start of the helper (after START_CHECK_DELAY_MS), when a layout our apps need is missing: once for each
 *     stamp, so a build that leaves it out again is not repeated at every start;
 *   - after an install of mgu-render or of this tool, when a needed layout is missing;
 *   - when the user asks (this tool's page, "Rebuild HMI templates"), always.
 * The build takes up to two minutes: it runs in a worker of its own (rebuild-worker.js), one at a time (a lock file);
 * a request that comes while one runs leaves a note, and the worker builds again once it is through: a build that
 * started with the files of the renderer before an install can end after the install and miss the new layout
 * (VM 2026-12-21).
 */
import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { buildPages } from './pages';
import {
  describe,
  exists,
  makeDir,
  MGU_RENDER_DIR,
  readText,
  removeAll,
  run,
  installedApps,
  TOOL_DIR,
  writeFileAtomic,
} from './system';

const BUILD_SCRIPT = 'mgu-render-hmi.sh';
const BUILD_TIMEOUT_MS = 150000;
/**
 * the layouts our apps draw in: Ambient light and Gauges need wide-noback-tall (mgu-render 0.8.0: the full-screen page
 * from the title bar's bottom edge), the page layout is the renderer's base
 */
const REQUIRED_LAYOUTS = ['page', 'wide-noback-tall'];
/** the HMI's data folder, whose widget folders the renderer's generator reads */
const HMI_DATA_DIR = '/mnt/dataro/data/hmi';
/** gone at a restart of the head unit: a lock left by a build the power cut off must not block the next one */
const RUN_DIR = '/run/mgu-hmi-templates';
/** where the build sees that folder without what is mounted over it */
const CLEAN_HMI_DIR = path.join(RUN_DIR, 'clean-hmi');
/** how long after the helper's start the layouts are looked at: the build takes a minute at the lowest priority */
const START_CHECK_DELAY_MS = 60000;

const TEMPLATE_FOLDER = path.join(MGU_RENDER_DIR, 'hmi');
/** the stamp of the build that was tried again: not tried twice by the helper's start */
const TRIED_FILE = path.join(TOOL_DIR, 'rebuild-tried');
const LOCK_FILE = path.join(RUN_DIR, 'rebuild.lock');
/** requests that came while a build ran: one file each, never overwritten */
const NOTE_DIR = path.join(RUN_DIR, 'rebuild.notes');
const WORKER_LOG = path.join(TOOL_DIR, 'rebuild.log');
const WORKER_SCRIPT = path.join(__dirname, 'rebuild-worker.js');

/** the layouts the renderer offers (first word of each line of its `layouts`); undefined when there is no such file */
function offeredLayouts(): string[] | undefined {
  const text = readText(path.join(TEMPLATE_FOLDER, 'layouts'));

  if (text === undefined) {
    return undefined;
  }

  return text
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter((name) => name !== '');
}

function missingLayouts(): string[] {
  const offered = offeredLayouts() ?? [];
  return REQUIRED_LAYOUTS.filter((name) => !offered.includes(name));
}

function stamp(): string {
  return (readText(path.join(TEMPLATE_FOLDER, 'stamp')) ?? '').trim();
}

/** the worker started in the background: it builds (and waits first when it is told to) */
function startWorker(reason: string, waitMs: number): void {
  const log = fs.openSync(WORKER_LOG, 'a');
  const worker = spawn(
    process.execPath,
    [WORKER_SCRIPT, String(waitMs), reason],
    { detached: true, stdio: ['ignore', log, log] }
  );
  worker.unref();
}

/** a note for the running worker: one file per request, so concurrent notes cannot overwrite each other */
function addBuildNote(reason: string): void {
  makeDir(NOTE_DIR);
  const name =
    String(process.pid) +
    '-' +
    String(Date.now()) +
    '-' +
    Math.random().toString(36).slice(2);
  writeFileAtomic(path.join(NOTE_DIR, name), reason + '\n');
}

/** the notes left for the worker, oldest first; each note is removed once read */
function takeBuildNotes(): string[] {
  let names: string[];

  try {
    names = fs.readdirSync(NOTE_DIR);
  } catch {
    return [];
  }

  const reasons: string[] = [];

  for (const name of names.sort()) {
    const text = readText(path.join(NOTE_DIR, name));
    removeAll(path.join(NOTE_DIR, name));

    if (text !== undefined && text.trim() !== '') {
      reasons.push(text.trim());
    }
  }

  return reasons;
}

/** a build asked for: started in the background, or noted for the one that runs */
function requestBuild(reason: string, waitMs = 0): void {
  if (!exists(path.join(MGU_RENDER_DIR, 'current', BUILD_SCRIPT))) {
    throw new Error('mgu-render is not installed');
  }

  makeDir(TOOL_DIR);
  makeDir(RUN_DIR);

  if (buildRuns()) {
    addBuildNote(reason);
    console.log('a build runs already, another follows it (' + reason + ')');
    return;
  }

  startWorker(reason, waitMs);
  console.log('the templates are built again in the background: ' + reason);
}

/** the lock's process is alive */
function buildRuns(): boolean {
  const pid = parseInt((readText(LOCK_FILE) ?? '').trim(), 10);

  if (!pid) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** takes the build lock atomically; a lock of a dead process is taken away */
function acquireBuildLock(): boolean {
  for (;;) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeSync(fd, String(process.pid) + '\n');
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw e;
      }

      const text = readText(LOCK_FILE);

      if (text === undefined) {
        continue;
      }

      if (buildRuns()) {
        return false;
      }

      if (readText(LOCK_FILE) === text) {
        removeAll(LOCK_FILE);
      }
    }
  }
}

/**
 * A plain bind (not recursive) of the HMI's data folder: it shows the files under the mounts that lie over its widget
 * folders. False when that failed: the build then runs as the renderer's install does, on what is mounted.
 */
function bindCleanHmiFolder(): boolean {
  try {
    makeDir(CLEAN_HMI_DIR);
    run('mount', ['--bind', fs.realpathSync(HMI_DATA_DIR), CLEAN_HMI_DIR]);
    return true;
  } catch (e) {
    console.log('no clean view of the HMI folder: ' + describe(e));
    return false;
  }
}

function releaseCleanHmiFolder(bound: boolean): void {
  if (!bound) {
    return;
  }

  try {
    run('umount', [CLEAN_HMI_DIR]);
    run('rmdir', [CLEAN_HMI_DIR]);
  } catch (e) {
    console.log('the clean view stays: ' + describe(e));
  }
}

/** one build: the stamp goes, the renderer's build script runs, then our pages are made */
function buildOnce(reason: string): void {
  console.log(new Date().toISOString() + ' templates built again: ' + reason);
  writeFileAtomic(TRIED_FILE, stamp());
  removeAll(path.join(TEMPLATE_FOLDER, 'stamp'));
  const bound = bindCleanHmiFolder();

  try {
    const output = execFileSync(
      '/bin/sh',
      [path.join(MGU_RENDER_DIR, 'current', BUILD_SCRIPT), '--build'],
      {
        encoding: 'utf8',
        timeout: BUILD_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign(
          {},
          process.env,
          bound
            ? {
                MGU_RENDER_HMI_DATA: CLEAN_HMI_DIR,
                MGU_RENDER_WIDGETS: path.join(CLEAN_HMI_DIR, 'bmw', 'widget'),
              }
            : {}
        ),
      }
    );

    for (const line of output.split('\n')) {
      if (line.trim()) {
        console.log('mgu-render build: ' + line.trim());
      }
    }
  } catch (e) {
    console.log('the build failed: ' + describe(e));
  } finally {
    releaseCleanHmiFolder(bound);
  }

  try {
    buildPages(installedApps());
  } catch (e) {
    console.log('after the build: ' + describe(e));
  }

  console.log(
    'mgu-render layouts now: ' +
      (readText(path.join(TEMPLATE_FOLDER, 'layouts')) ?? 'missing')
        .trim()
        .replace(/\s*\n\s*/g, ' | ')
  );
}

/**
 * The worker's job (rebuild-worker.js): built once, and again for every note left while it built. Only one worker at a
 * time; a second one that finds the lock taken leaves its note and ends.
 */
export function workerBuilds(waitMs: number, reason: string): void {
  if (waitMs > 0) {
    execFileSync('sleep', [String(waitMs / 1000)]);

    // the start's check: only when a needed layout is still missing and this stamp was not tried yet
    const missing = missingLayouts();

    if (offeredLayouts() === undefined || missing.length === 0) {
      return;
    }

    if ((readText(TRIED_FILE) ?? '').trim() === stamp()) {
      console.log(
        'no ' +
          missing.join(', ') +
          ' layout, built again before: left as it is'
      );
      return;
    }

    reason = 'no ' + missing.join(', ') + ' layout';
  }

  makeDir(RUN_DIR);

  for (;;) {
    if (!acquireBuildLock()) {
      addBuildNote(reason);
      return;
    }

    let nextReason: string | undefined;

    try {
      buildOnce(reason);
      const notes = takeBuildNotes();

      if (notes.length > 0) {
        nextReason = notes[notes.length - 1];
      }
    } finally {
      removeAll(LOCK_FILE);
    }

    if (nextReason === undefined) {
      // a note left between the read and the lock's release still starts one more build
      const notes = takeBuildNotes();

      if (notes.length === 0) {
        return;
      }

      nextReason = notes[notes.length - 1];
    }

    reason = nextReason ?? reason;
  }
}

/** the helper's start: the check runs in the worker after the boot has calmed down */
export function checkLayoutsAfterStart(): void {
  if (offeredLayouts() === undefined) {
    return;
  }

  if (missingLayouts().length === 0) {
    return;
  }

  requestBuild('start', START_CHECK_DELAY_MS);
}

/**
 * After an install of mgu-render or of this tool: the layouts as they are now are checked. A needed one missing means
 * the cached templates are stale (the generator saw a widget folder that defined its name): built again.
 */
export function checkLayoutsAfterInstall(toolId: string): void {
  if (offeredLayouts() === undefined) {
    return;
  }

  const missing = missingLayouts();

  if (missing.length > 0) {
    requestBuild(
      'after the install of ' +
        toolId +
        ': no ' +
        missing.join(', ') +
        ' layout'
    );
  }
}

/** this tool's button: always, whatever the layouts are; what the user is told */
export function rebuildAsked(): string {
  requestBuild('asked in the App manager');
  return 'The templates are made again in the background (up to 2 minutes). Restart the head unit after that: they take effect at the next start.';
}

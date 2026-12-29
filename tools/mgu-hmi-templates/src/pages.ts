/**
 * The page templates our apps ask for (an app's package.json "mguHmiTemplates", from its build.json "hmiTemplates"),
 * made by build.js and put into the tool's own folder, pages/: the boot guard (files/mount.sh) mounts every *.pbw of it
 * into the HMI's widgets before the HMI starts, so they are used from the next start. build.js runs as nobody with the
 * group of the HMI's files; this file tells it what the installed apps ask for and puts its files in place.
 * Made again after an install of mgu-render (the surface comes from its wide template, made anew at its install), of
 * this tool, and of an app whose templates changed. An app removed at the boot step keeps its pages in the folder until
 * the next build, which removes every page nobody asks for any more.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  AppFolder,
  describe,
  exists,
  isObject,
  makeDir,
  MGU_RENDER_DIR,
  readJson,
  readText,
  removeAll,
  TOOL_DIR,
  writeFileAtomic,
} from './system';

const BUILD_SCRIPT = path.join(__dirname, 'build.js');
/** the folder of the made pages, mounted into the HMI's widgets at each start (files/mount.sh) */
const PAGES_DIR = path.join(TOOL_DIR, 'pages');
/** what the last build was asked for, to tell an app whose templates did not change */
const REQUEST_FILE = path.join(TOOL_DIR, 'request.json');
/** build.js runs in its own output folder; one build's cleanup cannot remove another's files */
const BUILD_OUT_PREFIX = path.join(TOOL_DIR, 'out-');
/** publishing pages and request.json is serialized between the hook and the background worker */
const PUBLISH_LOCK_DIR = '/run/mgu-hmi-templates/pages.lock';
/** nobody: build.js's uid */
const NOBODY_ID = 65534;
/** the group of the HMI's files (/mnt/dataro/dataro1 is 0770 to it), by name: its number is the unit's */
const HMI_FILES_GROUP = 'mgu_dataro';
/** reading HmiMain3D's identifiers takes ~2 s on the unit */
const BUILD_TIMEOUT_MS = 60000;
const BUILD_MAX_OUTPUT_BYTES = 1024 * 1024;
const PUBLISH_WAIT_STEPS = 50;
const PUBLISH_WAIT_MS = 100;

interface BuildAnswer {
  made: { app: string; name: string; bytes: number }[];
  refused: { app: string; name: string; reason: string }[];
  problem?: string;
}

interface Request {
  renderer: string;
  apps: { app: string; templates: unknown[] }[];
}

interface BuildResult {
  answer: BuildAnswer;
  outDir: string;
}

/** an app's package.json "mguHmiTemplates" as it is (build.js checks it); [] when it asks for none */
function declaredBy(app: AppFolder): unknown[] {
  const npmPackage = readJson(path.join(app.dir, 'source', 'package.json'));
  const declared = isObject(npmPackage)
    ? npmPackage['mguHmiTemplates']
    : undefined;
  return Array.isArray(declared) ? declared : [];
}

/** the renderer installation the pages are made from: a new renderer gets the pages made again */
function rendererState(): string {
  try {
    const target = fs.readlinkSync(path.join(MGU_RENDER_DIR, 'current'));
    const templates = fs.statSync(path.join(MGU_RENDER_DIR, 'current', 'hmi'));
    return target + ' ' + String(templates.mtimeMs);
  } catch {
    return '';
  }
}

function requestFor(apps: AppFolder[]): Request {
  return {
    renderer: rendererState(),
    apps: apps.map((app) => ({ app: app.id, templates: declaredBy(app) })),
  };
}

/** a group's number from /etc/group */
function groupId(name: string): number {
  for (const line of (readText('/etc/group') ?? '').split('\n')) {
    const fields = line.split(':');

    if (fields[0] === name && fields[2]) {
      return parseInt(fields[2], 10);
    }
  }

  throw new Error('no group ' + name + ' in /etc/group');
}

/** build.js run as nobody with the HMI files' group: what it made into a fresh output folder */
function runBuild(request: Request): BuildResult {
  const group = groupId(HMI_FILES_GROUP);
  const outDir = fs.mkdtempSync(BUILD_OUT_PREFIX);
  fs.chownSync(outDir, NOBODY_ID, group);
  fs.chmodSync(outDir, 0o700);

  try {
    let output: string;

    try {
      output = execFileSync(process.execPath, [BUILD_SCRIPT, '--out', outDir], {
        input: JSON.stringify(request),
        encoding: 'utf8',
        uid: NOBODY_ID,
        gid: group,
        cwd: '/',
        timeout: BUILD_TIMEOUT_MS,
        maxBuffer: BUILD_MAX_OUTPUT_BYTES,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      const stderr = (e as { stderr?: unknown }).stderr;
      const why =
        typeof stderr === 'string' && stderr.trim()
          ? stderr.trim().split('\n').slice(-3).join(' / ')
          : describe(e);
      throw new Error('build.js failed: ' + why);
    }

    const answer = JSON.parse(output) as BuildAnswer;

    if (!Array.isArray(answer.made) || !Array.isArray(answer.refused)) {
      throw new Error('build.js answered ' + output.trim());
    }

    return { answer, outDir };
  } catch (e) {
    removeAll(outDir);
    throw e;
  }
}

function lockOwnerAlive(): boolean {
  const pid = parseInt(readText(path.join(PUBLISH_LOCK_DIR, 'pid')) ?? '', 10);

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

/** a short lock around publishing pages and request.json, with a stale lock removed */
function acquirePublishLock(): boolean {
  makeDir(path.dirname(PUBLISH_LOCK_DIR));

  for (let attempt = 0; attempt < PUBLISH_WAIT_STEPS; attempt++) {
    try {
      fs.mkdirSync(PUBLISH_LOCK_DIR);
      fs.writeFileSync(path.join(PUBLISH_LOCK_DIR, 'pid'), String(process.pid));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw e;
      }

      if (!lockOwnerAlive()) {
        removeAll(PUBLISH_LOCK_DIR);
        continue;
      }

      execFileSync('sleep', [String(PUBLISH_WAIT_MS / 1000)]);
    }
  }

  return false;
}

function releasePublishLock(): void {
  removeAll(PUBLISH_LOCK_DIR);
}

/**
 * The pages every installed app asks for, made and put in pages/; the ones made before that nobody asks for removed. A
 * failed build leaves the folder as it was (printed): the apps' pages stay as the last build made them. Returns true
 * only when the pages were actually published.
 */
export function buildPages(apps: AppFolder[]): boolean {
  if (!exists(BUILD_SCRIPT)) {
    console.log('not built (build.js is not there)');
    return false;
  }

  const request = requestFor(apps);
  let result: BuildResult | undefined;
  let locked = false;

  try {
    result = runBuild(request);
    const answer = result.answer;

    if (answer.problem) {
      throw new Error(answer.problem);
    }

    if (!acquirePublishLock()) {
      console.log('not built, another build is publishing the pages');
      return false;
    }

    locked = true;
    const madeFiles = answer.made.map((made) => made.name + '.pbw');
    makeDir(PAGES_DIR);
    fs.chmodSync(PAGES_DIR, 0o755);

    for (const made of answer.made) {
      writeFileAtomic(
        path.join(PAGES_DIR, made.name + '.pbw'),
        fs.readFileSync(path.join(result.outDir, made.name + '.pbw'))
      );
      console.log(
        made.name + ' for ' + made.app + ' (' + String(made.bytes) + ' bytes)'
      );
    }

    for (const file of fs.readdirSync(PAGES_DIR)) {
      if (file.endsWith('.pbw') && !madeFiles.includes(file)) {
        removeAll(path.join(PAGES_DIR, file));
        console.log(file + ' removed (no app asks for it)');
      }
    }

    writeFileAtomic(REQUEST_FILE, JSON.stringify(request));
    // the new pages get their own two healthy-start attempts
    writeFileAtomic(path.join(TOOL_DIR, 'hmi.strikes'), '0\n');

    for (const refused of answer.refused) {
      console.log(
        refused.name +
          ' for ' +
          refused.app +
          ' refused (its states show a blank page): ' +
          refused.reason
      );
    }

    return true;
  } catch (e) {
    console.log('not built, the pages stay as they were: ' + describe(e));
    return false;
  } finally {
    if (locked) {
      releasePublishLock();
    }

    if (result) {
      removeAll(result.outDir);
    }
  }
}

/**
 * after an install of an app: made again only when what the apps ask for is not what the last build was asked; true
 * when they were and the pages were published
 */
export function buildPagesIfAsked(apps: AppFolder[]): boolean {
  const last = readJson(REQUEST_FILE);

  if (JSON.stringify(last) === JSON.stringify(requestFor(apps))) {
    return false;
  }

  return buildPages(apps);
}

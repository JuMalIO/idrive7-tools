/** What the tool's scripts need of the unit: files and commands, with Node's own modules only (Node 8) */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export const TOOL_ID = 'mgu-hmi-templates';
export const TOOL_DIR = '/var/opt/' + TOOL_ID;
export const MGU_RENDER_DIR = '/var/opt/mgu-render';

export function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** a JSON file, unchecked; undefined when it is missing or isn't JSON */
export function readJson(file: string): unknown {
  const text = readText(file);

  if (text === undefined) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function exists(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

export function run(command: string, args: string[], timeoutMs = 60000): void {
  execFileSync(command, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function makeDir(dir: string): void {
  run('mkdir', ['-p', dir]);
}

export function removeAll(target: string): void {
  run('rm', ['-rf', target]);
}

/** the file written whole or not at all, with the owner and mode given */
export function writeFileAtomic(
  file: string,
  content: string | Buffer,
  mode = 0o644
): void {
  const temporary = file + '.new-' + process.pid;
  fs.writeFileSync(temporary, content, { mode });
  fs.chownSync(temporary, 0, 0);
  fs.chmodSync(temporary, mode);
  fs.renameSync(temporary, file);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The installed apps that ask for HMI page templates, read from the OAP platform's app folders: an app installed by
 * any tool or manager sits in /var/opt/public/oap/oap_<uid>/source. The App manager helper is not needed.
 */
export interface AppFolder {
  id: string;
  dir: string;
}

const OAP_DIR = '/var/opt/public/oap';
const APP_DIRECTORY = /^oap_\d+$/;

export function installedApps(): AppFolder[] {
  const apps: AppFolder[] = [];
  let names: string[];

  try {
    names = fs.readdirSync(OAP_DIR);
  } catch {
    return apps;
  }

  for (const name of names) {
    if (!APP_DIRECTORY.test(name)) {
      continue;
    }

    const dir = path.join(OAP_DIR, name);
    const npmPackage = readJson(path.join(dir, 'source', 'package.json'));

    if (!isObject(npmPackage)) {
      continue;
    }

    const templates = npmPackage['mguHmiTemplates'];

    if (!Array.isArray(templates) || templates.length === 0) {
      continue;
    }

    const id =
      typeof npmPackage['name'] === 'string' && npmPackage['name'] !== ''
        ? npmPackage['name']
        : name;
    apps.push({ id, dir });
  }

  return apps.sort((left, right) => left.id.localeCompare(right.id));
}

#!/usr/bin/env node
/**
 * Tool packages for the head unit, from each tool's tool.json (the App manager's repo: unit/tool.json, its helper;
 * idrive7-tools: tools/<id>/): mgu-store's tool kit, which the App manager's helper installs
 * (idrive7-app-manager's unit/src/tool-install.ts):
 *   component.json   id, kind "tool", version, title, description, author, files [{ path, mode, sha256 }],
 *                    units [{ name }], dropins [{ unit, name }], enable [{ unit, target }]
 *   files/<path>     units/<name>     dropins/<unit>.d/<name>
 * A tool.json "files" entry names a file or a folder ("from", relative to the repo's root; a folder's files keep
 * their names under "path"). A tool.json with "download" is a package published elsewhere (mgu-render): fetched once
 * into the repo's downloads/ (kept across builds: `clean` empties dist/) and checked against its sha256
 * ("downloadVersion": its own version, when the tool's differs). Its "replace" files are put over the package's own
 * (files/<path>, a build of ours, e.g. mgu-render from mgu-store's source with changes not yet released:
 * idrive7-tools' scripts/build-mgu-render.sh), and its component.json gets the tool's version and the new files'
 * sha256: the published package as if those changes were released. A published package's component.json also gets
 * tool.json's "author" (who made it: the App manager shows it), its files stay as they are.
 *
 * Run in the repo's root, after its tsc and native builds:
 *   car-make-tool-packages <out folder> <tool.json> ...   -> <out folder>/<id>@<version>.tgz (the folder is emptied first)
 */
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** the repo whose tools are packed: npm runs its scripts there */
const REPO = process.cwd();
const DOWNLOADS = path.join(REPO, 'downloads');
/** license files put into every tool package this repo builds */
const REPO_LICENSE_FILES = ['LICENSE', 'THIRD_PARTY_NOTICES.md'];

interface ToolSpec {
  id: string;
  version: string;
  title: string;
  description: string;
  /** who made the tool, as the App manager shows it */
  author: string;
  /**
   * a script of the tool (a path under its files) the App manager's helper runs when something changes on the unit:
   * `tool <id>` (a tool was installed, updated or removed), `app <id>` (an app was installed or updated) and `start`
   * (the helper started). It returns in seconds and decides itself whether the change is its business
   */
  onChange?: string;
  /** buttons on the tool's page in the App manager: a press runs the script (it returns in seconds, prints one line) */
  actions?: { id: string; title: string; icon?: string; script: string }[];
  /** a library of the tool the HMI loads (a path under its files): the controller gate's tool puts them in the HMI's LD_PRELOAD */
  hmiPreload?: string;
  /** what of the original kit the tool replaces: its systemd files (relative to /etc/systemd/system) and folders; taken off at the install */
  retires?: { systemd?: string[]; folders?: string[] };
  files?: { path: string; from: string; mode: string }[];
  units?: string[];
  unitsFrom?: string;
  dropins?: { unit: string; name: string }[];
  dropinsFrom?: string;
  enable?: { unit: string; target: string }[];
  download?: string;
  sha256?: string;
  /** the downloaded package's own version (default: version) */
  downloadVersion?: string;
  /** files put over the downloaded package's: its files/<path> from <from> (relative to the repo root) */
  replace?: { path: string; from: string }[];
  /** the head units the tool is for (default: ID7) */
  mguHmi?: string[];
  /** a capability this tool provides (e.g. renderer) */
  mguProvides?: string;
  /** capabilities this tool needs from other installed tools */
  mguNeeds?: string[];
  /** units started or restarted after an install */
  restart?: string[];
  /** extra names for the recovery manager's restart list */
  recmgr?: string[];
  /** true: a running service is not restarted by an update */
  keepRunning?: boolean;
  /** a command the generic tool kit runs after each install */
  postInstall?: string[];
  /** a command the generic tool kit runs once the new version runs */
  check?: string[];
  /** commands the generic tool kit runs on install and removal */
  activate?: string[];
  deactivate?: string[];
}

function sha256(file: string): string {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex');
}

function readSpec(file: string): ToolSpec {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ToolSpec;
}

/** a file entry's files: the file itself, or each file of the folder under the entry's path */
function filesOf(entry: {
  path: string;
  from: string;
  mode: string;
}): { path: string; from: string; mode: string }[] {
  const from = path.join(REPO, entry.from);

  if (!fs.existsSync(from)) {
    throw new Error(entry.from + ' is missing (built? npm run build)');
  }

  if (!fs.statSync(from).isDirectory()) {
    return [{ path: entry.path, from, mode: entry.mode }];
  }

  const files: { path: string; from: string; mode: string }[] = [];

  for (const name of fs.readdirSync(from).sort()) {
    const inner = path.join(from, name);

    if (fs.statSync(inner).isDirectory()) {
      files.push(
        ...filesOf({
          path: entry.path + '/' + name,
          from: path.relative(REPO, inner),
          mode: entry.mode,
        })
      );
    } else if (
      !name.endsWith('.d.ts') &&
      !name.endsWith('.map') &&
      !name.endsWith('.tsbuildinfo')
    ) {
      files.push({
        path: entry.path + '/' + name,
        from: inner,
        mode: entry.mode,
      });
    }
  }

  return files;
}

/** a tar.gz of a staged folder, the same bytes for the same files: sorted, root's, one time */
function pack(stage: string, out: string): void {
  execFileSync('tar', [
    '--sort=name',
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '--mtime=2026-01-01 00:00:00',
    '-czf',
    out,
    '-C',
    stage,
    '.',
  ]);
}

function buildTool(spec: ToolSpec, outDir: string): string {
  const stage = fs.mkdtempSync(path.join(outDir, '.stage-'));

  try {
    const files = (spec.files ?? []).flatMap(filesOf).map((file) => {
      const to = path.join(stage, 'files', file.path);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(file.from, to);
      return { path: file.path, mode: file.mode, sha256: sha256(to) };
    });

    for (const name of REPO_LICENSE_FILES) {
      if (files.some((file) => file.path === name)) {
        continue;
      }

      const from = path.join(REPO, name);

      if (!fs.existsSync(from)) {
        throw new Error(name + ' is missing');
      }

      const to = path.join(stage, 'files', name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      files.push({ path: name, mode: '0644', sha256: sha256(to) });
    }

    for (const unit of spec.units ?? []) {
      fs.mkdirSync(path.join(stage, 'units'), { recursive: true });
      fs.copyFileSync(
        path.join(REPO, spec.unitsFrom ?? '', unit),
        path.join(stage, 'units', unit)
      );
    }

    for (const dropin of spec.dropins ?? []) {
      const to = path.join(stage, 'dropins', dropin.unit + '.d', dropin.name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(REPO, spec.dropinsFrom ?? '', dropin.name), to);
    }

    const component = {
      id: spec.id,
      kind: 'tool',
      version: spec.version,
      title: spec.title,
      description: spec.description,
      author: spec.author,
      ...(spec.onChange ? { onChange: spec.onChange } : {}),
      ...(spec.actions ? { actions: spec.actions } : {}),
      ...(spec.hmiPreload ? { hmiPreload: spec.hmiPreload } : {}),
      ...(spec.retires ? { retires: spec.retires } : {}),
      ...(spec.mguProvides ? { mguProvides: spec.mguProvides } : {}),
      ...(spec.mguNeeds ? { mguNeeds: spec.mguNeeds } : {}),
      ...(spec.restart ? { restart: spec.restart } : {}),
      ...(spec.recmgr ? { recmgr: spec.recmgr } : {}),
      ...(spec.keepRunning !== undefined
        ? { keepRunning: spec.keepRunning }
        : {}),
      ...(spec.postInstall ? { postInstall: spec.postInstall } : {}),
      ...(spec.check ? { check: spec.check } : {}),
      ...(spec.activate ? { activate: spec.activate } : {}),
      ...(spec.deactivate ? { deactivate: spec.deactivate } : {}),
      files,
      units: (spec.units ?? []).map((name) => ({ name })),
      dropins: spec.dropins ?? [],
      enable: spec.enable ?? [],
      mguHmi: spec.mguHmi ?? ['ID7'],
    };
    fs.writeFileSync(
      path.join(stage, 'component.json'),
      JSON.stringify(component, null, 2) + '\n'
    );
    const out = path.join(outDir, spec.id + '@' + spec.version + '.tgz');
    pack(stage, out);
    return out;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** a published package: downloaded once, checked; with "replace", our files put over its own */
function downloadTool(spec: ToolSpec, outDir: string): string {
  const name = spec.id + '@' + (spec.downloadVersion ?? spec.version) + '.tgz';
  const cached = path.join(DOWNLOADS, name);
  fs.mkdirSync(DOWNLOADS, { recursive: true });

  if (!fs.existsSync(cached) || sha256(cached) !== spec.sha256) {
    console.log('make-tool-packages: downloading ' + spec.download);
    execFileSync('curl', [
      '-fsSL',
      '-o',
      cached + '.part',
      spec.download ?? '',
    ]);
    fs.renameSync(cached + '.part', cached);
  }

  if (sha256(cached) !== spec.sha256) {
    throw new Error(name + ': its sha256 is not the one tool.json names');
  }

  return editedTool(spec, cached, outDir);
}

/**
 * A published package with its author, and our files over some of its own when tool.json names any: its component.json
 * with the author, the tool's version and those files' sha256
 */
function editedTool(
  spec: ToolSpec,
  downloaded: string,
  outDir: string
): string {
  const stage = path.join(outDir, '.stage-' + spec.id);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  try {
    execFileSync('tar', ['-xzf', downloaded, '-C', stage]);
    const componentFile = path.join(stage, 'component.json');
    const component = JSON.parse(fs.readFileSync(componentFile, 'utf8')) as {
      version: string;
      author?: string;
      retires?: { systemd?: string[]; folders?: string[] };
      files: { path: string; sha256?: string }[];
    };

    for (const r of spec.replace ?? []) {
      const from = path.join(REPO, r.from);
      const entry = component.files.find((f) => f.path === r.path);

      if (!fs.existsSync(from)) {
        throw new Error(r.from + ' is missing (the build its tool.json names)');
      }

      if (!entry) {
        throw new Error(
          spec.id + ': the package has no file ' + r.path + ' to replace'
        );
      }

      fs.copyFileSync(from, path.join(stage, 'files', r.path));
      entry.sha256 = sha256(from);
    }

    component.version = spec.version;
    component.author = spec.author;

    if (spec.retires) {
      component.retires = spec.retires;
    }

    fs.writeFileSync(componentFile, JSON.stringify(component, null, 2) + '\n');
    const out = path.join(outDir, spec.id + '@' + spec.version + '.tgz');
    execFileSync('tar', ['-czf', out, '-C', stage, '.']);
    return out;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function main(): void {
  const [out, ...specs] = process.argv.slice(2);

  if (!out || !specs.length) {
    throw new Error(
      'usage: car-make-tool-packages <out folder> <tool.json> ...'
    );
  }

  const outDir = path.resolve(out);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const file of specs) {
    const spec = readSpec(path.resolve(file));

    if (!spec.author) {
      throw new Error(file + ' has no "author"');
    }

    const packed = spec.download
      ? downloadTool(spec, outDir)
      : buildTool(spec, outDir);
    console.log(
      'make-tool-packages: ' +
        path.relative(REPO, packed) +
        ' (' +
        Math.round(fs.statSync(packed).size / 1024) +
        ' KiB)'
    );
  }
}

try {
  main();
} catch (e) {
  console.error(
    'make-tool-packages: ' + (e instanceof Error ? e.message : String(e))
  );
  process.exit(1);
}

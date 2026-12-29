#!/usr/bin/env node
/**
 * A USB stick for the App manager: the packages of the repo it runs in (its root: npm run stick; dist/packages/: the
 * App manager and its helper, the apps, or idrive7-tools' tools) into <stick>/mgu-apps/, with catalog.json (each
 * package's sha256: the helper refuses a damaged copy). Packages already in the folder stay, one of the same name is
 * replaced, and the catalog lists every package in the folder: the three repos write the same stick one after another.
 *   npm run stick -- <stick folder> [name ...]
 * A name is an app's or a tool's id (app-manager, app-manager-helper, mgu-render ...). Without names: every package.
 * npm run stick builds them first (npm run package).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** the repo whose packages go on the stick: npm runs its scripts at the repo's root */
const REPO = process.cwd();
const COLLECTED = path.join(REPO, 'dist', 'packages');
const STICK_FOLDER = 'mgu-apps';

function sha256(file: string): string {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex');
}

/** a package file's name: mgu-render@0.7.0.tgz -> mgu-render */
function packageName(file: string): string {
  return file.slice(0, file.lastIndexOf('@'));
}

function packagesToCopy(named: string[]): string[] {
  const collected = fs.existsSync(COLLECTED) ? fs.readdirSync(COLLECTED) : [];
  const available = collected.filter((name) => /\.(tgz|mgu)$/.test(name));

  if (!named.length) {
    return available.map((name) => path.join(COLLECTED, name));
  }

  return named.map((wanted) => {
    const file = available.find((name) => packageName(name) === wanted);

    if (!file) {
      throw new Error(
        'no package of ' +
          wanted +
          ' (here: ' +
          available.map(packageName).join(', ') +
          ')'
      );
    }

    return path.join(COLLECTED, file);
  });
}

function main(): void {
  const stick = process.argv[2];

  if (!stick || !fs.existsSync(stick)) {
    throw new Error('usage: npm run stick -- <stick folder> [name ...]');
  }

  const folder = path.join(stick, STICK_FOLDER);
  fs.mkdirSync(folder, { recursive: true });

  for (const file of packagesToCopy(process.argv.slice(3))) {
    fs.copyFileSync(file, path.join(folder, path.basename(file)));
    console.log('make-stick: ' + path.basename(file));
  }

  const catalog = {
    packages: fs
      .readdirSync(folder)
      .filter((name) => /\.(tgz|mgu)$/.test(name))
      .sort()
      .map((name) => ({ file: name, sha256: sha256(path.join(folder, name)) })),
  };
  fs.writeFileSync(
    path.join(folder, 'catalog.json'),
    JSON.stringify(catalog, null, 2) + '\n'
  );
  console.log(
    'make-stick: ' +
      folder +
      ' (' +
      catalog.packages.length +
      ' packages, catalog.json)'
  );
}

try {
  main();
} catch (e) {
  console.error('make-stick: ' + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
}

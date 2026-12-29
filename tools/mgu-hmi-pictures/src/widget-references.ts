/**
 * Asset folders that hold no texture packs themselves. Many pictures (the G-force meter, the IllustrationSimple ones:
 * phone with gear, ...) are not in their assetDB folder: its widget.pbw holds only a protobuf string, the path
 * "deliveries/GForceMeter/id7_gforcemeter" under <area>/widgetasset/, where the packs are. Other widgets name another
 * widget ("gforce_meter", "waiting"): <area>/widgetasset/<name>/, whose .pbw (any name) has the deliveries path.
 * The same as Hmi's idrive7-hmi/tools/gids.js (referencedPackFolders), so a GID's pictures come out in the same
 * order and numbers as Hmi's GID export. A folder tied to its pack by its name only
 * (EEW/baukasten/id7_battery and widgetasset/deliveries/Battery/id7_battery) is followed as gids.js does.
 */
import * as fs from 'fs';
import * as path from 'path';

/** a folder's texture packs end with this (id7_..._bitmaps.res, bitmaps.res) */
export const PACK_FILE_SUFFIX = 'bitmaps.res';

/** gids.js gives up on a widget that points on this far (the pbw strings are BMW's data: a loop must end) */
const MAX_FOLDERS_FOLLOWED = 60;
/** a protobuf string is its length byte and its characters: shorter ones are not a path */
const MIN_PATH_LENGTH = 3;
const PATH_CHARACTERS = /^[A-Za-z0-9_\-./]+$/;

const packFolderIndexes = new Map<string, Map<string, string[]>>();

/** every folder with packs under <area>/widgetasset, by its lowercase name without "id7_" */
function packFoldersByName(
  dataDir: string,
  area: string
): Map<string, string[]> {
  const key = dataDir + '|' + area;
  const cached = packFolderIndexes.get(key);

  if (cached) {
    return cached;
  }

  const index = new Map<string, string[]>();
  const walk = (folder: string): void => {
    for (const name of fs.readdirSync(path.join(dataDir, folder)).sort()) {
      const sub = folder + '/' + name;

      if (fs.statSync(path.join(dataDir, sub)).isDirectory()) {
        walk(sub);
      } else if (name.endsWith(PACK_FILE_SUFFIX)) {
        const packName = path.posix
          .basename(folder)
          .toLowerCase()
          .replace(/^id7_/, '');
        const folders = index.get(packName) ?? [];

        if (!folders.includes(folder)) {
          folders.push(folder);
        }

        index.set(packName, folders);
      }
    }
  };
  const rootFolder = area + '/widgetasset';

  if (fs.existsSync(path.join(dataDir, rootFolder))) {
    walk(rootFolder);
  }

  packFolderIndexes.set(key, index);
  return index;
}

export function hasPacks(dataDir: string, folder: string): boolean {
  const dir = path.join(dataDir, folder);

  return (
    fs.existsSync(dir) &&
    fs.readdirSync(dir).some((name) => name.endsWith(PACK_FILE_SUFFIX))
  );
}

/** the folders with texture packs that an asset folder's widget.pbw files point at (followed on through the widgets' own) */
export function referencedPackFolders(
  dataDir: string,
  folder: string,
  seen = new Set<string>()
): string[] {
  if (seen.size > MAX_FOLDERS_FOLLOWED) {
    return [];
  }

  const dir = path.join(dataDir, folder);
  const pbwFiles = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.pbw'))
        .sort()
    : [];
  // bmw/id7 or common/id7: its widgetasset, then the one a level up (bmw/widgetasset)
  const beforeAssetDb = folder.split('/assetDB/')[0] ?? folder;
  const area = beforeAssetDb.split('/').slice(0, 2).join('/');
  const widgetAssetFolders = [
    area + '/widgetasset',
    path.posix.dirname(area) + '/widgetasset',
  ];
  const found: string[] = [];

  for (const pbwFile of pbwFiles) {
    const bytes = fs.readFileSync(path.join(dir, pbwFile));

    for (const text of protobufStrings(bytes)) {
      for (const widgetAssetFolder of widgetAssetFolders) {
        const candidate = widgetAssetFolder + '/' + text;

        if (seen.has(candidate)) {
          continue;
        }

        if (hasPacks(dataDir, candidate)) {
          seen.add(candidate);
          found.push(candidate);
        } else if (isFolder(path.join(dataDir, candidate))) {
          seen.add(candidate);
          found.push(...referencedPackFolders(dataDir, candidate, seen));
        }
      }
    }
  }

  if (found.length === 0 && seen.size === 0) {
    const named = packFoldersByName(dataDir, area).get(
      path.posix.basename(folder).toLowerCase().replace(/^id7_/, '')
    );

    if (named) {
      found.push(...named);
    }
  }

  return found;
}

/**
 * Every run of bytes that is a length byte and that many path characters, tried at each offset (a .pbw is not parsed:
 * its strings are found where they are). BMW's text: never a path that leaves the HMI's data.
 */
function protobufStrings(bytes: Buffer): string[] {
  const strings: string[] = [];

  for (let at = 0; at + 1 < bytes.length; at++) {
    const length = bytes[at] ?? 0;

    if (length < MIN_PATH_LENGTH || at + 1 + length > bytes.length) {
      continue;
    }

    const text = bytes.toString('latin1', at + 1, at + 1 + length);

    if (!PATH_CHARACTERS.test(text)) {
      continue;
    }

    if (text.startsWith('/') || text.split('/').includes('..')) {
      continue;
    }

    strings.push(text);
  }

  return strings;
}

function isFolder(fullPath: string): boolean {
  return fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory();
}

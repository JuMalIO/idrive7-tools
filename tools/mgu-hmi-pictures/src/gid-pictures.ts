/**
 * A GID's pictures, from the unit's own files. The HMI's asset index (bmw/id7/assetDB/resources.ptr, protobuf text)
 * names each asset folder with the GIDs that draw it:
 *   resourcebundle { contextresource { type: ... file: "bmw/id7/assetDB/.../widget.pbw" gid { id: "MYV_..." numericId: 5195 } } }
 * (the GID's number is 0x50000000 + numericId; its name in the HMI program is "GID_" + id). A GID has a folder per
 * variant, a car series' among them (the interior's preview: F40, G15, G20, ...); a unit holds its own series' only,
 * so the folders that exist are the car's. A GID's pictures are its folders' packs (sorted by file name), each pack's
 * textures in file order: numbered from 1, as Hmi's GID export numbers them (idrive7-hmi/tools/gids.js), so the
 * numbers in Hmi's graphics pages are the ones to ask for.
 *   A folder holding only a widget.pbw has its packs elsewhere (the G-force meter, the IllustrationSimple pictures):
 * they are followed as gids.js does (widget-references.ts).
 */
import * as fs from 'fs';
import * as path from 'path';
import { namesByHash, PackTexture, rgbaOf, texturesOf } from './ramses-pack';
import {
  hasPacks,
  PACK_FILE_SUFFIX,
  referencedPackFolders,
} from './widget-references';

/** the HMI's data (/mnt/dataro/data is a link to dataro1: 0770 sps_8000:mgu_dataro) */
export const HMI_DATA_DIR = '/mnt/dataro/data/hmi';
const ASSET_INDEX = 'bmw/id7/assetDB/resources.ptr';
const GID_NUMBER_BASE = 0x50000000;

export interface GidPicture extends PackTexture {
  /** the pack it is in */
  packFile: string;
}

/** a GID's folders (relative to the HMI's data), by its name ("GID_MYV_...", upper case) and by its number */
interface AssetIndex {
  byName: Map<string, string[]>;
  byNumber: Map<number, string[]>;
}

function addFolder<Key>(
  map: Map<Key, string[]>,
  key: Key,
  folder: string
): void {
  const folders = map.get(key) ?? [];

  if (!folders.includes(folder)) {
    folders.push(folder);
  }

  map.set(key, folders);
}

/** the asset index's text -> each GID's folders */
export function readAssetIndex(text: string): AssetIndex {
  const index: AssetIndex = { byName: new Map(), byNumber: new Map() };

  for (const bundle of text.split(/\nresourcebundle \{/)) {
    const file = /contextresource \{\s*type: \w+\s*file: "([^"]+)"/.exec(
      bundle
    )?.[1];

    // only folders inside the HMI's data (a path is BMW's text: never one that leaves it)
    if (!file || file.startsWith('/') || file.split('/').includes('..')) {
      continue;
    }

    const folder = path.posix.dirname(file);
    const gidPattern = /gid \{\s*id: "([^"]+)"\s*numericId: (\d+)/g;
    let gid = gidPattern.exec(bundle);

    while (gid) {
      addFolder(index.byName, 'GID_' + (gid[1] ?? '').toUpperCase(), folder);
      addFolder(index.byNumber, GID_NUMBER_BASE + Number(gid[2]), folder);
      gid = gidPattern.exec(bundle);
    }
  }

  return index;
}

export class GidPictures {
  private index: AssetIndex | null = null;
  /** the packs read last (one GID's: an app asks for several pictures of one GID in a row) */
  private packs = new Map<string, Buffer>();

  constructor(private readonly dataDir: string) {}

  /** a GID's folders: by its name (with or without "GID_", any case) or its number; [] for a GID with none */
  private foldersOf(gid: string | number): string[] {
    // read once a run (the service ends when idle)
    const index = (this.index ??= readAssetIndex(
      fs.readFileSync(path.join(this.dataDir, ASSET_INDEX), 'utf8')
    ));

    if (typeof gid === 'number') {
      return index.byNumber.get(gid) ?? [];
    }

    if (/^\d+$/.test(gid)) {
      return index.byNumber.get(Number(gid)) ?? [];
    }

    const name = gid.toUpperCase();
    return (
      this.index.byName.get(name.startsWith('GID_') ? name : 'GID_' + name) ??
      []
    );
  }

  /** a GID's pictures, numbered from 1 in this order; [] when its folders hold none on this unit */
  list(gid: string | number): GidPicture[] {
    const pictures: GidPicture[] = [];
    const packs = new Map<string, Buffer>();

    for (const folder of this.foldersOf(gid)) {
      if (!fs.existsSync(path.join(this.dataDir, folder))) {
        continue;
      }

      for (const packFolder of this.packFoldersOf(folder)) {
        const dir = path.join(this.dataDir, packFolder);
        const packFiles = fs
          .readdirSync(dir)
          .filter((name) => name.endsWith(PACK_FILE_SUFFIX))
          .sort();

        for (const name of packFiles) {
          const packFile = path.join(dir, name);
          const pack = this.packs.get(packFile) ?? fs.readFileSync(packFile);
          const idsFile = packFile + '.ids';
          const names = namesByHash(
            fs.existsSync(idsFile) ? fs.readFileSync(idsFile, 'utf8') : ''
          );
          packs.set(packFile, pack);

          for (const texture of texturesOf(pack, names)) {
            pictures.push({ ...texture, packFile });
          }
        }
      }
    }

    this.packs = packs;
    return pictures;
  }

  /** the folders with an asset folder's packs: its own, or those its widget.pbw points at (widget-references.ts) */
  private packFoldersOf(folder: string): string[] {
    if (hasPacks(this.dataDir, folder)) {
      return [folder];
    }

    return referencedPackFolders(this.dataDir, folder);
  }

  /** picture `number` (from 1) of a GID: its size and RGBA (straight alpha, rows top-down) */
  picture(
    gid: string | number,
    number: number
  ): { picture: GidPicture; rgba: Buffer } {
    const pictures = this.list(gid);
    const picture = pictures[number - 1];

    if (!picture) {
      throw new Error(
        String(gid) +
          ' has ' +
          String(pictures.length) +
          ' pictures on this unit, no picture ' +
          String(number)
      );
    }

    const pack =
      this.packs.get(picture.packFile) ?? fs.readFileSync(picture.packFile);
    return { picture, rgba: rgbaOf(pack, picture) };
  }
}

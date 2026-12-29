/**
 * mgu-hmi-fonts: the HMI's own fonts for apps, drawn as glyph atlases at the size an app asks for, from the unit's
 * files. An app can't read them itself (the HMI's data, /mnt/dataro/dataro1, is 0770 sps_8000:mgu_dataro: EACCES) and
 * the unit has no font rasteriser an app could use for the renderer (mgu-render draws glyph quads from an alpha atlas).
 * This runs as nobody with the group mgu_dataro (its unit), so it can read the fonts and nothing else of the unit's;
 * the font file itself never goes to an app. No atlas is kept: the app saves what it gets.
 *
 * Started by systemd at an app's first request (mgu-hmi-fonts.socket, /run/mgu-hmi-fonts/fonts.sock, group
 * tm_oap_app: apps only); ends when idle (../../../shared/src/one-request-server.ts). One request per connection, a line of JSON:
 *   {"font": "regular" | "light", "size": 46, "characters": "0123456789.,"}
 * the answer (an atlas as oap-kit's baked-fonts.ts reads them; a glyph is
 * [x, y, w, h, ox, oy, advance]):
 *   {"size": 46, "ascent": 42, "descent": 14, "atlasW": 1024, "atlasH": 112, "glyphs": {"48": [...], ...}}\n, then
 *   atlasW x atlasH bytes: 8-bit alpha, rows top-down
 *   anything wrong:  {"error": "..."}\n
 * The client (oap-kit's hmi-fonts.ts) reads the answer to the connection's end.
 *
 *   node server.js                              under systemd (the socket as fd 3)
 *   node server.js --listen <socket> --data <HMI data folder>     on the PC, to try it (Hmi's bmw/hmi/data)
 */
import * as fs from 'fs';
import * as path from 'path';
import { makeAtlas } from './atlas';
import { answerLine, argument, log, runService } from './one-request-server';
import { TrueTypeFont } from './truetype';

/** the HMI's data (/mnt/dataro/data is a link to dataro1: 0770 sps_8000:mgu_dataro) */
const HMI_DATA_DIR = '/mnt/dataro/data/hmi';
const FONT_FOLDER = 'common/font';

/** the fonts an app can ask for: the HMI's Latin text fonts (BMW Type; the CJK and symbol fonts are bitmap fonts) */
const FONT_FILES: Record<string, string> = {
  regular: 'BMWTARG.ttf',
  light: 'BMWTALG.ttf',
};

/** the sizes the renderer's atlas can hold: one glyph at most 1024 px */
const MIN_SIZE_PX = 8;
const MAX_SIZE_PX = 200;
/** an atlas of this many characters at most (the apps ask for ASCII and a few signs: ~110) */
const MAX_CHARACTERS = 400;

const NAME = 'mgu-hmi-fonts';
/** a request is one short line: 400 characters of up to 4 bytes, and the rest of the line */
const MAX_REQUEST_BYTES = 2048;

interface Request {
  font: string;
  size: number;
  characters: string;
}

function parseRequest(fields: Record<string, unknown>): Request {
  const font = fields['font'];
  const size = fields['size'];
  const characters = fields['characters'];

  if (
    typeof font !== 'string' ||
    !Object.prototype.hasOwnProperty.call(FONT_FILES, font)
  ) {
    throw new Error('"font" is one of ' + Object.keys(FONT_FILES).join(', '));
  }

  if (
    typeof size !== 'number' ||
    !Number.isInteger(size) ||
    size < MIN_SIZE_PX ||
    size > MAX_SIZE_PX
  ) {
    throw new Error(
      '"size" is a whole number of pixels, ' +
        String(MIN_SIZE_PX) +
        ' to ' +
        String(MAX_SIZE_PX)
    );
  }

  if (
    typeof characters !== 'string' ||
    Array.from(characters).length === 0 ||
    Array.from(characters).length > MAX_CHARACTERS
  ) {
    throw new Error(
      '"characters" is 1 to ' + String(MAX_CHARACTERS) + ' characters'
    );
  }

  return { font, size, characters };
}

class Fonts {
  /** the fonts read so far (the service ends when idle) */
  private readonly fonts = new Map<string, TrueTypeFont>();

  constructor(private readonly dataDir: string) {}

  get(family: string): TrueTypeFont {
    const known = this.fonts.get(family);

    if (known) {
      return known;
    }

    const fileName = FONT_FILES[family];

    if (!fileName) {
      throw new Error('no font ' + family);
    }

    const file = path.join(this.dataDir, FONT_FOLDER, fileName);
    const font = new TrueTypeFont(fs.readFileSync(file));
    this.fonts.set(family, font);
    return font;
  }
}

/** the answer to a request: a JSON line, with the atlas' alpha after it */
function answer(fonts: Fonts, fields: Record<string, unknown>): Buffer[] {
  const request = parseRequest(fields);
  const atlas = makeAtlas(
    fonts.get(request.font),
    request.size,
    request.characters
  );
  log(
    request.font +
      ' ' +
      String(request.size) +
      ' px: ' +
      String(Object.keys(atlas.glyphs).length) +
      ' glyphs'
  );
  return [
    answerLine({
      size: atlas.size,
      ascent: atlas.ascent,
      descent: atlas.descent,
      atlasW: atlas.atlasW,
      atlasH: atlas.atlasH,
      glyphs: atlas.glyphs,
    }),
    atlas.alpha,
  ];
}

runService(NAME, () => {
  const fonts = new Fonts(argument('--data') ?? HMI_DATA_DIR);
  return {
    name: NAME,
    maxRequestBytes: MAX_REQUEST_BYTES,
    answer: (request) => answer(fonts, request),
  };
});

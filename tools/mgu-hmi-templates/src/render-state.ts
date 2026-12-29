/**
 * What mgu-render's page templates are, printed at the helper's start (the helper's log): which layouts its template
 * folder holds (`layouts`, one line a layout), why one was left out (`log`, the generator's notes: "no wide-noback layout:
 * <file> defines LT_State_A4A_NewsDetailsPlayer"), how the build and the boot count went (`status.json`, `hmi-boot`) and
 * what this HMI start mounted (the marker). On the car 2026-12-20 the renderer offered `page` and `wide` but not
 * `wide-noback`, and nothing in the exported logs said why.
 */
import * as fs from 'fs';
import * as path from 'path';
import { MGU_RENDER_DIR, readText } from './system';

/** the marker the renderer's boot step writes once its templates are mounted: a line for each layout mounted */
const HMI_TEMPLATE_MARKER = '/run/mgu-render/hmi-template';
const MAX_TEXT_CHARS = 1500;
/** the HMI's widget folder the templates are mounted over, and the renderer's page names in it */
const HMI_WIDGET_DIR = '/mnt/dataro/data/hmi/bmw/widget';
const MOUNT_TABLE = '/proc/self/mountinfo';
const RENDER_PAGE_NAMES = [
  'LT_State_A4A_WelcomeApp',
  'LT_State_A4A_StockExchange',
  'LT_State_A4A_NewsDetailsPlayer',
];

/** a file's text on one line, "missing" when it is not there */
function oneLine(file: string): string {
  const text = readText(file);

  if (text === undefined) {
    return 'missing';
  }

  return text
    .trim()
    .replace(/\s*\n\s*/g, ' | ')
    .slice(0, MAX_TEXT_CHARS);
}

function realPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return 'missing';
  }
}

/** the mounts of the HMI's widgets (the renderer's copy and our pages' copy, one line each) */
function mountLines(): string[] {
  const text = readText(MOUNT_TABLE) ?? '';
  return text.split('\n').filter((line) => line.includes('/widget'));
}

export function printRenderState(): void {
  const folder = path.join(MGU_RENDER_DIR, 'hmi');
  console.log('mgu-render layouts: ' + oneLine(path.join(folder, 'layouts')));
  console.log(
    'mgu-render generator notes: ' + oneLine(path.join(folder, 'log'))
  );
  console.log(
    'mgu-render status: ' + oneLine(path.join(MGU_RENDER_DIR, 'status.json'))
  );
  console.log(
    'mgu-render boot count: ' + oneLine(path.join(MGU_RENDER_DIR, 'hmi-boot'))
  );
  console.log(
    'mgu-render mounted at this start: ' + oneLine(HMI_TEMPLATE_MARKER)
  );
  console.log(
    'mgu-render widget folder: ' +
      HMI_WIDGET_DIR +
      ' -> ' +
      realPath(HMI_WIDGET_DIR) +
      '; page files there: ' +
      RENDER_PAGE_NAMES.map(
        (name) =>
          name +
          (fs.existsSync(HMI_WIDGET_DIR + '/' + name + '.pbw') ? ' yes' : ' no')
      ).join(', ')
  );
  console.log(
    'mgu-render mounts over widget folders: ' +
      mountLines().join(' | ').slice(0, MAX_TEXT_CHARS)
  );
}

/**
 * What an app asks for: its build.json "hmiTemplates", which make-package writes into its package.json as
 * "mguHmiTemplates" (the app build's read-build-json has the same shape). Each is a page
 * template for the app's states: a copy of one of the HMI's stock list pages with mgu-render's surface behind its list,
 * under a page type name the HMI knows but no widget file defines (the app's rhmiData names it as its states' type).
 *   A package's declarations are data from a package: each one is checked here, and one that doesn't fit is refused
 * with its reason, not built.
 */

/** one page template an app asks for */
export interface HmiTemplate {
  /** the page type the app's states name (LT_State_A4A_NewsDetailsPlayer): the template's widget type and file name */
  name: string;
  /** the stock page it is a copy of (LT_State_Regular_ContentHidden) */
  stock: string;
  /**
   * the surface shown without this many columns at its right edge (0: all of it): what the app draws there never shows
   * on this page, also while the HMI slides between pages (both show the one surface then)
   */
  surfaceCropRight: number;
  /**
   * a top list put above the page's list, in the same column on its panel: its rows stay while the list below scrolls;
   * undefined: none
   */
  dynamicTop?: {
    /** the stock page it comes from (LT_State_Regular_2RowDyn_NRow) */
    donor: string;
    /** the list (its child, render pass and layout element: ListDyn) */
    list: string;
    /** the page's list it goes above (List) */
    above: string;
    /**
     * the height the list below may take at most (px): the column's six rows less the top list's (the HMI doesn't
     * shrink a list for one above it: it pushes it off the screen's bottom)
     */
    aboveMaxHeight: number;
  };
}

/** an app's template, and whose it is */
export interface AppTemplate {
  app: string;
  template: HmiTemplate;
}

/** a page type: the HMI's state widgets are all LT_State_<name> */
const PAGE_NAME = /^LT_State_[A-Za-z0-9_]{1,100}$/;
/** a child widget's name in a stock page (ListDyn, List) */
const CHILD_NAME = /^[A-Za-z0-9_]{1,100}$/;
const SCREEN_WIDTH_PX = 1920;
const SCREEN_HEIGHT_PX = 720;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(
  value: unknown,
  min: number,
  max: number
): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function textMatching(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

/** one declaration as an HmiTemplate; throws with what is wrong */
export function templateOf(value: unknown): HmiTemplate {
  if (!isObject(value)) {
    throw new Error('not an object');
  }

  if (!textMatching(value['name'], PAGE_NAME)) {
    throw new Error('name is not a page type (LT_State_...)');
  }

  if (!textMatching(value['stock'], PAGE_NAME)) {
    throw new Error('stock is not a page type (LT_State_...)');
  }

  const surfaceCropRight = value['surfaceCropRight'] ?? 0;

  if (!isWholeNumber(surfaceCropRight, 0, SCREEN_WIDTH_PX - 1)) {
    throw new Error('surfaceCropRight is not a number of columns');
  }

  const template: HmiTemplate = {
    name: value['name'],
    stock: value['stock'],
    surfaceCropRight,
  };
  const top = value['dynamicTop'];

  if (top === undefined) {
    return template;
  }

  if (!isObject(top)) {
    throw new Error('dynamicTop is not an object');
  }

  if (
    !textMatching(top['donor'], PAGE_NAME) ||
    !textMatching(top['list'], CHILD_NAME) ||
    !textMatching(top['above'], CHILD_NAME) ||
    !isWholeNumber(top['aboveMaxHeight'], 1, SCREEN_HEIGHT_PX)
  ) {
    throw new Error(
      'dynamicTop needs donor (a page type), list, above and aboveMaxHeight (px)'
    );
  }

  template.dynamicTop = {
    donor: top['donor'],
    list: top['list'],
    above: top['above'],
    aboveMaxHeight: top['aboveMaxHeight'],
  };
  return template;
}

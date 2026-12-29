/**
 * mgu-hmi-templates: the page templates our apps ask for, made from this unit's own HMI files.
 *   node build.js --out <folder> [--hmi <HmiMain3D> --stock <Spec_State_Merged.pbw> --render-template <pbw>]
 * On its stdin what the installed apps ask for, {"apps": [{"app": "<id>", "templates": [<build.json hmiTemplates>]}]};
 * writes <name>.pbw into the folder for each template it made, and on its stdout what it did:
 *   {"made": [{"app", "name", "bytes"}], "refused": [{"app", "name", "reason"}], "problem": "<why nothing was made>"}
 *
 * The App manager's helper runs it as nobody with the group mgu_dataro (the HMI's files are 0770 to that group) after
 * an install that changes what is asked for, and puts what it made next to mgu-render's own template, whose boot step
 * mounts every *.pbw there into the HMI's widgets before the HMI starts. The HMI reads its pages only at its start, and
 * an app's states name their page in the app's rhmiData: so an app asks in its package, not while it runs, and a
 * template is used from the next start.
 *   The names are the HMI's own (HmiMain3D knows every page type by number; an app can't make up a new one) and the free
 * ones are few: a page type the HMI knows and no stock widget file defines. Every app shares them, so a name goes to
 * the first app by id that asks for it; the others' are refused, as are names the HMI defines itself (the template
 * would replace BMW's page) and mgu-render's own template.
 *   The made pages belong to one HMI build (its identifier numbers): after a firmware update the PC installer is run
 * again, as for mgu-render's template.
 * The options other than --out are for trying it on the PC with files copied from a unit.
 */
import * as fs from 'fs';
import * as path from 'path';
import { readIdentifiers } from './hmi-identifiers';
import { makeListTemplate, stockFileDefines } from './list-template';
import { AppTemplate, templateOf } from './templates';

const HMI_PROGRAM = '/usr/bin/HmiMain3D';
/** the HMI's widget file of its state pages (two places seen on units) */
const HMI_STATE_WIDGETS = [
  '/data/hmi/common/widget/generated/Spec_State_Merged.pbw',
  '/mnt/dataro/data/hmi/common/widget/generated/Spec_State_Merged.pbw',
];
/** mgu-render's templates, made at its install: the page layout's, and the three wide layouts' (mgu-render 0.8.0) */
const RENDER_TEMPLATE_FOLDER = '/var/opt/mgu-render/hmi';
const RENDER_TEMPLATE_NAMES = [
  'LT_State_A4A_WelcomeApp',
  'LT_State_A4A_StockExchange',
  'LT_State_A4A_NewsDetailsPlayer',
  'LT_State_A4A_WeatherOverviewPlayer',
];
/**
 * The template the surface and its values come from: the whole width from the title bar's bottom edge (wide-noback-tall,
 * 1920 x 644 at y 76: the box our apps draw in), else the full-screen page a little lower (wide-noback), else wide. A
 * unit whose renderer made none of them has no such page: no donor, nothing made.
 */
const DONOR_NAMES = [
  'LT_State_A4A_WeatherOverviewPlayer',
  'LT_State_A4A_NewsDetailsPlayer',
  'LT_State_A4A_StockExchange',
];

interface Made {
  app: string;
  name: string;
  bytes: number;
}

interface Refused {
  app: string;
  name: string;
  reason: string;
}

interface Result {
  made: Made[];
  refused: Refused[];
  problem?: string;
}

interface Files {
  out: string;
  hmi: string;
  stock: string | undefined;
  renderTemplate: string;
}

function optionOf(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

const DONOR_FILES = DONOR_NAMES.map(
  (name) => RENDER_TEMPLATE_FOLDER + '/' + name + '.pbw'
);
/** where a unit whose renderer made no wide template is looked at (the message names it) */
const DEFAULT_DONOR = DONOR_FILES[0] ?? '';

/** the first of mgu-render's wide templates that is there */
function renderDonor(): string | undefined {
  return DONOR_FILES.find((file) => fs.existsSync(file));
}

function filesFrom(args: string[]): Files {
  const out = optionOf(args, '--out');

  if (!out) {
    throw new Error(
      'usage: build.js --out <folder> (what the apps ask for on stdin)'
    );
  }

  return {
    out,
    hmi: optionOf(args, '--hmi') ?? HMI_PROGRAM,
    stock:
      optionOf(args, '--stock') ??
      HMI_STATE_WIDGETS.find((file) => fs.existsSync(file)),
    renderTemplate:
      optionOf(args, '--render-template') ?? renderDonor() ?? DEFAULT_DONOR,
  };
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface AppRequest {
  app: string;
  templates: unknown[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** the request's apps: an id each, and what it declared ([] when nothing) */
function appRequestsOf(request: unknown): AppRequest[] {
  const apps = isObject(request) ? request['apps'] : undefined;

  if (!Array.isArray(apps)) {
    throw new Error('the request has no "apps" list');
  }

  const requests: AppRequest[] = [];

  for (const entry of apps as unknown[]) {
    if (isObject(entry) && typeof entry['app'] === 'string') {
      const templates = entry['templates'];
      requests.push({
        app: entry['app'],
        templates: Array.isArray(templates) ? (templates as unknown[]) : [],
      });
    }
  }

  return requests;
}

/** a declaration's name for the log, also when the declaration is not one */
function nameOf(value: unknown): string {
  return isObject(value) && typeof value['name'] === 'string'
    ? value['name']
    : '?';
}

/** the request's declarations, in the order names are given out: by app id, then as the app lists them */
function requestedTemplates(
  request: unknown,
  refused: Refused[]
): AppTemplate[] {
  const byId = appRequestsOf(request).sort((a, b) =>
    a.app.localeCompare(b.app)
  );
  const requested: AppTemplate[] = [];

  for (const { app, templates } of byId) {
    for (const value of templates) {
      try {
        requested.push({ app, template: templateOf(value) });
      } catch (e) {
        refused.push({ app, name: nameOf(value), reason: messageOf(e) });
      }
    }
  }

  return requested;
}

function build(files: Files, request: unknown): Result {
  const result: Result = { made: [], refused: [] };
  const requested = requestedTemplates(request, result.refused);

  if (!requested.length) {
    return result;
  }

  for (const file of [files.hmi, files.renderTemplate]) {
    if (!fs.existsSync(file)) {
      result.problem = file + ' is not there';
      return result;
    }
  }

  if (!files.stock) {
    result.problem = 'none of ' + HMI_STATE_WIDGETS.join(', ') + ' is there';
    return result;
  }

  const ids = readIdentifiers(files.hmi);
  const stock = fs.readFileSync(files.stock);
  const renderTemplate = fs.readFileSync(files.renderTemplate);
  const owners = new Map<string, string>();

  for (const { app, template } of requested) {
    const refuse = (reason: string): void => {
      result.refused.push({ app, name: template.name, reason });
    };
    const owner = owners.get(template.name);

    if (RENDER_TEMPLATE_NAMES.includes(template.name)) {
      refuse("one of mgu-render's own templates");
      continue;
    }

    if (owner !== undefined) {
      refuse('already given to ' + owner);
      continue;
    }

    try {
      if (stockFileDefines(ids, stock, template.name)) {
        refuse("the HMI defines it: the template would replace BMW's page");
        continue;
      }

      const page = makeListTemplate(ids, stock, renderTemplate, template);
      fs.writeFileSync(path.join(files.out, template.name + '.pbw'), page, {
        mode: 0o644,
      });
      owners.set(template.name, app);
      result.made.push({ app, name: template.name, bytes: page.length });
    } catch (e) {
      refuse(messageOf(e));
    }
  }

  return result;
}

function main(): void {
  const files = filesFrom(process.argv.slice(2));
  const request: unknown = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(build(files, request)) + '\n');
}

main();

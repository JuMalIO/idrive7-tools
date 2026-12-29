/**
 * The App manager's optional change script (the helper runs it for `tool <id>`, `app <id>` and `start`): it rebuilds
 * the pages ahead of the next HMI start when the App manager changes an installed app. The tool's core does not need
 * this hook: the boot guard's boot.js finds the installed apps in the OAP platform's folders and builds them when asked.
 */
import { describe, installedApps } from './system';
import { buildPages, buildPagesIfAsked } from './pages';
import { printRenderState } from './render-state';
import {
  checkLayoutsAfterInstall,
  checkLayoutsAfterStart,
} from './render-rebuild';

const RENDER_ID = 'mgu-render';
const THIS_TOOL_ID = 'mgu-hmi-templates';

function main(): void {
  const [kind, id] = process.argv.slice(2);
  const apps = installedApps();

  if (kind === 'start') {
    printRenderState();
    checkLayoutsAfterStart();
  } else if (kind === 'app') {
    if (buildPagesIfAsked(apps)) {
      // the HMI reads its pages at its start (the helper's hook contract: tool-hooks.ts)
      console.log('restart');
    }
  } else if (kind === 'tool' && (id === RENDER_ID || id === THIS_TOOL_ID)) {
    buildPages(apps);
    checkLayoutsAfterInstall(id);
  }
}

try {
  main();
} catch (e) {
  console.log('failed: ' + describe(e));
  process.exitCode = 1;
}

/** The tool's button "Rebuild HMI templates" (tool.json actions): what the user is told is printed */
import { rebuildAsked } from './render-rebuild';
import { describe } from './system';

try {
  console.log(rebuildAsked());
} catch (e) {
  console.log('Not started: ' + describe(e));
}

/** Runs from the boot guard before the HMI starts: build the pages when the installed apps or the renderer changed. */
import { buildPagesIfAsked } from './pages';
import { describe, installedApps } from './system';

try {
  if (buildPagesIfAsked(installedApps())) {
    console.log('HMI pages built for the next HMI start');
  }
} catch (e) {
  console.log('HMI pages not built: ' + describe(e));
}

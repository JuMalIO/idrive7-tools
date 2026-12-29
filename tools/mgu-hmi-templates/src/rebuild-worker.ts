/**
 * The background build of the renderer's templates (render-rebuild.ts), started detached by the tool's scripts:
 *   node rebuild-worker.js <wait ms> <reason>
 * Its output goes to /var/opt/mgu-hmi-templates/rebuild.log.
 */
import { describe } from './system';
import { workerBuilds } from './render-rebuild';

const waitMs = parseInt(process.argv[2] ?? '0', 10) || 0;
const reason = process.argv[3] ?? 'asked';

try {
  workerBuilds(waitMs, reason);
} catch (e) {
  console.log('the build stopped: ' + describe(e));
}

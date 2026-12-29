/**
 * mgu-hmi-pictures: the HMI's own pictures for apps, by GID, read from the unit's files. An app can't read them
 * itself (the HMI's data, /mnt/dataro/dataro1, is 0770 sps_8000:mgu_dataro: EACCES); this runs as nobody with the
 * group mgu_dataro (its unit), so it can read them and nothing else of the unit's. No picture is shipped or kept: each
 * answer is read from the HMI's files of this unit (its car series, its firmware).
 *
 * Started by systemd at an app's first request (mgu-hmi-pictures.socket, /run/mgu-hmi-pictures/pictures.sock, group
 * tm_oap_app: apps only); ends when idle (../../../shared/src/one-request-server.ts). One request per connection, a line of JSON:
 *   {"gid": "GID_MYV_..." or 1342182475}                  the GID's pictures:
 *       {"pictures": [{"name": "...", "width": 1281, "height": 644}, ...]}\n          (picture 1 first)
 *   {"gid": ..., "picture": 2}                             one picture:
 *       {"name": "...", "width": 1281, "height": 644}\n, then width x height x 4 bytes: RGBA, straight alpha, rows
 *       top-down
 *   anything wrong:  {"error": "..."}\n
 * The client (oap-kit's hmi-pictures.ts) reads the answer to the connection's end.
 *
 *   node server.js                              under systemd (the socket as fd 3)
 *   node server.js --listen <socket> --data <HMI data folder>     on the PC, to try it (Hmi's bmw/hmi/data)
 */
import { GidPictures, HMI_DATA_DIR } from './gid-pictures';
import { answerLine, argument, log, runService } from './one-request-server';

const NAME = 'mgu-hmi-pictures';
/** a request is one short line */
const MAX_REQUEST_BYTES = 1024;

interface Request {
  gid: string | number;
  /** absent: the list */
  picture?: number;
}

function parseRequest(fields: Record<string, unknown>): Request {
  const gid = fields['gid'];
  const picture = fields['picture'];

  if (
    typeof gid !== 'string' &&
    (typeof gid !== 'number' || !Number.isInteger(gid))
  ) {
    throw new Error('"gid" is a GID name or number');
  }

  if (picture === undefined) {
    return { gid };
  }

  if (
    typeof picture !== 'number' ||
    !Number.isInteger(picture) ||
    picture < 1
  ) {
    throw new Error('"picture" is a number from 1');
  }

  return { gid, picture };
}

/** the answer to a request: a JSON line, with a picture's pixels after it */
function answer(
  pictures: GidPictures,
  fields: Record<string, unknown>
): Buffer[] {
  const request = parseRequest(fields);

  if (request.picture === undefined) {
    const list = pictures
      .list(request.gid)
      .map((p) => ({ name: p.name, width: p.width, height: p.height }));
    log(String(request.gid) + ': ' + String(list.length) + ' pictures');
    return [answerLine({ pictures: list })];
  }

  const { picture, rgba } = pictures.picture(request.gid, request.picture);
  log(
    String(request.gid) +
      ' picture ' +
      String(request.picture) +
      ': ' +
      picture.name
  );
  return [
    answerLine({
      name: picture.name,
      width: picture.width,
      height: picture.height,
    }),
    rgba,
  ];
}

runService(NAME, () => {
  const pictures = new GidPictures(argument('--data') ?? HMI_DATA_DIR);
  return {
    name: NAME,
    maxRequestBytes: MAX_REQUEST_BYTES,
    answer: (request) => answer(pictures, request),
  };
});

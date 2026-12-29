/**
 * A small service for apps on a socket of systemd's: started at an app's first request, one request per connection (a
 * line of JSON), the answer is a line of JSON with bytes after it if the service has any, then the connection ends.
 * Anything wrong is answered {"error": "..."}. The service ends IDLE_EXIT_MS after its last connection: what it read is
 * let go, systemd keeps the socket and starts it again at the next request.
 */
import * as net from 'net';

/** the listening socket systemd passes (sd_listen_fds: the first is fd 3) */
const SYSTEMD_FIRST_FD = 3;
/** with no request this long, the service ends */
const IDLE_EXIT_MS = 30 * 1000;
/** a request that doesn't come whole within this is dropped */
const REQUEST_TIMEOUT_MS = 5000;
/** after the answer is sent, a client that still keeps its side open is dropped after this */
const ANSWER_CLOSE_MS = 1000;

export interface OneRequestService {
  /** the tool's id, for the log */
  name: string;
  /** a request line longer than this is refused */
  maxRequestBytes: number;
  /** the parts of the answer to a request; throws when the request can't be answered */
  answer(request: Record<string, unknown>): Buffer[];
}

export function log(line: string): void {
  console.log(line);
}

/** a command line argument's value: --data <folder> */
export function argument(name: string): string | undefined {
  const at = process.argv.indexOf(name);

  if (at < 0) {
    return undefined;
  }

  const value = process.argv[at + 1];

  if (value === undefined || value.startsWith('--')) {
    throw new Error('a value follows ' + name);
  }

  return value;
}

export function answerLine(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value) + '\n');
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function parseRequest(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line);

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('the request is not an object');
  }

  return value as Record<string, unknown>;
}

function answerTo(service: OneRequestService, line: string): Buffer[] {
  try {
    return service.answer(parseRequest(line));
  } catch (e) {
    log('refused ' + JSON.stringify(line.slice(0, 200)) + ': ' + describe(e));
    return [answerLine({ error: describe(e) })];
  }
}

function tooLong(service: OneRequestService): Buffer[] {
  const error =
    'the request is longer than ' + String(service.maxRequestBytes) + ' bytes';
  return [answerLine({ error })];
}

function serve(service: OneRequestService, connection: net.Socket): void {
  const chunks: Buffer[] = [];
  let receivedBytes = 0;
  let answered = false;
  const deadline = setTimeout(() => connection.destroy(), REQUEST_TIMEOUT_MS);

  const finish = (parts: Buffer[]): void => {
    answered = true;
    clearTimeout(deadline);
    connection.end(Buffer.concat(parts));
    // a client that keeps its side open must not keep the idle service resident
    connection.setTimeout(ANSWER_CLOSE_MS, () => connection.destroy());
  };

  connection.on('close', () => {
    clearTimeout(deadline);
  });
  connection.on('error', () => connection.destroy());
  connection.on('data', (chunk: Buffer) => {
    if (answered) {
      return;
    }

    chunks.push(chunk);
    receivedBytes += chunk.length;

    const request = Buffer.concat(chunks, receivedBytes);
    const lineEnd = request.indexOf(0x0a);

    if (lineEnd < 0) {
      if (receivedBytes > service.maxRequestBytes) {
        finish(tooLong(service));
      }

      return;
    }

    if (lineEnd > service.maxRequestBytes) {
      finish(tooLong(service));
      return;
    }

    finish(answerTo(service, request.toString('utf8', 0, lineEnd)));
  });
}

/** serves on systemd's socket, or with --listen <socket> on that one (on the PC, to try it) */
function listen(service: OneRequestService): void {
  const listenPath = argument('--listen');
  let open = 0;
  let idleTimer: NodeJS.Timeout | null = null;

  const server = net.createServer((connection) => {
    open++;

    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }

    connection.on('close', () => {
      open--;
      waitIdle();
    });
    serve(service, connection);
  });

  server.on('error', (e) => {
    console.error(service.name + ': ' + describe(e));
    process.exit(1);
  });

  const waitIdle = (): void => {
    if (open > 0 || idleTimer) {
      return;
    }

    idleTimer = setTimeout(() => {
      log('idle: ending');
      server.close();
      process.exit(0);
    }, IDLE_EXIT_MS);
  };

  if (listenPath) {
    server.listen(listenPath);
  } else {
    if (
      process.env['LISTEN_FDS'] !== '1' ||
      process.env['LISTEN_PID'] !== String(process.pid)
    ) {
      throw new Error(
        'no socket from systemd (LISTEN_FDS/LISTEN_PID): run by ' +
          service.name +
          '.socket, or with --listen'
      );
    }

    server.listen({ fd: SYSTEMD_FIRST_FD });
  }

  log(
    service.name + ': serving ' + (listenPath ?? 'the socket systemd passed')
  );
  waitIdle();
}

/** the whole program: makes the service and serves until it is idle; ends with an error when it can't */
export function runService(name: string, make: () => OneRequestService): void {
  try {
    listen(make());
  } catch (e) {
    console.error(name + ': ' + describe(e));
    process.exit(1);
  }
}

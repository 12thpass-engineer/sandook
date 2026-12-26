// The photo side of Sandook: Immich's server, which only answers on this PC, and the bridge that keeps it in step with
// Nextcloud. Nobody signs in to Immich themselves. Its accounts are hidden and made by the bridge.
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Bridge } from '../bridge/bridge.mjs';
import { toForwardSlashes } from './php.mjs';

const ADMIN = { name: 'Sandook', email: 'bridge@people.example.com' };
const LONGEST_START_MS = 30 * 60_000; // a new version can take a while to update a large library
const LONGEST_BRIDGE_STOP_MS = 15_000;

export class Photos {
  #app;
  #modules;
  #bridge;
  #start;

  constructor({ app }) {
    this.#app = app;
  }

  /** The program and settings to start Immich's server with. */
  getProgram({ port, database, queue, secrets, folders, policyFile, env }) {
    const bundled = ['vips/bin', 'ffmpeg', 'postgres/bin', 'valkey'].map((folder) => path.join(this.#app, folder));
    return {
      file: path.join(this.#app, 'node', 'node.exe'),
      args: ['--import', pathToFileURL(path.join(this.#app, 'runtime', 'paths.mjs')).href, path.join(this.#app, 'server', 'dist', 'main.js')],
      options: {
        cwd: path.join(this.#app, 'server'),
        env: {
          ...process.env,
          PATH: [...bundled, process.env.PATH].join(path.delimiter),
          TEMP: folders.temporary,
          TMP: folders.temporary,
          NODE_ENV: 'production',
          NO_COLOR: 'true',
          IMMICH_HOST: '127.0.0.1',
          IMMICH_PORT: String(port),
          IMMICH_BUILD_DATA: toForwardSlashes(path.join(this.#app, 'build')),
          IMMICH_MEDIA_LOCATION: toForwardSlashes(folders.photos),
          IMMICH_HOST_POLICY_FILE: toForwardSlashes(policyFile),
          DB_HOSTNAME: database.host,
          DB_PORT: String(database.port),
          DB_USERNAME: database.user,
          DB_PASSWORD: database.password,
          DB_DATABASE_NAME: database.database,
          DB_VECTOR_EXTENSION: 'pgvector',
          REDIS_HOSTNAME: '127.0.0.1',
          REDIS_PORT: String(queue.port),
          REDIS_PASSWORD: secrets.queuePassword,
          // Sandook saves both databases itself.
          IMMICH_CONFIG_BACKUP_DATABASE_ENABLED: 'false',
          IMMICH_CONFIG_MACHINE_LEARNING_ENABLED: 'false',
          ...env,
        },
      },
    };
  }

  async waitForServer({ port, server, signal, log }) {
    const deadline = Date.now() + LONGEST_START_MS;
    while (Date.now() < deadline && server.child.exitCode === null) {
      signal.throwIfAborted();
      const reply = await fetch(`http://127.0.0.1:${port}/api/server/ping`, { signal: AbortSignal.timeout(30_000) }).then(
        (response) => response.text(),
        () => '',
      );
      if (reply.includes('pong')) {
        return;
      }
      await sleep(300);
    }
    throw new Error(`The photo part of Sandook did not start. The reason is in ${log}`);
  }

  async #createAdmin(url, password) {
    const ask = async (route, options) => {
      const response = await fetch(`${url}/api${route}`, options);
      if (!response.ok) {
        throw new Error(`The photo part of Sandook answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
      }
      return response.json();
    };
    const { isInitialized } = await ask('/server/config');
    if (!isInitialized) {
      await ask('/auth/admin-sign-up', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ADMIN, password }) });
    }
  }

  /** The database and queue software of Immich, which the bridge uses as well. */
  async #loadModules() {
    const { resolve } = createRequire(path.join(this.#app, 'server', 'package.json'));
    const load = async (name) => {
      const loaded = await import(pathToFileURL(resolve(name)).href);
      return { ...loaded.default, ...loaded };
    };
    return { pg: await load('pg'), bullmq: await load('bullmq') };
  }

  /** Joins the two once both of them answer. */
  async connect({ port, bridgePort, bridgeSecret, nextcloud, database, queue, secrets, dataFolder }) {
    const url = `http://127.0.0.1:${port}`;
    await this.#createAdmin(url, secrets.photosPassword);
    this.#modules ??= await this.#loadModules();
    this.connection = {
      nextcloud: { database: nextcloud, dataFolder: toForwardSlashes(dataFolder) },
      immich: {
        url,
        admin: { email: ADMIN.email, password: secrets.photosPassword },
        database,
        queue: { host: '127.0.0.1', port: queue.port, password: secrets.queuePassword },
      },
    };
    this.#start = { port: bridgePort, secret: bridgeSecret };
    await this.startBridge();
  }

  async startBridge() {
    const bridge = new Bridge({ modules: this.#modules, ...this.connection, secret: this.#start.secret, log: (text) => console.error(text) });
    this.#bridge = bridge;
    await bridge.start(this.#start.port);
  }

  /** Lets Immich go through the photos that were there before faces and word search were turned on. */
  async recogniseOlder() {
    for (const queue of ['smartSearch', 'faceDetection']) {
      const response = await fetch(`http://127.0.0.1:${this.#start.port}/admin`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.#start.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'start', queue, isForced: false }),
      });
      if (!response.ok) {
        throw new Error(`Older photos were not added to ${queue}: ${response.status}`);
      }
    }
  }

  /** The bridge goes on where it was the next time, so a slow answer must not hold up closing the app. */
  async stopBridge() {
    const bridge = this.#bridge;
    this.#bridge = undefined;
    if (bridge) {
      await Promise.race([bridge.stop().catch((error) => console.error(`bridge: ${error.message}`)), sleep(LONGEST_BRIDGE_STOP_MS, undefined, { ref: false })]);
    }
  }
}

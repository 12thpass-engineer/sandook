// Starts the database, the cache, the job queue, Immich, PHP and the web server, and stops them in the opposite order.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, createWriteStream, existsSync, openSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Photos } from './photos.mjs';
import { Php, formatConfig, formatIni, getIni, toForwardSlashes, writeWhole } from './php.mjs';
import { RESERVED_BYTES } from './settings.mjs';
import { Recognition } from './recognition.mjs';
import { formatWebServer } from './web.mjs';
import { startPhp } from './workers.mjs';

const execute = promisify(execFile);
const run = (file, args, options) => execute(file, args, { windowsHide: true, maxBuffer: 64 * 1024 ** 2, ...options });

const MAX_LOG_BYTES = 10 * 1024 ** 2;
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 10 * 60_000;
const KEPT_BACKUPS = 7;
const LONGEST_SAVE_MS = 30_000;
const DATABASE = 'nextcloud';
const PHOTO_DATABASE = 'immich';
/** What Windows, or a program on it, could start. Nextcloud refuses these names before anything is sent. */
const PROGRAMS =
  'application appref-ms bat chm cmd com cpl dll exe gadget hta htm html inf ins iso jar js jse lnk mjs msc msi msp mst pif ps1 ps1xml ps2 psc1 psm1 py pyw reg scf scr sct shb sys url vb vbe vbs vhd vhdx ws wsc wsf wsh xll'.split(' ');
const PREVIEWS = ['PNG', 'JPEG', 'GIF', 'BMP', 'XBitmap', 'WebP', 'HEIC', 'TIFF', 'SVG', 'MP3', 'TXT', 'MarkDown', 'OpenDocument', 'Krita', 'Movie'];

const listenOnce = (port, host) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, host, () => {
      const { port: taken } = server.address();
      server.close(() => resolve(taken));
    });
  });

// Windows gives out the ports from 49152 on by itself, to any program that connects to another. A port from there can be
// taken between choosing it and using it. Nobody gets the ones below without asking for them.
const FIRST_PORT = 21_000;
const PORTS = 18_000;
let nextPort = Math.floor(Math.random() * PORTS);

/** Never gives the same one twice in a row, so programs that start at the same time get different ones. */
export const findFreePort = async () => {
  for (let attempt = 0; attempt < 500; attempt++) {
    const port = FIRST_PORT + nextPort;
    nextPort = (nextPort + 1) % PORTS;
    const isFree = await listenOnce(port, '127.0.0.1').then(
      () => true,
      () => false,
    );
    if (isFree) {
      return port;
    }
  }
  throw new Error('No free network port was found on this PC. Restart it, then try again.');
};

export const isPortFree = (port) =>
  listenOnce(port).then(
    () => true,
    () => false,
  );

const whenExited = (child) => new Promise((resolve) => child.once('exit', resolve).once('error', resolve));

/** How Nextcloud names the storage of a folder in its database. */
export const getStorageId = (folder) => {
  const forward = toForwardSlashes(folder);
  const id = `local::${forward.endsWith('/') ? forward : `${forward}/`}`;
  return id.length > 64 ? createHash('md5').update(id).digest('hex') : id;
};

export class Services {
  state = { phase: 'stopped', detail: '' };
  #app;
  #folders;
  #onState;
  #databaseProcess;
  #database;
  #queue;
  #workers;
  #chatWorkers;
  #server;
  #jobs;
  #photoServer;
  #ports;
  #bridgeSecret;
  /** Programs that must keep running. */
  #watched = new Set();
  #secrets;
  #config;
  #turn = Promise.resolve();
  #starting;
  #crashes = [];
  #isWanted = false;
  /** Whether the storage limit has been reached. */
  isFull = false;

  constructor({ app, onState, onRecognition }) {
    this.#app = app;
    this.#onState = onState;
    this.php = new Php({ app, getFolders: () => this.#folders });
    this.photos = new Photos({ app });
    this.recognition = new Recognition({ app, onChange: onRecognition });
  }

  /** Everything Nextcloud keeps is under this folder, which is the one the user chose or the vault inside it. */
  use(content) {
    const system = path.join(content, 'system');
    this.#folders = {
      content,
      system,
      data: path.join(content, 'data'),
      photos: path.join(content, 'photos'),
      backups: path.join(content, 'backups'),
      config: path.join(system, 'config'),
      sessions: path.join(system, 'sessions'),
      database: path.join(system, 'database'),
      jobs: path.join(system, 'jobs'),
      logs: path.join(system, 'logs'),
      web: path.join(system, 'web'),
      https: path.join(system, 'https'),
      temporary: path.join(system, 'temporary'),
    };
  }

  get folders() {
    return this.#folders;
  }

  get isReady() {
    return this.state.phase === 'ready';
  }

  /** Says what happens before the first program starts. */
  announce(detail) {
    this.#setState('starting', detail);
  }

  waitForVault() {
    this.#setState('vaultLocked');
  }

  fail(reason) {
    this.#setState('failed', reason);
  }

  /** Every start and stop waits for the one before it. */
  #inTurn(action) {
    const result = this.#turn.then(action);
    this.#turn = result.catch(() => {});
    return result;
  }

  start(config) {
    this.#isWanted = true;
    return this.#launch(config);
  }

  #launch(config) {
    return this.#inTurn(async () => {
      if (this.isReady || this.state.phase === 'needsAccount' || !this.#isWanted) {
        return;
      }
      this.#config = config;
      await this.#attempt((signal) => this.#startAll(signal));
    });
  }

  async #attempt(action) {
    this.#starting = new AbortController();
    const { signal } = this.#starting;
    try {
      await action(signal);
    } catch (error) {
      await this.#stopAll();
      this.#setState(signal.aborted ? 'stopped' : 'failed', signal.aborted ? '' : error.message);
      if (!signal.aborted) {
        throw error;
      }
    }
  }

  stop() {
    this.#isWanted = false;
    this.#starting?.abort();
    return this.#inTurn(async () => {
      if (this.state.phase === 'stopped') {
        return;
      }
      this.#setState('stopping', 'Saving everything');
      await this.#stopAll();
      this.#setState('stopped');
    });
  }

  #setState(phase, detail = '') {
    this.state = { phase, detail };
    this.#onState(this.state);
  }

  async #startAll(signal) {
    const { port, secrets, plan, installedVersion, release, dataFolder } = this.#config;
    this.#secrets = secrets;
    if (!(await isPortFree(port))) {
      throw new Error(`Another program is using port ${port}. Close it, or restart this PC, then try again.`);
    }
    await rm(this.#folders.temporary, { recursive: true, force: true });
    for (const name of ['data', 'photos', 'jobs', 'backups', 'config', 'sessions', 'logs', 'web', 'temporary']) {
      await mkdir(this.#folders[name], { recursive: true });
    }

    // An older version gave the log another name.
    for (const ending of ['log', 'log.1']) {
      await rename(path.join(this.#folders.logs, `nextcloud.${ending}`), path.join(this.#folders.logs, `site.${ending}`)).catch(() => {});
    }

    if (!existsSync(this.#folders.database)) {
      this.#setState('starting', 'Creating the database');
      await this.#createDatabase(secrets.databasePassword);
    }
    signal.throwIfAborted();

    this.#setState('starting', 'Starting the database');
    await this.#startDatabase(plan.database);
    signal.throwIfAborted();

    this.#setState('starting', 'Starting the cache');
    this.#ports = { photos: await findFreePort(), bridge: await findFreePort(), recognition: await findFreePort() };
    this.#bridgeSecret = randomBytes(24).toString('hex');
    this.#queue = await this.#startQueue(signal, {
      name: 'cache',
      folder: this.#folders.temporary,
      settings: ['appendonly no', 'save ""', `maxmemory ${plan.queueMb}mb`, 'maxmemory-policy volatile-lru'],
    });    await this.#writePhpSettings();
    signal.throwIfAborted();

    if (!installedVersion) {
      this.#setState('needsAccount');
      return;
    }
    if (dataFolder && toForwardSlashes(dataFolder) !== toForwardSlashes(this.#folders.data)) {
      await this.#moveStorage(dataFolder);
    }
    await this.#turnOffOtherApps();
    await this.#leaveMaintenance();
    if (installedVersion !== release) {
      this.#setState('starting', 'Saving a copy of the database before the update');
      await this.backUp();
      this.#setState('starting', 'Updating Sandook. This can take several minutes');
      await this.php.occ('upgrade');
      await this.php.occ('db:add-missing-indices');
    }
    signal.throwIfAborted();
    if (this.#config.isRepairWanted) {
      this.#config.isRepairWanted = false;
      await this.#repair();
    }
    signal.throwIfAborted();
    await this.#config.onInstalled({ dataFolder: this.#folders.data });
    // Before anyone can use the website, as Nextcloud remembers places while it runs.
    await this.#config.findMovedFolders().catch((error) => console.error(`Looking for moved folders: ${error.message}`));
    await this.#prepare();
    await this.#startWeb(signal);
  }

  /** Apps from an earlier version or from the app store are not part of this one, and could stop everything. */
  async #turnOffOtherApps() {
    await this.#psql(
      DATABASE,
      `UPDATE oc_appconfig SET configvalue = 'no'
        WHERE configkey = 'enabled' AND configvalue <> 'no' AND appid NOT IN (SELECT json_array_elements_text(:'apps'::json))`,
      { apps: JSON.stringify(this.#config.apps) },
    );
  }

  /** Whether Nextcloud shows its maintenance page to everyone, for example because an update was interrupted. */
  async isInMaintenance() {
    const text = await readFile(path.join(this.#folders.config, 'config.php'), 'utf8').catch(() => '');
    return /'maintenance'\s*=>\s*true/.test(text);
  }

  async #leaveMaintenance() {
    if (!(await this.isInMaintenance())) {
      return;
    }
    this.#setState('starting', 'Finishing an interrupted change');
    await this.endMaintenance(); // first, as nothing can be finished while it is on
    await this.php.occ('upgrade').catch((error) => console.error(`Finishing an interrupted change: ${error.message}`));
    if (await this.isInMaintenance()) {
      await this.endMaintenance();
    }
  }

  async endMaintenance() {
    await this.php.occ('maintenance:mode', '--off').catch(async (error) => {
      console.error(`Leaving maintenance mode: ${error.message}`);
      const file = path.join(this.#folders.config, 'config.php');
      await writeWhole(file, (await readFile(file, 'utf8')).replace(/('maintenance'\s*=>\s*)true/, '$1false'));
    });
  }

  /** Nothing in here removes files or accounts. */
  async #repair() {
    this.#setState('starting', 'Saving a copy of the database before the repair');
    await this.backUp();
    this.#setState('starting', 'Repairing Sandook. This can take several minutes');
    const problems = [];
    for (const args of [['maintenance:repair'], ['db:add-missing-columns'], ['db:add-missing-indices'], ['db:add-missing-primary-keys'], ['files:cleanup']]) {
      await this.php.occ(...args).catch((error) => problems.push(`${args[0]}: ${error.message}`));
    }
    if (problems.length > 0) {
      console.error(`Repair: ${problems.join('\n')}`);
    }
  }

  async #prepare() {
    if (!this.#config.isPrepared) {
      this.#setState('starting', 'Adding apps');
      await this.#config.prepare();
      this.#config.isPrepared = true;
    }
  }

  /** Nextcloud installs itself together with its first admin account. */
  install({ name, password, email, onAccount }) {
    return this.#inTurn(async () => {
      if (this.state.phase !== 'needsAccount') {
        throw new Error('Sandook is not waiting for an account.');
      }
      this.#setState('starting', 'Installing Sandook. This can take a few minutes');
      try {
        await writeFile(path.join(this.#folders.config, 'CAN_INSTALL'), '');
        await this.php.occ(
          ...['maintenance:install', '--database', 'pgsql', '--database-host', `127.0.0.1:${this.#database.port}`, '--database-name', DATABASE],
          ...['--database-user', DATABASE, '--database-pass', this.#secrets.nextcloudPassword, '--data-dir', toForwardSlashes(this.#folders.data)],
          ...['--admin-user', name, '--admin-pass', password, ...(email ? ['--admin-email', email] : [])],
        );
      } catch (error) {
        // Such as a password that Nextcloud finds too simple. The next try starts with an empty database.
        await this.#resetInstallation();
        this.#setState('needsAccount');
        throw error;
      }
      // Kept at once, so whatever goes wrong after this, the next start goes on from here.
      Object.assign(this.#config, { installedVersion: this.#config.release, dataFolder: this.#folders.data });
      await this.#config.onInstalled({ dataFolder: this.#folders.data });
      await onAccount();
      await this.#attempt(async (signal) => {
        await this.#prepare();
        await this.#startWeb(signal);
      });
    });
  }

  async #resetInstallation() {
    await rm(path.join(this.#folders.config, 'config.php'), { force: true });
    await rm(this.#folders.data, { recursive: true, force: true });
    await mkdir(this.#folders.data, { recursive: true });
    await this.#psql('postgres', `DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
    await this.#psql('postgres', `CREATE DATABASE ${DATABASE} OWNER ${DATABASE}`);
  }

  async #startWeb(signal) {
    const { port, version } = this.#config;
    this.#setState('starting', 'Starting Sandook');
    const https = await this.#config.getHttps();
    if (https && !(await isPortFree(https.port))) {
      throw new Error(`Another program is using port ${https.port}, which the secure connection needs. Close it, or restart this PC, then try again.`);
    }
    const { plan, secrets, policyFile, photoEnv } = this.#config;
    // Work that waits here is still there after a restart.
    this.#jobs = await this.#startQueue(signal, { name: 'jobs', folder: this.#folders.jobs, settings: ['appendonly yes', 'maxmemory-policy noeviction'] });
    const database = { host: '127.0.0.1', port: this.#database.port, user: 'postgres', password: secrets.databasePassword, database: PHOTO_DATABASE };
    const { file, args, options } = this.photos.getProgram({
      port: this.#ports.photos,
      database,
      queue: this.#jobs,
      secrets,
      folders: this.#folders,
      policyFile,
      env: { ...plan.photos, ...photoEnv, ...(this.#config.isRecognitionOn && this.recognition.getEnv(this.#ports.recognition)) },
    });
    const recognition = this.#config.isRecognitionOn
      ? this.recognition.start({
          port: this.#ports.recognition,
          threads: plan.recognitionThreads,
          launch: (program, values) => this.#spawnLogged('recognition', program, values, { cwd: this.#folders.temporary, keepsInput: true }),
        })
      : undefined;
    recognition?.catch((error) => console.error(error));
    this.#photoServer = await this.#spawnLogged('photos', file, args, options);
    // One after the other, see workers.mjs.
    this.#workers = await this.#startWorkers('workers', plan.workers, signal);
    this.#chatWorkers = await this.#startWorkers('chat', plan.chatWorkers, signal);
    this.#server = await this.#startServer(https);
    await Promise.all([
      this.#waitForServer(port, version, signal),
      this.photos.waitForServer({ port: this.#ports.photos, server: this.#photoServer, signal, log: path.join(this.#folders.logs, 'photos.log') }),
    ]);
    await recognition?.catch(() => {});
    signal.throwIfAborted();
    this.#setState('starting', 'Joining files and photos');
    await this.photos.connect({
      port: this.#ports.photos,
      bridgePort: this.#ports.bridge,
      bridgeSecret: this.#bridgeSecret,
      nextcloud: { ...database, user: DATABASE, password: secrets.nextcloudPassword, database: DATABASE },
      database,
      queue: this.#jobs,
      secrets,
      dataFolder: this.#folders.data,
    });
    for (const program of [this.#server, this.#workers, this.#chatWorkers, this.#photoServer, this.#queue, this.#jobs]) {
      this.#watchForCrash(program);
    }
    this.#setState('ready');
  }

  async #endTree(program) {
    if (program && program.child.exitCode === null) {
      // Windows has no gentle way to end a program without a window. What Nextcloud has confirmed is already saved.
      await run('taskkill', ['/PID', String(program.child.pid), '/T', '/F']).catch(() => {});
      await program.exited;
    }
  }

  async #stopAll() {
    this.#watched.clear();
    const [server, workers, chatWorkers, photoServer, queue, jobs] = [this.#server, this.#workers, this.#chatWorkers, this.#photoServer, this.#queue, this.#jobs];
    this.#server = undefined;
    this.#workers = undefined;
    this.#chatWorkers = undefined;
    this.#photoServer = undefined;
    this.#queue = undefined;
    this.#jobs = undefined;
    await this.#endTree(server);
    await this.php.stop();
    await Promise.all([this.photos.stopBridge(), this.recognition.stop()]);
    // Unfinished work of these stays in the job queue for the next start.
    await Promise.all([this.#endTree(workers), this.#endTree(chatWorkers), this.#endTree(photoServer)]);
    if (jobs && jobs.child.exitCode === null) {
      // On a very busy PC a message can get lost, so it is asked again. If its folder is gone, for example because the
      // vault closed, it can't save anything and would only refuse.
      const deadline = Date.now() + LONGEST_SAVE_MS;
      while (existsSync(this.#folders.jobs) && jobs.child.exitCode === null && Date.now() < deadline) {
        void this.#askQueue(jobs.port, 'SHUTDOWN SAVE');
        await Promise.race([jobs.exited, sleep(5000, undefined, { ref: false })]);
      }
      jobs.child.kill();
    }
    await this.#endTree(queue); // it only holds copies of what is in the database

    this.#database = undefined;
    if (existsSync(this.#folders.database)) {
      await this.#stopDatabase();
    } else if (this.#databaseProcess) {
      // Its folder is gone, for example because the vault closed. It repairs itself at the next start.
      await run('taskkill', ['/PID', String(this.#databaseProcess), '/T', '/F']).catch(() => {});
    }
    this.#databaseProcess = undefined;
  }

  #watchForCrash(program) {
    this.#watched.add(program);
    void program.exited.then(async () => {
      if (!this.#watched.has(program) || !this.isReady) {
        return;
      }
      console.error(`Sandook's program "${program.name}" ended by itself with ${program.child.exitCode ?? program.child.signalCode}. Starting everything again.`);
      const now = Date.now();
      this.#crashes = [...this.#crashes.filter((at) => now - at < RESTART_WINDOW_MS), now];
      this.#setState('starting', 'Sandook stopped unexpectedly. Starting it again');
      await this.#inTurn(() => this.#stopAll());
      if (this.#crashes.length > MAX_RESTARTS) {
        this.#setState('failed', `Sandook keeps stopping. The reason is in ${this.#folders.logs}`);
        return;
      }
      await this.#launch(this.#config).catch(() => {});
    });
  }

  async #openLog(name) {
    const file = path.join(this.#folders.logs, `${name}.log`);
    const { size } = await stat(file).catch(() => ({ size: 0 }));
    if (size > MAX_LOG_BYTES) {
      await rename(file, `${file}.old`);
    }
    const log = createWriteStream(file, { flags: 'a' });
    log.on('error', () => {}); // a log that can't be written must never be the reason Sandook stops
    return log;
  }

  async #spawnLogged(name, file, args, { input, keepsInput = false, ...options }) {
    const child = spawn(file, args, { windowsHide: true, ...options });
    const exited = whenExited(child);
    child.stdin.on('error', () => {});
    if (!keepsInput) {
      child.stdin.end(input);
    }
    const log = await this.#openLog(name);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    void exited.then(() => log.write(`${new Date().toISOString()} ended with ${child.exitCode ?? child.signalCode}\n`));
    return { name, child, exited };
  }

  // database

  #postgres(name) {
    return path.join(this.#app, 'postgres', 'bin', `${name}.exe`);
  }

  async #createDatabase(password) {
    const unfinished = `${this.#folders.database}.new`;
    const passwordFile = path.join(this.#folders.system, 'password.tmp');
    await rm(unfinished, { recursive: true, force: true });
    await writeFile(passwordFile, password);
    try {
      await run(this.#postgres('initdb'), [
        ...['--pgdata', unfinished, '--username', 'postgres', '--pwfile', passwordFile, '--auth', 'scram-sha-256'],
        ...['--encoding', 'UTF8', '--locale-provider', 'builtin', '--builtin-locale', 'C.UTF-8', '--locale', 'C'],
        '--data-checksums',
      ]);
    } finally {
      await rm(passwordFile, { force: true });
    }
    await rename(unfinished, this.#folders.database);
  }

  async #stopDatabase() {
    const control = (...args) => run(this.#postgres('pg_ctl'), ['--pgdata', this.#folders.database, ...args]);
    const isRunning = await control('status').then(
      () => true,
      () => false,
    );
    if (isRunning) {
      await control('--mode', 'fast', '--wait', '--timeout', '120', 'stop');
    }
  }

  async #startDatabase(settings) {
    await this.#stopDatabase(); // left behind if this PC lost power or the app was forced to close
    const port = await findFreePort();
    const all = { listen_addresses: '127.0.0.1', max_wal_size: '2GB', wal_compression: 'on', ...settings };
    const options = [`-p ${port}`, ...Object.entries(all).map(([key, value]) => `-c ${key}=${value}`)].join(' ');
    const log = path.join(this.#folders.logs, 'database.log');
    const args = ['--pgdata', this.#folders.database, '--log', log, '--options', options, '--wait', '--timeout', '300', 'start'];
    // The database keeps the handles it is given, so waiting for them to close would never end.
    const messages = openSync(path.join(this.#folders.logs, 'database-start.log'), 'w');
    const starter = spawn(this.#postgres('pg_ctl'), args, { stdio: ['ignore', messages, messages], windowsHide: true });
    const code = await whenExited(starter);
    closeSync(messages);
    if (code !== 0) {
      throw new Error(`The database did not start. The reason is in ${log}`);
    }
    const [processId] = (await readFile(path.join(this.#folders.database, 'postmaster.pid'), 'utf8')).split('\n');
    this.#databaseProcess = Number(processId);
    this.#database = { port };

    if ((await this.#psql('postgres', `SELECT 1 FROM pg_roles WHERE rolname = '${DATABASE}'`)) !== '1') {
      // The password only has the digits and letters it was made of.
      await this.#psql('postgres', `CREATE ROLE ${DATABASE} LOGIN PASSWORD '${this.#secrets.nextcloudPassword}'`);
    }
    if ((await this.#psql('postgres', `SELECT 1 FROM pg_database WHERE datname = '${DATABASE}'`)) !== '1') {
      await this.#psql('postgres', `CREATE DATABASE ${DATABASE} OWNER ${DATABASE}`);
    }
    if ((await this.#psql('postgres', `SELECT 1 FROM pg_database WHERE datname = '${PHOTO_DATABASE}'`)) !== '1') {
      await this.#psql('postgres', `CREATE DATABASE ${PHOTO_DATABASE}`);
    }
  }

  #connection(database) {
    return {
      args: ['--host', '127.0.0.1', '--port', String(this.#database.port), '--username', 'postgres', '--dbname', database],
      env: { ...process.env, PGPASSWORD: this.#secrets.databasePassword, PGCLIENTENCODING: 'UTF8' },
    };
  }

  /** Runs SQL. Values are given apart from it and used as :'name', which quotes them. */
  async #psql(database, sql, values = {}) {
    if (!this.#database) {
      throw new Error('Sandook is not running. Start it and try again.');
    }
    const { args, env } = this.#connection(database);
    const variables = Object.entries(values).flatMap(([name, value]) => ['--set', `${name}=${value}`]);
    const asked = run(this.#postgres('psql'), [...args, '--no-psqlrc', '--tuples-only', '--no-align', '--quiet', '--set', 'ON_ERROR_STOP=1', ...variables, '--file', '-'], { env });
    asked.child.stdin.on('error', () => {});
    asked.child.stdin.end(sql);
    return (await asked).stdout.trim();
  }

  /** The rows of a question to Nextcloud's database. */
  async query(sql, values) {
    return JSON.parse(await this.#psql(DATABASE, `SELECT COALESCE(json_agg(answer), '[]') FROM (${sql}) AS answer`, values));
  }

  /** A connected folder is still the same one, at another place. */
  async moveFolder({ id, before, after }) {
    await this.#psql(
      DATABASE,
      `BEGIN;
      UPDATE oc_external_config SET value = :'folder' WHERE mount_id = :'id'::bigint AND key = 'datadir';
      UPDATE oc_storages SET id = :'after' WHERE id = :'before' AND NOT EXISTS (SELECT 1 FROM oc_storages WHERE id = :'after');
      COMMIT;`,
      { id, folder: toForwardSlashes(after), before: getStorageId(before), after: getStorageId(after) },
    );
  }

  /** Nextcloud knows its own storage by its full path, so a new drive letter would otherwise look like another storage. */
  async #moveStorage(before) {
    await this.#psql(
      DATABASE,
      `UPDATE oc_storages SET id = :'after' WHERE id = :'before' AND NOT EXISTS (SELECT 1 FROM oc_storages WHERE id = :'after')`,
      { before: getStorageId(before), after: getStorageId(this.#folders.data) },
    );
  }

  /** Saves a copy of both databases beside the files, and keeps the last seven. */
  async backUp() {
    const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    const files = [];
    for (const database of [DATABASE, PHOTO_DATABASE]) {
      const { args, env } = this.#connection(database);
      const name = database === DATABASE ? 'files' : 'photos';
      const file = path.join(this.#folders.backups, `${name}-${time}.dump`);
      await run(this.#postgres('pg_dump'), [...args, '--format', 'custom', '--file', `${file}.tmp`], { env });
      await rename(`${file}.tmp`, file);
      files.push(file);
      const all = (await readdir(this.#folders.backups)).filter((other) => other.startsWith(`${name}-`) && other.endsWith('.dump')).toSorted();
      for (const old of all.slice(0, -KEPT_BACKUPS)) {
        await rm(path.join(this.#folders.backups, old), { force: true });
      }
    }
    return files[0];
  }

  // cache and locks

  #askQueue(port, command, expected) {
    return new Promise((resolve) => {
      let reply = '';
      const socket = connect(port, '127.0.0.1', () => socket.write(`AUTH ${this.#secrets.queuePassword}\r\n${command}\r\n`));
      socket.setTimeout(30_000, () => socket.destroy());
      socket.on('data', (chunk) => {
        reply += chunk;
        if (expected && reply.includes(expected)) {
          socket.destroy();
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => resolve(reply));
    });
  }

  async #startQueue(signal, { name, folder, settings: special }) {
    const port = await findFreePort();
    const file = path.join(this.#app, 'valkey', 'valkey-server.exe');
    const settings = [
      ...[`port ${port}`, 'bind 127.0.0.1', `requirepass ${this.#secrets.queuePassword}`, 'maxclients 1000'],
      ...[...special, ''],
    ];
    const queue = await this.#spawnLogged(name, file, ['-'], { cwd: folder, input: settings.join('\n') });
    for (let attempt = 0; attempt < 240 && queue.child.exitCode === null; attempt++) {
      signal.throwIfAborted();
      if ((await this.#askQueue(port, 'PING', '+PONG')).includes('+PONG')) {
        return { port, ...queue };
      }
      await sleep(250);
    }
    queue.child.kill();
    throw new Error(`The ${name} did not start. The reason is in ${path.join(this.#folders.logs, `${name}.log`)}`);
  }

  // PHP and the web server

  async #writePhpSettings() {
    const { plan } = this.#config;
    await writeWhole(this.php.iniFile, formatIni(getIni({ app: this.#app, folders: this.#folders, workerMemoryMb: plan.workerMemoryMb })));
    await this.#writeConfig();
  }

  #getConfig() {
    const { port, hosts, hasRoomForPreviews, host, country } = this.#config;
    return {
      sandook_for_windows: host,
      trusted_domains: [...new Set(['localhost', '127.0.0.1', ...hosts])],
      'overwrite.cli.url': `http://localhost:${port}`,
      'htaccess.IgnoreFrontController': true,
      datadirectory: toForwardSlashes(this.#folders.data),
      dbtype: 'pgsql',
      dbhost: `127.0.0.1:${this.#database.port}`,
      dbname: DATABASE,
      dbuser: DATABASE,
      dbpassword: this.#secrets.nextcloudPassword,
      setup_create_db_user: false,
      // Without a folder for them, no app can be added or replaced, and the ones here are never updated on their own.
      appstoreenabled: false,
      apps_paths: [{ path: toForwardSlashes(path.join(this.#app, 'site', 'apps')), url: '/apps', writable: false }],
      sandook: { url: `http://127.0.0.1:${this.#ports.bridge}`, secret: this.#bridgeSecret },
      forbidden_filename_extensions: ['.filepart', '.part', ...PROGRAMS.map((ending) => `.${ending}`)],
      defaultapp: 'sandook,files',
      knowledgebaseenabled: false,
      // It would send an email, which a home server can't. The admin sets a new password on the Accounts page.
      lost_password_link: 'disabled',
      'memcache.local': '\\OC\\Memcache\\Redis',
      'memcache.distributed': '\\OC\\Memcache\\Redis',
      'memcache.locking': '\\OC\\Memcache\\Redis',
      redis: { host: '127.0.0.1', port: this.#queue.port, password: this.#secrets.queuePassword },
      tempdirectory: toForwardSlashes(this.#folders.temporary),
      logfile: toForwardSlashes(path.join(this.#folders.logs, 'site.log')),
      log_rotate_size: MAX_LOG_BYTES,
      // Windows decides who can open a folder in another way than Linux, so Nextcloud can't check it.
      check_data_directory_permissions: false,
      'localstorage.case_insensitive': true,
      'localstorage.min_free_space': RESERVED_BYTES,
      serverid: 1,
      ...(country && { default_phone_region: country }),
      skeletondirectory: '',
      // No advertising or links to other companies' apps on pages and in mails.
      'simpleSignUpLink.shown': false,
      customclient_desktop: '',
      customclient_android: '',
      customclient_fdroid: '',
      customclient_ios: '',
      customclient_ios_appid: '',
      templatedirectory: '',
      // This app brings new versions itself.
      'upgrade.disable-web': true,
      updatechecker: false,
      enable_previews: hasRoomForPreviews,
      enabledPreviewProviders: PREVIEWS.map((name) => `OC\\Preview\\${name}`),
      preview_ffmpeg_path: toForwardSlashes(path.join(this.#app, 'ffmpeg', 'ffmpeg')),
      preview_ffprobe_path: toForwardSlashes(path.join(this.#app, 'ffmpeg', 'ffprobe.exe')),
    };
  }

  async #writeConfig() {
    await writeWhole(path.join(this.#folders.config, 'windows.config.php'), formatConfig(this.#getConfig()));
  }

  /** Changes what depends on this PC while Nextcloud runs, such as its addresses on the network. */
  async updateConfig(changes) {
    if (this.#config && Object.entries(changes).some(([key, value]) => JSON.stringify(this.#config[key]) !== JSON.stringify(value))) {
      Object.assign(this.#config, changes);
      if (this.isReady) {
        await this.#writeConfig();
      }
    }
  }

  /** Open chats wait in workers of their own, so they never hold up the rest. */
  #startWorkers(name, count, signal) {
    return startPhp({
      signal,
      findPort: findFreePort,
      end: (program) => this.#endTree(program),
      launch: (port) =>
        this.#spawnLogged(name, path.join(this.#app, 'php', 'php-cgi.exe'), ['-b', `127.0.0.1:${port}`, '-c', this.php.iniFile], {
          cwd: path.join(this.#app, 'site'),
          env: { ...this.php.env, PHP_FCGI_CHILDREN: String(count), PHP_FCGI_MAX_REQUESTS: '1000' },
        }),
    });
  }

  async #startServer(https) {
    const file = path.join(this.#folders.web, 'Caddyfile');
    await writeWhole(
      file,
      formatWebServer({
        app: this.#app,
        port: this.#config.port,
        phpPort: this.#workers.port,
        chatPort: this.#chatWorkers.port,
        photoPort: this.#ports.photos,
        logFile: path.join(this.#folders.logs, 'web.log'),
        storageFolder: this.#folders.web,
        https,
      }),
    );
    return this.#spawnLogged('web-start', path.join(this.#app, 'caddy', 'caddy.exe'), ['run', '--config', file, '--adapter', 'caddyfile'], {
      cwd: this.#folders.web,
      env: { ...process.env, XDG_CONFIG_HOME: this.#folders.web, XDG_DATA_HOME: this.#folders.web },
    });
  }

  async #waitForServer(port, version, signal) {
    const deadline = Date.now() + 5 * 60_000;
    let last = '';
    while (Date.now() < deadline && this.#server.child.exitCode === null && this.#workers.child.exitCode === null) {
      signal.throwIfAborted();
      last = await fetch(`http://127.0.0.1:${port}/status.php`, { signal: AbortSignal.timeout(60_000) }).then(
        (response) => response.text(),
        () => '',
      );
      if (last.includes('"installed":true') && last.includes(`"versionstring":"${version}"`)) {
        return;
      }
      await sleep(300);
    }
    const ended = [this.#server, this.#workers].filter(({ child }) => child.exitCode !== null).map(({ name, child }) => `${name} ended with ${child.exitCode}`);
    console.error(`Sandook did not start. ${ended.join(', ') || `It answered: ${last.slice(0, 500)}`}`);
    throw new Error(`Sandook did not start. The reason is in ${this.#folders.logs}`);
  }
}

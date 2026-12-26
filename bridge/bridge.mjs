// Keeps Immich in step with Nextcloud. Nextcloud decides where files are and who may see them; Immich only shows
// their photos and videos.
//
// Nextcloud gives every file a number that stays the same when the file moves. The bridge remembers that number, so a
// photo keeps its albums, description and favourites in Immich wherever it goes. Nothing here changes a file.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';

const CHANNEL = 'sandook';
const BATCH = 2000;
const CHECK_EVERY_MS = 5000;
const FIRST_RETRY_MS = 3000;
const MOST_TRIES = 12;
const PREPARE_AGAIN_MS = 5000;
const READING_QUEUES = ['metadataExtraction', 'thumbnailGeneration', 'videoConversion', 'sidecar', 'library'];
const LONGEST_WAIT_MS = 6000;
const LONGEST_HOLD_MS = 20_000;
const PERMISSION_READ = 1;
const SHARE = { user: 0, group: 1, memberOfGroup: 2 };
const APPLIES_TO = { everyone: 1, group: 2, user: 3 };

/** The parts of Immich's background work and settings the admin can reach. */
const QUEUES = ['thumbnailGeneration', 'videoConversion', 'metadataExtraction', 'library', 'smartSearch', 'faceDetection', 'facialRecognition'];
const SETTINGS = ['ffmpeg', 'image', 'nightlyTasks', 'job'];

/** Bulk work the admin can let run by itself. New uploads never wait for it. */
const SCHEDULED = {
  'folders-check': { queue: 'library', isForced: false },
  'thumbnails-missing': { queue: 'thumbnailGeneration', isForced: false },
  'videos-missing': { queue: 'videoConversion', isForced: false },
  'details-missing': { queue: 'metadataExtraction', isForced: false },
  'thumbnails-all': { queue: 'thumbnailGeneration', isForced: true },
  'videos-all': { queue: 'videoConversion', isForced: true },
};
const FIRST_SCHEDULES = [['folders-check', 'daily', '03:00'], ['thumbnails-missing', 'daily', '03:15'], ['videos-missing', 'daily', '03:30'], ['details-missing', 'weekly-0', '03:45']];
const LOOK_AT_SCHEDULES_MS = 20_000;

/** The last moment before now when something should have run. `repeat` is off, daily, weekly-0 (Sunday) to weekly-6 or monthly. */
export const getLastDue = (repeat, at, now = new Date()) => {
  const [hours, minutes] = at.split(':').map(Number);
  for (let back = 0; back <= 31; back++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hours, minutes);
    const isRight = repeat === 'daily' || repeat === `weekly-${day.getDay()}` || (repeat === 'monthly' && day.getDate() === 1);
    if (isRight && day <= now) {
      return day;
    }
  }
  return undefined;
};

/** Marks the hidden albums that carry photos shared without their folder. */
export const SHARED_ALBUM = 'sandook:shared';

// The list of changes has no numbers of its own. Nextcloud asks the database for the last number it gave out right after
// adding a file, and a number given out by a trigger in between would be taken for that of the file.
const TABLES = `
  CREATE TABLE IF NOT EXISTS sandook_changes (fileid bigint NOT NULL);
  CREATE TABLE IF NOT EXISTS sandook_files (
    fileid bigint PRIMARY KEY,
    path text,
    is_shown boolean NOT NULL DEFAULT false,
    modified bigint NOT NULL DEFAULT 0,
    asset_id uuid,
    is_settled boolean NOT NULL DEFAULT false,
    tries integer NOT NULL DEFAULT 0,
    next_try timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS sandook_files_open ON sandook_files (next_try) WHERE NOT is_settled;
  CREATE TABLE IF NOT EXISTS sandook_people (uid text PRIMARY KEY, immich_id uuid NOT NULL, password text NOT NULL);
  ALTER TABLE sandook_people ADD COLUMN IF NOT EXISTS name text;
  CREATE TABLE IF NOT EXISTS sandook_libraries (storage bigint PRIMARY KEY, library_id uuid NOT NULL, root text NOT NULL, inside text NOT NULL, uid text);
  CREATE TABLE IF NOT EXISTS sandook_choices (fileid bigint, uid text, is_shown boolean NOT NULL, PRIMARY KEY (fileid, uid));
  CREATE TABLE IF NOT EXISTS sandook_schedules (id text PRIMARY KEY, repeat text NOT NULL, at text NOT NULL, since timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS sandook_albums (owner_id uuid, user_id uuid, album_id uuid NOT NULL, PRIMARY KEY (owner_id, user_id));

  CREATE OR REPLACE FUNCTION sandook_file_changed() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    INSERT INTO sandook_changes (fileid) VALUES (CASE WHEN TG_OP = 'DELETE' THEN OLD.fileid ELSE NEW.fileid END);
    PERFORM pg_notify('${CHANNEL}', '');
    RETURN NULL;
  END $$;
  CREATE OR REPLACE FUNCTION sandook_wake() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    PERFORM pg_notify('${CHANNEL}', '');
    RETURN NULL;
  END $$;

  CREATE OR REPLACE TRIGGER sandook_added AFTER INSERT OR DELETE ON oc_filecache FOR EACH ROW EXECUTE FUNCTION sandook_file_changed();
  CREATE OR REPLACE TRIGGER sandook_moved AFTER UPDATE ON oc_filecache FOR EACH ROW
    WHEN ((OLD.path, OLD.storage, OLD.mtime, OLD.mimetype) IS DISTINCT FROM (NEW.path, NEW.storage, NEW.mtime, NEW.mimetype))
    EXECUTE FUNCTION sandook_file_changed();
  CREATE OR REPLACE TRIGGER sandook_enabled AFTER INSERT OR UPDATE ON oc_preferences FOR EACH ROW
    WHEN (NEW.appid = 'core' AND NEW.configkey = 'enabled') EXECUTE FUNCTION sandook_wake();
${['oc_share', 'oc_users', 'oc_group_user', 'oc_external_applicable', 'oc_external_mounts']
  .map((table) => `  CREATE OR REPLACE TRIGGER sandook_changed AFTER INSERT OR UPDATE OR DELETE ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION sandook_wake();`)
  .join('\n')}`;

const IMMICH_TRIGGERS = `
  CREATE OR REPLACE FUNCTION sandook_wake() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    PERFORM pg_notify('${CHANNEL}', '');
    RETURN NULL;
  END $$;
  CREATE OR REPLACE TRIGGER sandook_added AFTER INSERT ON asset FOR EACH STATEMENT EXECUTE FUNCTION sandook_wake();
  CREATE OR REPLACE TRIGGER sandook_added AFTER INSERT ON folder FOR EACH STATEMENT EXECUTE FUNCTION sandook_wake();`;

const getChecksum = (path) => createHash('sha1').update(`path:${path}`).digest();
const withoutEndSlash = (value) => value.replace(/\/+$/, '');
const joinPath = (folder, name) => (name ? `${folder}/${name}` : folder);
/** Immich writes a whole drive with a slash behind it, and every other folder without one. */
const toFolderPath = (folder) => (folder.endsWith(':') ? `${folder}/` : folder);

/** The folder Immich may look through. Anything but a real folder of this PC is refused, as Immich would read all of it. */
export const getImportPath = (folder) => {
  const isOnDrive = /^[a-z]:(?:\/[^/]+)*$/i.test(folder);
  const isOnNetwork = /^\/\/[^/]+(?:\/[^/]+)+$/.test(folder);
  const isWindowsDrive = folder.toLowerCase() === (process.env.SystemDrive ?? 'C:').toLowerCase();
  if ((!isOnDrive && !isOnNetwork) || isWindowsDrive || folder.split('/').some((name) => name === '.' || name === '..')) {
    throw new Error(`Immich may not look through "${folder}".`);
  }
  return folder.endsWith(':') ? `${folder}/` : folder;
};

/** How Nextcloud names the storage of a connected folder. */
const getStorageId = (folder) => {
  const id = `local::${withoutEndSlash(folder)}/`;
  return id.length > 64 ? createHash('md5').update(id).digest('hex') : id;
};

export class Bridge {
  #modules;
  #nextcloud;
  #immich;
  #dataFolder;
  #url;
  #admin;
  #token;
  #queueAddress;
  #queue;
  #background;
  #sidecars;
  #listeners = [];
  #server;
  #secret;
  #timer;
  #isStopped = false;
  #holds = 0;
  #held = new Set();
  #holdTimer;
  #scheduleTimer;
  #running;
  #isWanted = false;
  #log;

  /** `modules` are pg and bullmq, which come with Immich. */
  constructor({ modules, nextcloud, immich, secret, log = console.error }) {
    this.#modules = modules;
    this.#nextcloud = new modules.pg.Pool({ ...nextcloud.database, max: 4 });
    this.#immich = new modules.pg.Pool({ ...immich.database, max: 4 });
    this.#dataFolder = withoutEndSlash(nextcloud.dataFolder);
    this.#url = immich.url;
    this.#admin = immich.admin;
    this.#queueAddress = immich.queue;
    this.#secret = secret;
    this.#log = log;
    for (const pool of [this.#nextcloud, this.#immich]) {
      pool.on('error', (error) => this.#log(`bridge: ${error.message}`));
    }
  }

  async start(port) {
    await this.#nextcloud.query(TABLES);
    await this.#immich.query(IMMICH_TRIGGERS);
    const options = { connection: this.#queueAddress, prefix: 'immich_bull', defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true } };
    this.#queue = new this.#modules.bullmq.Queue('library', options);
    this.#background = new this.#modules.bullmq.Queue('backgroundTask', options);
    this.#sidecars = new this.#modules.bullmq.Queue('sidecar', options);
    for (const pool of [this.#nextcloud, this.#immich]) {
      const listener = await pool.connect();
      listener.on('notification', () => this.wake());
      await listener.query(`LISTEN ${CHANNEL}`);
      this.#listeners.push(listener);
    }
    await this.#listen(port);
    this.#timer = setInterval(() => this.wake(), CHECK_EVERY_MS);
    const { rows } = await this.#nextcloud.query('SELECT 1 FROM sandook_schedules LIMIT 1');
    for (const schedule of rows.length === 0 ? FIRST_SCHEDULES : []) {
      await this.#nextcloud.query('INSERT INTO sandook_schedules (id, repeat, at) VALUES ($1, $2, $3)', schedule);
    }
    this.#scheduleTimer = setInterval(() => void this.#runSchedules().catch((error) => this.#log(`bridge: ${error.message}`)), LOOK_AT_SCHEDULES_MS);    this.wake();
  }

  async stop() {
    this.#isStopped = true;
    clearInterval(this.#timer);
    clearInterval(this.#scheduleTimer);
    this.#holds = 0;
    await this.#release().catch(() => {}); // never leaves Immich waiting
    await this.#running;
    this.#server?.closeAllConnections();
    await new Promise((resolve) => (this.#server ? this.#server.close(resolve) : resolve()));
    for (const listener of this.#listeners) {
      listener.release(true);
    }
    await Promise.all([this.#queue?.close(), this.#background?.close(), this.#sidecars?.close()]);
    await Promise.all([this.#nextcloud.end(), this.#immich.end()]);
  }

  /** Brings everything up to date. Changes that arrive meanwhile are handled right after. */
  wake() {
    this.#isWanted = true;
    this.#running ??= this.#run().finally(() => {
      this.#running = undefined;
    });
  }

  async #run() {
    while (this.#isWanted && !this.#isStopped) {
      this.#isWanted = false;
      try {
        await this.#syncPeople();
        await this.#syncLibraries();
        while (await this.#readChanges());
        await this.#settle();
        await this.#syncShares();
      } catch (error) {
        this.#log(`bridge: ${error.stack}`);
      }
    }
  }

  // Immich

  async #call(method, route, body, token) {
    const response = await fetch(`${this.#url}/api${route}`, {
      method,
      headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw Object.assign(new Error(`${method} ${route}: ${response.status} ${text.slice(0, 300)}`), { status: response.status });
    }
    return text ? JSON.parse(text) : undefined;
  }

  async #callAsAdmin(method, route, body) {
    for (let attempt = 0; ; attempt++) {
      this.#token ??= (await this.#call('POST', '/auth/login', this.#admin)).accessToken;
      try {
        return await this.#call(method, route, body, this.#token);
      } catch (error) {
        if (error.status !== 401 || attempt > 0) {
          throw error;
        }
        this.#token = undefined;
      }
    }
  }

  // people

  /** Everyone with a Nextcloud account gets a hidden Immich account, with a password nobody sees. */
  async #syncPeople() {
    const { rows: missing } = await this.#nextcloud.query(
      'SELECT uid, displayname FROM oc_users WHERE NOT EXISTS (SELECT 1 FROM sandook_people AS people WHERE people.uid = oc_users.uid)',
    );
    for (const { uid, displayname } of missing) {
      const password = randomBytes(24).toString('hex');
      const email = `${createHash('sha256').update(uid).digest('hex').slice(0, 32)}@people.example.com`;
      const { id } = await this.#callAsAdmin('POST', '/admin/users', { email, name: displayname || uid, password, shouldChangePassword: false });
      await this.#nextcloud.query('INSERT INTO sandook_people VALUES ($1, $2, $3, $4)', [uid, id, password, displayname || uid]);
    }
    // Nextcloud adds the name a moment after the account, and people can change it.
    const { rows: renamed } = await this.#nextcloud.query(`
      SELECT people.uid, people.immich_id AS id, COALESCE(NULLIF(oc_users.displayname, ''), people.uid) AS name
      FROM sandook_people AS people INNER JOIN oc_users ON oc_users.uid = people.uid
      WHERE people.name IS DISTINCT FROM COALESCE(NULLIF(oc_users.displayname, ''), people.uid)`);
    for (const { uid, id, name } of renamed) {
      await this.#callAsAdmin('PUT', `/admin/users/${id}`, { name });
      await this.#nextcloud.query('UPDATE sandook_people SET name = $2 WHERE uid = $1', [uid, name]);
    }
    const blocked = await this.#getBlockedPeople();
    if (blocked.length > 0) {
      await this.#immich.query('DELETE FROM session WHERE "userId" = ANY($1::uuid[])', [blocked]);
    }
  }

  /** People whose account was turned off or removed. */
  async #getBlockedPeople() {
    const { rows } = await this.#nextcloud.query(`
      SELECT people.immich_id AS id FROM sandook_people AS people
      WHERE NOT EXISTS (SELECT 1 FROM oc_users WHERE oc_users.uid = people.uid)
        OR EXISTS (SELECT 1 FROM oc_preferences WHERE userid = people.uid AND appid = 'core' AND configkey = 'enabled' AND configvalue = 'false')`);
    return rows.map(({ id }) => id);
  }

  /** Someone who is signed in to Nextcloud gets the matching sign-in for Immich. */
  async #openSession(uid) {
    this.wake();
    await this.#running;
    const { rows } = await this.#nextcloud.query('SELECT immich_id AS id, password FROM sandook_people WHERE uid = $1', [uid]);
    if (rows.length === 0 || (await this.#getBlockedPeople()).includes(rows[0].id)) {
      return undefined;
    }
    const { rows: accounts } = await this.#immich.query('SELECT email FROM "user" WHERE id = $1', [rows[0].id]);
    const { accessToken } = await this.#call('POST', '/auth/login', { email: accounts[0].email, password: rows[0].password });
    return accessToken;
  }

  // libraries: one for each person's files, and one for each connected folder

  async #getSources() {
    const { rows: homes } = await this.#nextcloud.query(`
      SELECT storages.numeric_id AS storage, people.uid, people.immich_id AS "ownerId"
      FROM sandook_people AS people INNER JOIN oc_storages AS storages ON storages.id = 'home::' || people.uid`);
    const { rows: mounts } = await this.#nextcloud.query(`
      SELECT config.value AS folder FROM oc_external_mounts AS mounts
      INNER JOIN oc_external_config AS config ON config.mount_id = mounts.mount_id AND config.key = 'datadir'
      WHERE mounts.type = 1 AND mounts.storage_backend = 'local'`);
    const { rows: storages } = await this.#nextcloud.query('SELECT numeric_id AS storage, id FROM oc_storages WHERE id = ANY($1)', [
      mounts.map(({ folder }) => getStorageId(folder)),
    ]);
    return [
      ...homes.map(({ storage, uid, ownerId }) => ({ storage, uid, ownerId, root: `${this.#dataFolder}/${uid}`, inside: 'files' })),
      ...mounts.flatMap(({ folder }) => {
        const found = storages.find(({ id }) => id === getStorageId(folder));
        return found ? [{ storage: found.storage, uid: null, root: withoutEndSlash(folder), inside: '' }] : [];
      }),
    ];
  }

  async #syncLibraries() {
    const { rows: known } = await this.#nextcloud.query('SELECT * FROM sandook_libraries');
    const sources = await this.#getSources();
    for (const { storage, uid, ownerId, root, inside } of sources) {
      const folder = joinPath(root, inside);
      const same = known.find((library) => library.storage === storage);
      if (same && same.root !== root && existsSync(folder)) {
        await this.#moveLibrary(same, { root, folder });
      }
      if (same || !existsSync(folder)) {
        continue;
      }
      const importPath = getImportPath(folder);
      if (uid !== null && importPath !== `${this.#dataFolder}/${uid}/files`) {
        throw new Error(`"${importPath}" is not the folder of ${uid}.`);
      }
      // Connected folders belong to nobody in particular, so everyone, also the admin, chooses for themselves.
      const owner = ownerId ?? (await this.#callAsAdmin('GET', '/users/me')).id;
      const { id } = await this.#callAsAdmin('POST', '/libraries', { ownerId: owner, name: uid ?? folder, exclusionPatterns: [] });
      await this.#callAsAdmin('PUT', `/libraries/${id}`, { importPaths: [importPath] });
      await this.#nextcloud.query('INSERT INTO sandook_libraries VALUES ($1, $2, $3, $4, $5)', [storage, id, root, inside, uid]);
      await this.#nextcloud.query('INSERT INTO sandook_changes (fileid) SELECT fileid FROM oc_filecache WHERE storage = $1', [storage]);
    }
    for (const { storage, library_id: id } of known.filter((library) => !sources.some((source) => source.storage === library.storage))) {
      await this.#callAsAdmin('DELETE', `/libraries/${id}`);
      await this.#nextcloud.query('DELETE FROM sandook_libraries WHERE storage = $1', [storage]);
    }
  }

  /**
   * Everything is in another place now, because the vault was turned on or off or the drive has another letter. The
   * photos are the same, so only their paths change. If this is interrupted, it does the rest the next time.
   */
  async #moveLibrary({ storage, library_id: id, root: before }, { root, folder }) {
    this.#log(`bridge: the files of a library moved, updating their paths`);
    await this.#callAsAdmin('PUT', `/libraries/${id}`, { importPaths: [getImportPath(folder)] });
    const old = `${before}/`;
    const client = await this.#immich.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE asset_file SET path = $3 || substr(asset_file.path, length($2) + 1) FROM asset
        WHERE asset.id = asset_file."assetId" AND asset."libraryId" = $1 AND starts_with(asset_file.path, $2)`,
        [id, old, `${root}/`],
      );
      // A connected folder is itself one of these, without a slash behind it.
      await client.query('UPDATE folder SET path = $3 || substr(path, length($2) + 1) WHERE "libraryId" = $1 AND (path = $2 OR starts_with(path, $2 || \'/\'))', [id, before, root]);
      for (;;) {
        const { rows } = await client.query('SELECT id, "originalPath" AS path FROM asset WHERE "libraryId" = $1 AND starts_with("originalPath", $2) LIMIT $3', [id, old, BATCH]);
        if (rows.length === 0) {
          break;
        }
        const paths = rows.map(({ path }) => `${root}/${path.slice(old.length)}`);
        await client.query(
          `UPDATE asset SET "originalPath" = target.path, checksum = decode(target.checksum, 'hex')
          FROM unnest($1::uuid[], $2::text[], $3::text[]) AS target(id, path, checksum) WHERE asset.id = target.id`,
          [rows.map((row) => row.id), paths, paths.map((path) => getChecksum(path).toString('hex'))],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await this.#nextcloud.query('UPDATE sandook_files SET path = $2 || substr(path, length($1) + 1) WHERE starts_with(path, $1)', [old, `${root}/`]);
    await this.#nextcloud.query('UPDATE sandook_libraries SET root = $2 WHERE storage = $1', [storage, root]);
  }

  // files

  /** Works out where each changed file should be in Immich. */
  async #readChanges() {
    const client = await this.#nextcloud.connect();
    try {
      await client.query('BEGIN');
      const { rows: changes } = await client.query(
        'DELETE FROM sandook_changes WHERE ctid = ANY(ARRAY(SELECT ctid FROM sandook_changes LIMIT $1)) RETURNING fileid',
        [BATCH],
      );
      if (changes.length === 0) {
        await client.query('COMMIT');
        return false;
      }
      const ids = [...new Set(changes.map(({ fileid }) => fileid))];
      // A file outside the visible folder, such as in the trash, keeps its place in Immich but is not shown.
      await client.query(
        `INSERT INTO sandook_files AS files (fileid, path, is_shown, modified)
        SELECT cache.fileid,
          CASE WHEN libraries.root IS NULL THEN NULL ELSE libraries.root || '/' || cache.path END,
          libraries.root IS NOT NULL AND (libraries.inside = '' OR starts_with(cache.path, libraries.inside || '/')),
          cache.mtime
        FROM oc_filecache AS cache
        INNER JOIN oc_mimetypes AS types ON types.id = cache.mimetype
        LEFT JOIN sandook_libraries AS libraries ON libraries.storage = cache.storage
        WHERE cache.fileid = ANY($1::bigint[]) AND (types.mimetype LIKE 'image/%' OR types.mimetype LIKE 'video/%')
          AND (libraries.root IS NOT NULL OR EXISTS (SELECT 1 FROM sandook_files AS seen WHERE seen.fileid = cache.fileid))
        ON CONFLICT (fileid) DO UPDATE SET path = excluded.path, is_shown = excluded.is_shown, modified = excluded.modified, is_settled = false, tries = 0, next_try = now()`,
        [ids],
      );
      await client.query(
        `UPDATE sandook_files SET path = NULL, is_shown = false, is_settled = false, tries = 0, next_try = now()
        WHERE fileid = ANY($1::bigint[]) AND NOT EXISTS (SELECT 1 FROM oc_filecache AS cache WHERE cache.fileid = sandook_files.fileid)`,
        [ids],
      );
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Makes Immich match, and keeps trying the files it isn't finished with. */
  async #settle() {
    const { rows: files } = await this.#nextcloud.query('SELECT * FROM sandook_files WHERE NOT is_settled ORDER BY next_try LIMIT $1', [BATCH]);
    if (files.length === 0) {
      return;
    }
    const { rows: libraries } = await this.#nextcloud.query('SELECT * FROM sandook_libraries');
    const { rows: assets } = await this.#immich.query(
      'SELECT id, "originalPath" AS path, "libraryId", "isOffline", "fileModifiedAt" AS modified FROM asset WHERE id = ANY($1::uuid[]) OR ("libraryId" IS NOT NULL AND "originalPath" = ANY($2::text[]))',
      [files.flatMap((file) => file.asset_id ?? []), files.flatMap((file) => file.path ?? [])],
    );
    const { rows: taken } = await this.#nextcloud.query('SELECT asset_id AS id, fileid FROM sandook_files WHERE asset_id = ANY($1::uuid[])', [assets.map(({ id }) => id)]);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const byPath = new Map(assets.map((asset) => [asset.path, asset]));
    const holders = new Map(taken.map(({ id, fileid }) => [id, fileid]));
    const findLibrary = (path) => libraries.find(({ root }) => path.startsWith(`${root}/`));

    const done = [];
    const moved = [];
    const imports = new Map();
    const refreshed = [];
    const removed = [];
    const waiting = [];
    const now = Date.now();
    for (const file of files) {
      const atPath = file.path ? byPath.get(file.path) : undefined;
      const isFree = atPath && (holders.get(atPath.id) ?? file.fileid) === file.fileid;
      const asset = byId.get(file.asset_id) ?? (isFree ? atPath : undefined);
      if (asset) {
        holders.set(asset.id, file.fileid);
      }
      const settled = { fileid: file.fileid, assetId: asset?.id ?? null, path: file.path, modified: file.modified, isShown: file.is_shown };
      if (!file.path) {
        if (asset) {
          removed.push(asset.id);
        }
        done.push({ ...settled, assetId: null });
      } else if (asset && atPath && atPath.id !== asset.id && !holders.has(atPath.id)) {
        // Immich read the file by itself while it was being moved. The photo it already knew stays.
        removed.push(atPath.id);
        holders.set(atPath.id, null);
        waiting.push({ ...settled, isWaiting: true });
      } else if (asset) {
        const library = findLibrary(file.path);
        if (asset.path !== file.path || asset.isOffline === file.is_shown || asset.libraryId !== library.library_id) {
          moved.push({ id: asset.id, path: file.path, isShown: file.is_shown, library });
        }
        // Nextcloud and Windows can differ by part of a second.
        if (file.is_shown && Math.abs(asset.modified.valueOf() / 1000 - Number(file.modified)) > 2 && file.tries < 2) {
          refreshed.push(asset.id);
          waiting.push({ ...settled, isWaiting: true });
        } else {
          done.push(settled);
        }
      } else if (!file.is_shown || file.tries >= MOST_TRIES) {
        done.push(settled);
      } else if (file.next_try.valueOf() <= now) {
        const library = findLibrary(file.path);
        imports.set(library.library_id, [...(imports.get(library.library_id) ?? []), file.path]);
        waiting.push({ ...settled, isWaiting: true });
      }
    }

    await this.#relocate(moved);
    await this.#prepareAgain(moved.filter(({ isShown }) => isShown).map(({ id }) => id));
    const jobs = [...imports].map(([libraryId, paths]) => ({ name: 'LibrarySyncFiles', data: { libraryId, paths } }));
    // With no paths this job only puts photos in the right folder.
    const movedLibraries = new Set(moved.filter(({ isShown }) => isShown).map(({ library }) => library.library_id));
    jobs.push(...[...movedLibraries].filter((id) => !imports.has(id)).map((libraryId) => ({ name: 'LibrarySyncFiles', data: { libraryId, paths: [] } })));
    await this.#queue.addBulk(jobs);
    await this.#sidecars.addBulk(refreshed.map((id) => ({ name: 'SidecarCheck', data: { id, source: 'upload' } })));
    await this.#background.addBulk(removed.map((id) => ({ name: 'AssetDelete', data: { id, deleteOnDisk: false } })));

    // Only when the file has not changed again meanwhile.
    await this.#nextcloud.query(
      `UPDATE sandook_files AS files SET asset_id = coalesce(done."assetId", CASE WHEN done.path IS NULL THEN NULL ELSE files.asset_id END), is_settled = NOT coalesce(done."isWaiting", false),
        tries = files.tries + coalesce(done."isWaiting", false)::integer, next_try = now() + make_interval(secs => ${FIRST_RETRY_MS / 1000} * (files.tries + 1))
      FROM json_to_recordset($1::json) AS done(fileid bigint, "assetId" uuid, path text, modified bigint, "isShown" boolean, "isWaiting" boolean)
      WHERE files.fileid = done.fileid AND files.path IS NOT DISTINCT FROM done.path AND files.modified = done.modified AND files.is_shown = done."isShown"`,
      [JSON.stringify([...done, ...waiting])],
    );
    await this.#nextcloud.query('DELETE FROM sandook_files WHERE is_settled AND path IS NULL');
    if (files.length === BATCH && done.length > 0) {
      this.#isWanted = true;
    }
  }

  /** Photos that moved while Immich was preparing them could not be read. They are prepared once more at their new place. */
  async #prepareAgain(ids) {
    const { rows } = await this.#immich.query(
      'SELECT asset.id FROM asset LEFT JOIN asset_job_status AS status ON status."assetId" = asset.id WHERE asset.id = ANY($1::uuid[]) AND (asset.thumbhash IS NULL OR status."metadataExtractedAt" IS NULL)',
      [ids],
    );
    await this.#sidecars.addBulk(rows.map(({ id }) => ({ name: 'SidecarCheck', data: { id, source: 'upload' }, opts: { delay: PREPARE_AGAIN_MS } })));
  }

  /** Tells Immich the new place of photos it already knows. */
  async #relocate(moved) {
    if (moved.length === 0) {
      return;
    }
    const client = await this.#immich.connect();
    try {
      await client.query('BEGIN');
      const ids = moved.map(({ id }) => id);
      // Two files can swap names, so every photo first gives up its old place.
      await client.query(`UPDATE asset SET checksum = decode(md5(id::text), 'hex') WHERE id = ANY($1::uuid[])`, [ids]);
      await client.query('DELETE FROM folder_asset WHERE "assetId" = ANY($1::uuid[])', [ids]);
      await client.query(`UPDATE asset_face SET "personGroupId" = NULL FROM asset, library
        WHERE asset_face."assetId" = asset.id AND asset.id = ANY($1::uuid[]) AND library.id = ANY($2::uuid[]) AND library."ownerId" <> asset."ownerId"
          AND library.id = (SELECT target.library FROM unnest($1::uuid[], $2::uuid[]) AS target(id, library) WHERE target.id = asset.id)`, [ids, moved.map(({ library }) => library.library_id)]);
      await client.query(
        `DELETE FROM album_asset USING unnest($1::uuid[], $2::uuid[]) AS target(id, library), library, album_user
        WHERE album_asset."assetId" = target.id AND library.id = target.library AND album_user."albumId" = album_asset."albumId" AND album_user.role = 'owner' AND album_user."userId" <> library."ownerId"`,
        [ids, moved.map(({ library }) => library.library_id)],
      );
      await client.query(
        `UPDATE asset SET "originalPath" = target.path, "originalFileName" = CASE WHEN target.shown THEN substring(target.path from '[^/]*$') ELSE "originalFileName" END,
          checksum = decode(target.checksum, 'hex'), "checksumAlgorithm" = 'sha1-path', "libraryId" = library.id, "ownerId" = library."ownerId", "isExternal" = true,
          "isOffline" = NOT target.shown, "deletedAt" = CASE WHEN NOT target.shown THEN coalesce(asset."deletedAt", now()) WHEN asset.status = 'trashed' THEN asset."deletedAt" END
        FROM unnest($1::uuid[], $2::text[], $3::text[], $4::uuid[], $5::boolean[]) AS target(id, path, checksum, library, shown)
        INNER JOIN library ON library.id = target.library
        WHERE asset.id = target.id`,
        [ids, moved.map(({ path }) => path), moved.map(({ path }) => getChecksum(path).toString('hex')), moved.map(({ library }) => library.library_id), moved.map(({ isShown }) => isShown)],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // sharing

  /** Who may see which folder, straight from Nextcloud. */
  async #getWantedShares() {
    const [{ rows: people }, { rows: libraries }, { rows: members }, { rows: shares }, { rows: mounts }, { rows: choices }] = await Promise.all([
      this.#nextcloud.query('SELECT uid, immich_id AS id FROM sandook_people'),
      this.#nextcloud.query('SELECT * FROM sandook_libraries'),
      this.#nextcloud.query('SELECT gid, uid FROM oc_group_user'),
      this.#nextcloud.query(`
        SELECT share.id, share.share_type AS type, share.share_with AS "sharedWith", share.parent, share.permissions, share.accepted, share.item_type = 'folder' AS "isFolder", cache.storage, cache.path,
          files.asset_id AS "assetId", coalesce(share.attributes::text, '') AS attributes
        FROM oc_share AS share INNER JOIN oc_filecache AS cache ON cache.fileid = share.file_source
        LEFT JOIN sandook_files AS files ON files.fileid = share.file_source AND files.is_shown
        WHERE share.share_type IN (${Object.values(SHARE).join()}) AND (share.expiration IS NULL OR share.expiration > now())`),
      this.#nextcloud.query(`
        SELECT config.value AS folder, applicable.type, applicable.value FROM oc_external_mounts AS mounts
        INNER JOIN oc_external_config AS config ON config.mount_id = mounts.mount_id AND config.key = 'datadir'
        LEFT JOIN oc_external_applicable AS applicable ON applicable.mount_id = mounts.mount_id
        WHERE mounts.type = 1 AND mounts.storage_backend = 'local'`),
      this.#nextcloud.query('SELECT choices.uid, choices.is_shown AS "isShown", cache.storage, cache.path FROM sandook_choices AS choices INNER JOIN oc_filecache AS cache ON cache.fileid = choices.fileid'),
    ]);
    const ids = new Map(people.map(({ uid, id }) => [uid, id]));
    const chosen = choices.flatMap(({ uid, isShown, storage, path }) => {
      const library = libraries.find((other) => other.storage === storage);
      return library ? [{ uid, isShown, library, path: joinPath(library.root, path) }] : [];
    });
    const covers = (folder, path) => path === folder || path.startsWith(`${folder}/`);
    /** What someone chose for a folder, or for the closest folder around it. */
    const getChoice = (uid, path) =>
      chosen.filter((choice) => choice.uid === uid && covers(choice.path, path)).reduce((best, choice) => (best && best.path.length > choice.path.length ? best : choice), undefined);
    const wanted = new Map();
    const singles = [];
    const add = ({ libraryId, path, uid, canDownload = true }) => {
      const userId = ids.get(uid);
      if (!userId) {
        return;
      }
      const key = `${libraryId} ${path} ${userId}`;
      const before = wanted.get(key);
      wanted.set(key, {
        ...{ libraryId, path, userId },
        canDownload: canDownload || before?.canDownload === true,
        inTimeline: getChoice(uid, path)?.isShown === true,
      });
    };
    const getMembers = (gid) => members.filter((member) => member.gid === gid).map(({ uid }) => uid);

    for (const share of shares) {
      const library = libraries.find(({ storage }) => storage === share.storage);
      if (!library || (share.permissions & PERMISSION_READ) === 0 || share.type === SHARE.memberOfGroup || (share.type === SHARE.user && share.accepted !== 1)) {
        continue;
      }
      const own = shares.filter((other) => other.type === SHARE.memberOfGroup && other.parent === share.id);
      const hasLeft = (uid) => own.some((other) => other.sharedWith === uid && (other.permissions === 0 || other.accepted === 2));
      const receivers = share.type === SHARE.user ? [share.sharedWith] : getMembers(share.sharedWith).filter((uid) => !hasLeft(uid));
      const canDownload = !/"key"\s*:\s*"download"[^}]*"(?:value|enabled)"\s*:\s*false|\["permissions","download",false\]/.test(share.attributes);
      for (const uid of receivers.filter((receiver) => receiver !== library.uid)) {
        if (share.isFolder) {
          add({ libraryId: library.library_id, path: joinPath(library.root, share.path), uid, canDownload });
        } else if (share.assetId && canDownload && ids.has(uid)) {
          singles.push({ assetId: share.assetId, userId: ids.get(uid) });
        }
      }
    }


    for (const { folder, type, value } of mounts) {
      const library = libraries.find(({ uid, root }) => uid === null && root === withoutEndSlash(folder));

      const receivers = type === null || type === APPLIES_TO.everyone ? people.map(({ uid }) => uid) : type === APPLIES_TO.group ? getMembers(value) : [value];
      for (const uid of library ? receivers : []) {
        add({ libraryId: library.library_id, path: library.root, uid });
      }
    }

    // Choices for people's own folders, and for folders inside one that was shared with them.
    for (const { uid, library, path } of chosen) {
      const around = [...wanted.values()].filter((access) => access.userId === ids.get(uid) && access.libraryId === library.library_id && covers(access.path, path));
      if (library.uid === uid || around.length > 0) {
        add({ libraryId: library.library_id, path, uid, canDownload: library.uid === uid || around.some(({ canDownload }) => canDownload) });
      }
    }
    return { wanted, singles, libraryIds: libraries.map((library) => library.library_id) };
  }

  async #syncShares() {
    const { wanted, singles, libraryIds } = await this.#getWantedShares();
    await this.#shareSingles(singles);
    const { rows: folders } = await this.#immich.query('SELECT id, "libraryId", path FROM folder WHERE "libraryId" = ANY($1::uuid[]) AND "deletedAt" IS NULL AND path = ANY($2::text[])', [
      libraryIds,
      [...wanted.values()].map(({ path }) => toFolderPath(path)),
    ]);
    const target = [...wanted.values()].flatMap(({ libraryId, path, ...access }) => {
      const folder = folders.find((other) => other.libraryId === libraryId && other.path === toFolderPath(path));
      return folder ? [{ folderId: folder.id, ...access }] : []; // without photos there is nothing to share yet
    });
    const client = await this.#immich.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM folder_user USING folder WHERE folder.id = folder_user."folderId" AND folder."libraryId" = ANY($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM json_to_recordset($2::json) AS wanted("folderId" uuid, "userId" uuid) WHERE wanted."folderId" = folder_user."folderId" AND wanted."userId" = folder_user."userId")`,
        [libraryIds, JSON.stringify(target)],
      );
      await client.query(
        `INSERT INTO folder_user ("folderId", "userId", "canDownload", "canShare", "inTimeline")
        SELECT "folderId", "userId", "canDownload", "canDownload", "inTimeline" FROM json_to_recordset($1::json) AS wanted("folderId" uuid, "userId" uuid, "canDownload" boolean, "inTimeline" boolean)
        ON CONFLICT ("folderId", "userId") DO UPDATE SET "canDownload" = excluded."canDownload", "canShare" = excluded."canShare", "inTimeline" = excluded."inTimeline"
        WHERE (folder_user."canDownload", folder_user."canShare", folder_user."inTimeline") IS DISTINCT FROM (excluded."canDownload", excluded."canShare", excluded."inTimeline")`,
        [JSON.stringify(target)],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (target.length === wanted.size) {
      await this.#tidyAlbums();
    }
  }

  /**
   * People can put photos from shared and connected folders in their own albums. "canShare" allows that, and nothing
   * more, as sharing goes through Nextcloud only. Being in an album also lets someone see a photo, so it has to leave
   * the album when their access ends. A photo that is just moving is left alone until its new folder is known.
   */
  async #tidyAlbums() {
    await this.#immich.query(
      `DELETE FROM album_asset USING album, album_user AS owner, asset
      WHERE album.id = album_asset."albumId" AND album.description IS DISTINCT FROM $1
        AND owner."albumId" = album.id AND owner.role = 'owner'
        AND asset.id = album_asset."assetId" AND asset."ownerId" <> owner."userId"
        AND EXISTS (SELECT 1 FROM folder_asset INNER JOIN folder ON folder.id = folder_asset."folderId"
          WHERE folder_asset."assetId" = asset.id AND rtrim(folder.path, '/') = regexp_replace(asset."originalPath", '/[^/]*$', ''))
        AND NOT EXISTS (SELECT 1 FROM folder_asset INNER JOIN folder ON folder.id = folder_asset."folderId"
          INNER JOIN folder_user ON folder_user."folderId" = ANY(folder.ancestors)
          WHERE folder_asset."assetId" = asset.id AND folder_user."userId" = owner."userId" AND folder_user."canShare")
        AND NOT EXISTS (SELECT 1 FROM album_asset AS single INNER JOIN album AS shared ON shared.id = single."albumId" AND shared.description = $1
          INNER JOIN album_user AS receiver ON receiver."albumId" = shared.id AND receiver."userId" = owner."userId"
          WHERE single."assetId" = asset.id)`,
      [SHARED_ALBUM],
    );
  }

  /** Photos shared without their folder reach the other person through one hidden album for each pair of people. */
  async #shareSingles(singles) {
    const { rows: albums } = await this.#nextcloud.query('SELECT owner_id AS "ownerId", user_id AS "userId", album_id AS "albumId" FROM sandook_albums');
    if (singles.length === 0 && albums.length === 0) {
      return;
    }
    const { rows: owners } = await this.#immich.query('SELECT id, "ownerId" FROM asset WHERE id = ANY($1::uuid[])', [singles.map(({ assetId }) => assetId)]);
    const wanted = singles.flatMap(({ assetId, userId }) => {
      const ownerId = owners.find(({ id }) => id === assetId)?.ownerId;
      return ownerId && ownerId !== userId ? [{ assetId, userId, ownerId }] : [];
    });
    const isSamePair = (a, b) => a.ownerId === b.ownerId && a.userId === b.userId;
    for (const pair of wanted.filter((other, index) => wanted.findIndex((first) => isSamePair(first, other)) === index)) {
      if (albums.some((album) => isSamePair(album, pair))) {
        continue;
      }
      const { rows } = await this.#immich.query(
        `WITH made AS (INSERT INTO album ("albumName", description, "isActivityEnabled") VALUES ('Shared photos', $1, false) RETURNING id)
        INSERT INTO album_user ("albumId", "userId", role) SELECT made.id, people.id, people.role::album_user_role_enum FROM made, (VALUES ($2::uuid, 'owner'), ($3::uuid, 'viewer')) AS people(id, role) RETURNING "albumId"`,
        [SHARED_ALBUM, pair.ownerId, pair.userId],
      );
      albums.push({ ...pair, albumId: rows[0].albumId });
      await this.#nextcloud.query('INSERT INTO sandook_albums VALUES ($1, $2, $3)', [pair.ownerId, pair.userId, rows[0].albumId]);
    }
    for (const album of albums) {
      const assetIds = wanted.filter((other) => isSamePair(other, album)).map(({ assetId }) => assetId);
      await this.#immich.query('DELETE FROM album_asset WHERE "albumId" = $1 AND "assetId" <> ALL($2::uuid[])', [album.albumId, assetIds]);
      await this.#immich.query('INSERT INTO album_asset ("albumId", "assetId") SELECT album.id, asset.id FROM album, asset WHERE album.id = $1 AND asset.id = ANY($2::uuid[]) ON CONFLICT DO NOTHING', [album.albumId, assetIds]);
    }
  }

  /**
   * Windows can't rename or delete a folder while a file in it is being read. Immich finishes what it is reading, and
   * waits with the rest until the folder has moved.
   */
  async #hold() {
    this.#holds++;
    clearTimeout(this.#holdTimer);
    this.#holdTimer = setTimeout(() => {
      this.#holds = 0;
      void this.#release().catch((error) => this.#log(`bridge: ${error.message}`));
    }, LONGEST_HOLD_MS);
    const getBusy = async () => (await this.#callAsAdmin('GET', '/queues')).filter(({ name, statistics }) => READING_QUEUES.includes(name) && statistics.active + statistics.waiting > 0);
    const busy = await getBusy();
    for (const { name } of busy.filter((queue) => !queue.isPaused)) {
      this.#held.add(name);
      await this.#callAsAdmin('PUT', `/queues/${name}`, { isPaused: true });
    }
    const until = Date.now() + LONGEST_WAIT_MS;
    while (busy.length > 0 && Date.now() < until && (await getBusy()).some(({ statistics }) => statistics.active > 0)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {};
  }

  async #release() {
    this.#holds = Math.max(0, this.#holds - 1);
    if (this.#holds > 0) {
      return {};
    }
    clearTimeout(this.#holdTimer);
    const names = [...this.#held];
    this.#held.clear();
    for (const name of names) {
      await this.#callAsAdmin('PUT', `/queues/${name}`, { isPaused: false });
    }
    return {};
  }

  /** Starts bulk work that is due. If the PC was off at that time, it runs once, soon after the next start. */
  async #runSchedules() {
    const { rows } = await this.#nextcloud.query(`SELECT id, repeat, at, since FROM sandook_schedules WHERE repeat <> 'off'`);
    for (const { id, repeat, at, since } of rows) {
      const due = getLastDue(repeat, at);
      if (SCHEDULED[id] && due && due > since) {
        await this.#nextcloud.query('UPDATE sandook_schedules SET since = now() WHERE id = $1', [id]);
        await this.#callAsAdmin('PUT', `/jobs/${SCHEDULED[id].queue}`, { command: 'start', force: SCHEDULED[id].isForced }).catch((error) => {
          // Immich refuses when the same work is still going on.
          this.#log(`bridge: ${id} did not start: ${error.message}`);
        });
      }
    }
  }

  /** What the admin may see and change of Immich's background work. Nextcloud has checked that it is the admin. */
  async #administer({ action, queue, isForced, settings, schedule }) {
    if (queue !== undefined && !QUEUES.includes(queue)) {
      return undefined;
    }
    switch (action) {
      case 'read': {
        const [queues, config] = await Promise.all([this.#callAsAdmin('GET', '/queues'), this.#callAsAdmin('GET', '/system-config')]);
        return {
          queues: QUEUES.map((name) => queues.find((other) => other.name === name)).filter(Boolean),
          settings: Object.fromEntries(SETTINGS.map((name) => [name, config[name]])),
          isSearchByWordsReady: config.machineLearning.enabled,
        };
      }
      case 'schedules': {
        const { rows } = await this.#nextcloud.query('SELECT id, repeat, at FROM sandook_schedules');
        return { schedules: Object.keys(SCHEDULED).map((id) => rows.find((row) => row.id === id) ?? { id, repeat: 'off', at: '03:00' }) };
      }
      case 'schedule': {
        const { id, repeat, at } = schedule ?? {};
        if (!Object.hasOwn(SCHEDULED, id) || !/^(off|daily|weekly-[0-6]|monthly)$/.test(repeat) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
          return undefined;
        }
        await this.#nextcloud.query('INSERT INTO sandook_schedules (id, repeat, at) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET repeat = excluded.repeat, at = excluded.at, since = now()', [id, repeat, at]);
        return {};
      }
      case 'pause':
      case 'resume': {
        await this.#callAsAdmin('PUT', `/queues/${queue}`, { isPaused: action === 'pause' });
        return {};
      }
      case 'clear': {
        await this.#callAsAdmin('DELETE', `/queues/${queue}/jobs`, { failed: true });
        return {};
      }
      case 'start': {
        await this.#callAsAdmin('PUT', `/jobs/${queue}`, { command: 'start', force: isForced === true });
        return {};
      }
      case 'save': {
        const config = await this.#callAsAdmin('GET', '/system-config');
        for (const name of SETTINGS) {
          for (const [key, value] of Object.entries(settings?.[name] ?? {})) {
            const isGroup = typeof value === 'object' && value !== null;
            if (!Object.hasOwn(config[name], key) || (isGroup && Object.keys(value).some((inner) => !Object.hasOwn(config[name][key], inner)))) {
              return undefined;
            }
            config[name][key] = isGroup ? { ...config[name][key], ...value } : value;
          }
        }
        await this.#callAsAdmin('PUT', '/system-config', config);
        return {};
      }
      default: {
        return undefined;
      }
    }
  }

  // questions from the Nextcloud app, on this PC only

  async #listen(port) {
    const expected = Buffer.from(`Bearer ${this.#secret}`);
    const answers = {
      'POST /session': async ({ uid }) => {
        const token = await this.#openSession(String(uid));
        return token ? { token } : undefined;
      },
      'POST /sign-out': async ({ token }) => {
        await this.#call('POST', '/auth/logout', undefined, String(token)).catch(() => {});
        return {};
      },
      'POST /folders': async ({ uid, fileIds }) => {
        const { rows } = await this.#nextcloud.query(
          `SELECT folder.fileid AS "fileId", choice.is_shown AS "isShown",
            (SELECT count(*)::integer FROM sandook_files AS files INNER JOIN oc_filecache AS cache ON cache.fileid = files.fileid
              WHERE files.is_shown AND cache.storage = folder.storage AND (folder.path = '' OR starts_with(cache.path, folder.path || '/'))) AS photos
          FROM oc_filecache AS folder LEFT JOIN sandook_choices AS choice ON choice.fileid = folder.fileid AND choice.uid = $1
          WHERE folder.fileid = ANY($2::bigint[])`,
          [String(uid), fileIds.map(Number)],
        );
        return { folders: rows };
      },
      'POST /files': async ({ assetIds }) => {
        const { rows } = await this.#nextcloud.query('SELECT asset_id AS "assetId", fileid AS "fileId" FROM sandook_files WHERE is_shown AND asset_id = ANY($1::uuid[])', [assetIds.map(String).slice(0, 1000)]);
        return { files: rows };
      },
      'POST /admin': async (question) => this.#administer(question),
      'POST /hold': () => this.#hold(),
      'POST /release': () => this.#release(),
      'PUT /choices': async ({ uid, fileId, isShown }) => {
        await this.#nextcloud.query('INSERT INTO sandook_choices VALUES ($1, $2, $3) ON CONFLICT (fileid, uid) DO UPDATE SET is_shown = excluded.is_shown', [Number(fileId), String(uid), isShown === true]);
        this.wake();
        await this.#running;
        return {};
      },
    };
    this.#server = createServer(async (request, response) => {
      const given = Buffer.from(request.headers.authorization ?? '');
      const answer = answers[`${request.method} ${request.url}`];
      if (!answer || given.length !== expected.length || !timingSafeEqual(given, expected)) {
        response.writeHead(404).end();
        return;
      }
      try {
        let text = '';
        for await (const chunk of request.setEncoding('utf8')) {
          text += chunk;
        }
        const result = await answer(JSON.parse(text));
        response.writeHead(result ? 200 : 403, { 'content-type': 'application/json' }).end(JSON.stringify(result ?? {}));
      } catch (error) {
        this.#log(`bridge: ${error.stack}`);
        response.writeHead(500).end();
      }
    });
    await new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(port, '127.0.0.1', resolve);
    });
  }
}

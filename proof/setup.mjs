// Starts the two apps as they were installed, joins them, and talks to them like people's browsers and phones do.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Bridge } from '../bridge/bridge.mjs';

const GIB = 1024 ** 3;
export const PORTS = { bridge: 4711, chat: 4712 };
export const SECRET = 'only-for-this-test';
/** What Windows, or a program on it, could start. */
const PROGRAMS = 'application appref-ms bat chm cmd com cpl dll exe gadget hta htm html inf ins iso jar js jse lnk mjs msc msi msp mst pif ps1 ps1xml ps2 psc1 psm1 py pyw reg scf scr sct shb sys url vb vbe vbs vhd vhdx ws wsc wsf wsh xll'.split(' ');export const admin = { name: 'admin', email: 'admin@example.com', password: 'Correct-Horse-42-Battery' };
export const people = {
  asha: { name: 'asha', password: 'Another-Staple-77-Pencil' },
  ben: { name: 'ben', password: 'Different-Lamp-31-Window' },
  chitra: { name: 'chitra', password: 'Yellow-Garden-58-Ladder' },
};
const forward = (value) => value.replaceAll('\\', '/');

const startEngine = (app, data) => {
  const child = spawn(path.join(app, 'node', 'node.exe'), [path.join(app, 'runtime', 'engine.mjs'), '--data', data], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, IMMICH_HOST: '127.0.0.1' },
  });
  const waiting = new Map();
  let lastId = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.event) {
      if (message.event === 'state') {
        console.log(`     ${path.basename(app)}: ${message.data.phase} ${message.data.detail}`);
      }
    } else if (message.method) {
      send({ id: message.id, result: message.params?.text ?? null });
    } else {
      waiting.get(message.id)(message);
      waiting.delete(message.id);
    }
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  void exited.then(() => {
    for (const settle of waiting.values()) {
      settle({ error: 'The engine has ended.' });
    }
  });
  return {
    call: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++lastId;
        waiting.set(id, ({ result, error }) => (error === undefined ? resolve(result) : reject(new Error(`${method}: ${error}`))));
        send({ id, method, params });
      }),
    quit: async () => {
      send({ id: ++lastId, method: 'quit' });
      return exited;
    },
  };
};

export const until = async (what, check, seconds = 60) => {
  const startedAt = Date.now();
  let lastError;
  while (Date.now() - startedAt < seconds * 1000) {
    try {
      const result = await check();
      if (result) {
        return { result, ms: Date.now() - startedAt };
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`, { cause: lastError });
};

/** Every step reports for itself and the next one still runs, so one run shows everything that is wrong. */
export const createReport = () => {
  const failures = [];
  const gaps = [];
  let isStopped = false;
  return {
    step: async (what, action, { isEssential = false } = {}) => {
      if (isStopped) {
        return;
      }
      const startedAt = Date.now();
      try {
        await action();
        console.log(`ok   ${what} (${((Date.now() - startedAt) / 1000).toFixed(1)} s)`);
      } catch (error) {
        failures.push(what);
        console.log(`FAIL ${what}\n${error.stack}${error.cause ? `\n  because ${error.cause.stack ?? error.cause}` : ''}`);
        isStopped = isEssential;
      }
    },
    note: (text) => console.log(`     ${text}`),
    gap: (text) => {
      gaps.push(text);
      console.log(`GAP  ${text}`);
    },
    finish: () => {
      console.log(gaps.length > 0 ? `\nStill to build:\n${gaps.join('\n')}` : '');
      console.log(failures.length > 0 ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\neverything works');
      return failures.length > 0 ? 1 : 0;
    },
  };
};

const encodePath = (value) => value.split('/').map((part) => encodeURIComponent(part)).join('/');

export const createClient = (base, { name, password }) => {
  const authorization = `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}`;
  const home = `/remote.php/dav/files/${name}`;
  const request = async (method, address, { body, headers, isAnyStatus = false } = {}) => {
    const response = await fetch(new URL(address, base), { method, body, headers: { authorization, 'ocs-apirequest': 'true', ...headers }, redirect: 'manual' });
    if (!isAnyStatus && !response.ok) {
      throw new Error(`${method} ${address}: ${response.status} ${(await response.text()).slice(0, 600)}`);
    }
    return response;
  };
  const dav = (method, file, options) => request(method, `${home}${encodePath(file)}`, options);
  return {
    name,
    request,
    dav,
    upload: (file, body) => dav('PUT', file, { body }),
    makeFolder: (folder) => dav('MKCOL', folder),
    download: async (file) => Buffer.from(await (await dav('GET', file)).arrayBuffer()),
    move: (from, to) => dav('MOVE', from, { headers: { destination: `${base}${home}${encodePath(to)}` } }),
    list: async (folder) => {
      const text = await (await dav('PROPFIND', folder, { headers: { depth: '1' } })).text();
      return [...text.matchAll(/<d:href>([^<]+)<\/d:href>/g)].slice(1).map(([, href]) => decodeURIComponent(href.replaceAll('&amp;', '&').replace(/\/$/, '').split('/').at(-1)));
    },
    getId: async (file) => {
      const body = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:fileid/></d:prop></d:propfind>';
      return (await (await dav('PROPFIND', file, { body, headers: { depth: '0' } })).text()).match(/<oc:fileid>(\d+)</)[1];
    },
    restore: async (file) => {
      const text = await (await request('PROPFIND', `/remote.php/dav/trashbin/${name}/trash`, { headers: { depth: '1' } })).text();
      const found = [...text.matchAll(/<d:href>([^<]*\/trash\/([^<]+)\.d\d+)\/?<\/d:href>/g)].findLast(([, , deleted]) => decodeURIComponent(deleted) === file);
      await request('MOVE', found[1], { headers: { destination: `${base}/remote.php/dav/trashbin/${name}/restore/${encodeURIComponent(file)}` } });
    },
    ocs: async (method, route, body, options) => {
      const response = await request(method, `/ocs/v2.php${route}`, {
        body: body && JSON.stringify(body),
        ...options,
        headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }), ...options?.headers },
      });
      if (response.status === 304) {
        return [];
      }
      const text = await response.text();
      return JSON.parse(text).ocs.data;
    },
    /** Signs in with the form on the website, as a browser does. */
    openBrowser: async () => {
      const cookies = new Map();
      const visit = async (method, address, { headers, ...options } = {}) => {
        const response = await fetch(new URL(address, base), { method, redirect: 'manual', ...options, headers: { cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), ...headers } });
        for (const cookie of response.headers.getSetCookie()) {
          const [, key, value] = cookie.match(/^([^=]+)=([^;]*)/);
          if (value === '' || value === 'deleted') {
            cookies.delete(key);
          } else {
            cookies.set(key, value);
          }
        }
        return response;
      };
      const readToken = async (address) => (await (await visit('GET', address)).text()).match(/data-requesttoken="([^"]+)"/)[1];
      const answer = await visit('POST', '/login', { body: new URLSearchParams({ user: name, password, requesttoken: await readToken('/login') }), headers: { origin: base } });
      if (answer.status !== 303 || (answer.headers.get('location') ?? '').includes('/login')) {
        throw new Error(`The sign-in form answered ${answer.status} ${answer.headers.get('location')}`);
      }
      const token = await readToken('/apps/sandook/').catch(() => readToken('/apps/files/'));
      const ask = async (method, address, body) => visit(method, address, { body: body && JSON.stringify(body), headers: { requesttoken: token, ...(body && { 'content-type': 'application/json' }) } });
      return { cookies, ask, token };
    },
  };
};

/** Someone looking at their photos in a browser, after signing in to Nextcloud and nowhere else. */
export const openPhotos = async (client) => {
  const browser = await client.openBrowser();
  const session = await browser.ask('POST', '/apps/sandook/session');
  if (session.status !== 200) {
    throw new Error(`opening the photos: ${session.status} ${(await session.text()).slice(0, 300)}`);
  }
  const call = async (method, route, body) => {
    const response = await browser.ask(method, `/photos-api${route}`, body);
    if (!response.ok) {
      throw Object.assign(new Error(`${method} ${route}: ${response.status} ${(await response.text()).slice(0, 300)}`), { status: response.status });
    }
    return response;
  };
  const json = async (...args) => {
    const text = await (await call(...args)).text();
    return text ? JSON.parse(text) : undefined;
  };
  const getTimeline = async () => {
    const buckets = await json('GET', '/timeline/buckets?withPartners=true');
    const pages = await Promise.all(buckets.map(({ timeBucket }) => json('GET', `/timeline/bucket?withPartners=true&timeBucket=${encodeURIComponent(timeBucket)}`)));
    return pages.flatMap(({ id }) => id);
  };
  const find = async (name) => (await json('POST', '/search/metadata', { originalFileName: name, size: 1000 })).assets.items.find(({ originalFileName }) => originalFileName === name);
  return {
    browser,
    call,
    json,
    getTimeline,
    find,
    canSee: async (id) => (await browser.ask('GET', `/photos-api/assets/${id}/thumbnail`)).status === 200,
    setTimeline: async (fileId, isShown) => {
      const response = await browser.ask('PUT', `/apps/sandook/folders/${fileId}/timeline`, { isShown });
      if (response.status !== 200) {
        throw new Error(`the timeline choice: ${response.status} ${(await response.text()).slice(0, 300)}`);
      }
    },
  };
};

/** The photo addresses and a separate waiting room for open chats, in Nextcloud's web server. */
const addRoutes = async (app) => {
  const file = path.join(app, 'runtime', 'web.mjs');
  const text = await readFile(file, 'utf8');
  const marker = '\t\tredir /.well-known/carddav /remote.php/dav/ 301';
  if (text.split(marker).length !== 2) {
    throw new Error('The web server settings are not as expected.');
  }
  const routes = `		handle_path /photos-api/* {
			route {
				@allowed expression \\\`
					(method('GET', 'HEAD') && path('/users/me', '/timeline/*', '/assets/*', '/albums', '/albums/*', '/people', '/people/*', '/map/markers', '/search/*', '/folders', '/server/media-types')) ||
					(method('POST') && path('/albums', '/search/*', '/people/*/merge')) ||
					(method('PUT') && path('/assets', '/assets/*', '/albums/*/assets', '/people/*')) ||
					(method('PATCH') && path_regexp('^/albums/[0-9a-f-]+$')) ||
					(method('DELETE') && path_regexp('^/albums/[0-9a-f-]+(/assets)?$'))
				\\\`
				handle @allowed {
					rewrite * /api{uri}
					reverse_proxy 127.0.0.1:2283
				}
				respond 404
			}
		}
		@waiting {
			path_regexp ^/ocs/v2\\\\.php/apps/spreed/api/v\\\\d+/chat/[^/]+$
			query lookIntoFuture=1
			not header X-Same-Workers *
		}
		handle @waiting {
			reverse_proxy 127.0.0.1:${PORTS.chat} {
				transport fastcgi {
					root \${quote(root)}
					split .php
					env front_controller_active true
					env modHeadersAvailable true
					dial_timeout 5s
					read_timeout 90s
				}
			}
		}
`;
  await writeFile(file, text.replace(marker, () => routes + marker));
};

/** Renaming on Windows fails while any program has a file open in the folder, which often only takes a moment. */
const patientRenames = async (app) => {
  const change = async (file, old, text) => {
    const content = await readFile(file, 'utf8');
    if (content.split(old).length !== 2) {
      throw new Error(`${file} is not as expected.`);
    }
    await writeFile(file, content.replace(old, () => text));
  };
  await change(
    path.join(app, 'runtime', 'php', 'windows.php'),
    'namespace NextcloudServer {',
    `namespace NextcloudServer {
	/** Tries for eight seconds, but only on one drive, as moving to another drive needs a copy anyway. */
	function rename(string $from, string $to): bool {
		$isSameDrive = strcasecmp(substr($from, 0, 2), substr($to, 0, 2)) === 0;
		for ($attempt = 0; $attempt < ($isSameDrive ? 40 : 1); $attempt++) {
			if (@\\rename($from, $to)) {
				return true;
			}
			clearstatcache();
			if (!file_exists($from)) {
				return false;
			}
			usleep(200_000);
		}
		return false;
	}
`,
  );
  const local = path.join(app, 'corrected', 'Local.php');
  await change(local, 'if (@rename($absoluteSource, $absoluteTarget)) {', 'if (\\NextcloudServer\\rename($absoluteSource, $absoluteTarget)) {');
  await change(
    local,
    'if (!$this->copy($source, $target)) {',
    `// A copy of a folder that is in use could stay behind half finished.
		if ($this->is_dir($source) && strcasecmp(substr($absoluteSource, 0, 2), substr($absoluteTarget, 0, 2)) === 0) {
			return false;
		}

		if (!$this->copy($source, $target)) {`,
  );
};

export const startNextcloud = async ({ app, work, folders = [], extraApps = [] }) => {
  await patientRenames(app);
  await addRoutes(app);
  cpSync(path.resolve(import.meta.dirname, '..', 'app', 'sandook'), path.join(app, 'nextcloud', 'apps', 'sandook'), { recursive: true });
  const home = path.join(work, 'Library');
  const engine = startEngine(app, path.join(work, 'Nextcloud profile'));
  await engine.call('launch');
  const location = await engine.call('describeLocation', { path: home });
  await engine.call('completeSetup', { mediaLocation: home, storageLimitBytes: location.suggestedBytes, resources: { cpuPercent: 100, memoryPercent: 50 }, folders, encryption: null });
  await engine.call('start');
  const { problems } = await engine.call('createAdmin', admin);
  if (problems.length > 0) {
    throw new Error(problems.join('\n'));
  }
  const system = path.join(home, 'system');
  const config = path.join(system, 'config');
  await writeFile(path.join(config, 'sandook.config.php'), `<?php\n$CONFIG = ['sandook' => ['url' => 'http://127.0.0.1:${PORTS.bridge}', 'secret' => '${SECRET}'], 'defaultapp' => 'sandook,files', 'forbidden_filename_extensions' => ['.filepart', '.part', '${PROGRAMS.map((ending) => `.${ending}`).join("', '")}']];\n`);
  const { Php } = await import(pathToFileURL(path.join(app, 'runtime', 'php.mjs')).href);
  const php = new Php({ app, getFolders: () => ({ config, temporary: path.join(system, 'temporary') }) });
  for (const name of ['sandook', ...extraApps]) {
    console.log(`     ${await php.occ('app:enable', name)}`);
  }
  for (const name of ['firstrunwizard', 'calendar', 'contacts', 'tasks', 'deck', 'groupfolders', 'photos', 'dashboard']) {
    await php.occ('app:disable', name);
  }
  await php.occ('theming:config', 'name', 'Sandook');
  await php.occ('theming:config', 'primary_color', '#12473f');
  await php.occ('theming:config', 'background_color', '#12473f');
  await php.occ('theming:config', 'background', 'backgroundColor');
  // Nextcloud only takes a path that starts with a slash, which Windows reads as a place on the drive of the app.
  await php.occ('theming:config', 'logo', forward(path.join(app, 'nextcloud', 'apps', 'sandook', 'img', 'logo.svg')).slice(2));  const { url } = await engine.call('load');
  const me = createClient(url, admin);
  for (const { name, password } of Object.values(people)) {
    await me.ocs('POST', '/cloud/users', { userid: name, password, displayName: name[0].toUpperCase() + name.slice(1) });
  }
  const settings = await readFile(path.join(config, 'windows.config.php'), 'utf8');
  const read = (name) => settings.match(new RegExp(`'${name}' => '([^']*)'`))[1];
  const [host, port] = read('dbhost').split(':');
  return {
    engine,
    home,
    url,
    me,
    adminPassword: admin.password,
    php,
    occ: (...args) => php.occ(...args),
    connection: { database: { host, port: Number(port), user: read('dbuser'), password: read('dbpassword'), database: read('dbname') }, dataFolder: read('datadirectory') },
  };
};

/** The port a program of the app listens on, as the app picks a free one at every start. */
const findPort = (app, name) =>
  Number(
    execFileSync('pwsh', [
      '-NoProfile',
      '-Command',
      `$ids = (Get-Process ${name} | Where-Object { $_.Path -like '${app}\\*' }).Id; (Get-NetTCPConnection -State Listen | Where-Object { $_.OwningProcess -in $ids } | Select-Object -First 1).LocalPort`,
    ])
      .toString()
      .trim(),
  );

/** The separate Immich app fixes some settings at every start. In Sandook the admin changes them on the website. */
const freeSettings = async (app) => {
  for (const [name, lines] of [['machine', /^.*IMMICH_CONFIG_JOB_.*\n/gm], ['schedule', /^.*IMMICH_CONFIG_NIGHTLY_TASKS_START_TIME.*\n/gm], ['graphics', /IMMICH_CONFIG_FFMPEG_ACCEL: 'disabled'/g]]) {
    const file = path.join(app, 'runtime', `${name}.mjs`);
    const text = await readFile(file, 'utf8');
    if (!lines.test(text)) {
      throw new Error(`${name}.mjs is not as expected.`);
    }
    await writeFile(file, text.replaceAll(lines, ''));
  }
};

export const startImmich = async ({ app, work }) => {
  await freeSettings(app);
  const mediaLocation = path.join(work, 'Immich');
  const engine = startEngine(app, path.join(work, 'Immich profile'));
  const hardware = {
    windows: { name: 'Windows', build: 26_100, is64Bit: true, isArm: false },
    processor: { name: 'Processor', cores: 4, threads: 4, hasSse42: true },
    memory: { installedMb: 16_384, usableMb: 16_200 },
    drives: [{ root: `${path.parse(work).root}`, freeBytes: 50 * GIB, isSolidState: true, isSystem: false, isRemovable: false }],
    userFolder: 'C:\\Users\\Someone',
    graphics: [],
  };
  await engine.call('launch', { hardware });
  const location = await engine.call('describeLocation', { path: mediaLocation });
  await engine.call('completeSetup', { mediaLocation, storageLimitBytes: location.suggestedBytes, resources: { cpuPercent: 100, memoryPercent: 40, graphicsPercent: 80, graphics: null }, folders: [] });
  await engine.call('start');
  const account = { name: 'Bridge', email: 'bridge@people.example.com', password: 'Hidden-Account-19-Bridge' };
  await engine.call('createAdmin', account);
  const { url } = await engine.call('load');
  const secrets = JSON.parse(await readFile(path.join(mediaLocation, 'system', 'secrets.json'), 'utf8'));
  return {
    engine,
    url,
    mediaLocation,
    connection: {
      url: url.replace('localhost', '127.0.0.1'),
      admin: { email: account.email, password: account.password },
      database: { host: '127.0.0.1', port: findPort(app, 'postgres'), user: 'postgres', password: secrets.databasePassword, database: 'immich' },
      queue: { host: '127.0.0.1', port: findPort(app, 'valkey-server'), password: secrets.queuePassword },
    },
  };
};

export const loadModules = async (immichApp) => {
  const { resolve } = createRequire(path.join(immichApp, 'server', 'package.json'));
  const load = async (name) => {
    const loaded = await import(pathToFileURL(resolve(name)).href);
    return { ...loaded.default, ...loaded };
  };
  return { pg: await load('pg'), bullmq: await load('bullmq') };
};

export const createBridge = async ({ modules, nextcloud, immich }) => {
  const bridge = new Bridge({ modules, nextcloud: nextcloud.connection, immich: immich.connection, secret: SECRET, log: (text) => console.log(`     ${text}`) });
  await bridge.start(PORTS.bridge);
  return bridge;
};

/** Every start and stop of a program costs time, so open chats wait in workers of their own. */
export const startChatWorkers = async ({ app, nextcloud, count }) => {
  const child = spawn(path.join(app, 'php', 'php-cgi.exe'), ['-b', `127.0.0.1:${PORTS.chat}`, '-c', nextcloud.php.iniFile], {
    cwd: path.join(app, 'nextcloud'),
    env: { ...nextcloud.php.env, PHP_FCGI_CHILDREN: String(count), PHP_FCGI_MAX_REQUESTS: '1000' },
    stdio: 'ignore',
  });
  await sleep(2000);
  return { id: child.pid, stop: () => execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F']) };
};

export { forward };

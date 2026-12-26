// Uses Sandook for photos and files, with made-up people and pictures.
// Usage: node photos.mjs <app> <work folder> <folder with samples> <folder with playwright-core>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { request as requestHttps } from 'node:https';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SHARED_ALBUM, getImportPath, getLastDue } from '../bridge/bridge.mjs';
import { createClient, createReport, forward, loadModules, openPhotos, people, startSandook, until } from './setup.mjs';

const [app, work, samples, tools] = process.argv.slice(2).map((folder) => path.resolve(folder));
const { step, note, finish } = createReport();
const connected = path.join(work, 'Old photos');
const plain = await readFile(path.join(samples, 'plain.jpg'));
/** The same picture as a different file each time. */
const makePicture = (text) => Buffer.concat([plain, Buffer.from(text)]);
const hash = (content) => createHash('sha256').update(content).digest('hex');

await mkdir(path.join(connected, '1998'), { recursive: true });
await writeFile(path.join(connected, '1998', 'wedding.jpg'), makePicture('wedding'));

let nextcloud;
let immich;
let modules;
let bridge;
let asha;
let ben;
let chitra;
let ashaPhotos;
let benPhotos;
const share = (client, folder, values) => client.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: folder, shareType: 0, permissions: 1, ...values });
const ready = (photos, name) => until(`${name} to be ready`, async () => {
  const found = await photos.find(name);
  return found && (await photos.canSee(found.id)) && found;
});

await step('Sandook starts', async () => {
  ({ nextcloud, immich, bridge } = await startSandook({ app, work, folders: [{ path: connected, readOnly: true }] }));
  modules = await loadModules(app);
  [asha, ben, chitra] = ['asha', 'ben', 'chitra'].map((name) => createClient(nextcloud.url, people[name]));
}, { isEssential: true });

await step('signing in to Nextcloud is enough to see your photos', async () => {
  ashaPhotos = await openPhotos(asha);
  benPhotos = await openPhotos(ben);
  assert.equal((await ashaPhotos.json('GET', '/users/me')).name, 'Asha');
  assert.equal((await benPhotos.json('GET', '/users/me')).name, 'Ben');
  assert.equal((await fetch(`${nextcloud.url}/photos-api/users/me`)).status, 401, 'strangers see nothing');
  for (const [method, route] of [
    ...['/auth/login', '/admin/users', '/libraries', '/api-keys', '/queues', '/shared-links', '/assets/../admin/users', '/assets/%2e%2e/admin/users'].map((address) => ['GET', address]),
    ...[['DELETE', '/assets'], ['POST', '/assets'], ['POST', '/shared-links'], ['PUT', '/folders/x/timeline'], ['PUT', '/albums/x/users'], ['DELETE', '/libraries/x']],
  ]) {
    assert.equal((await ashaPhotos.browser.ask(method, `/photos-api${route}`)).status, 404, `${method} ${route} must go through Nextcloud`);
  }
}, { isEssential: true });

await step('new uploads show up by themselves, also iPhone photos and videos', async () => {
  await asha.makeFolder('/Goa trip');
  for (const [name, sample] of [['iphone.heic', 'iphone.heic'], ['beach.jpg', 'plain.jpg'], ['boat.mp4', 'film.mp4']]) {
    await asha.upload(`/Goa trip/${name}`, await readFile(path.join(samples, sample)));
    const { ms } = await ready(ashaPhotos, name);
    note(`${name} was ready to view after ${(ms / 1000).toFixed(1)} s`);
    assert.ok(ms < 30_000, `${name} took ${ms} ms`);
  }
  assert.equal((await ashaPhotos.getTimeline()).length, 3);
  const { id } = await ashaPhotos.find('boat.mp4');
  await until('the video to play', async () => (await ashaPhotos.browser.ask('GET', `/photos-api/assets/${id}/video/playback`)).ok);
  assert.equal((await benPhotos.getTimeline()).length, 0, 'other people don\'t see them');
  assert.equal(await benPhotos.canSee(id), false);
});

await step('every photo is stored once', async () => {
  const copies = await Promise.all(['upload', 'library'].map((name) => readdir(path.join(immich.mediaLocation, name), { recursive: true }).catch(() => [])));
  assert.deepEqual(copies.flat().filter((name) => /\.(jpg|heic|mp4)$/i.test(name)), []);
});

let album;
let beach;
/** What must stay with a photo wherever it goes. */
const checkBeach = async (what) => {
  await until(what, async () => {
    const now = await ashaPhotos.json('GET', `/assets/${beach.id}`);
    return !now.isTrashed && !now.isOffline && now.isFavorite && now.exifInfo.description === 'Our beach' && (await ashaPhotos.canSee(beach.id));
  });
  const { assetCount } = await ashaPhotos.json('GET', `/albums/${album.id}`);
  assert.equal(assetCount, 1, `${what}: still in the album`);
};

await step('a photo keeps its album, favourite and description when it moves', async () => {
  beach = await ashaPhotos.find('beach.jpg');
  album = await ashaPhotos.json('POST', '/albums', { albumName: 'Best of', assetIds: [beach.id] });
  await ashaPhotos.json('PUT', `/assets/${beach.id}`, { isFavorite: true, description: 'Our beach' });
  await asha.makeFolder('/Sorted');
  await asha.move('/Goa trip/beach.jpg', '/Sorted/renamed beach.jpg');
  const { ms } = await until('the new name', async () => (await ashaPhotos.find('renamed beach.jpg'))?.id === beach.id);
  note(`Immich followed the move after ${ms} ms`);
  await checkBeach('after moving a photo');
  await asha.move('/Sorted', '/Sorted ünïcode');
  await until('the folder', async () => (await ashaPhotos.json('GET', '/folders')).some(({ name, assetCount }) => name === 'Sorted ünïcode' && assetCount === 1));
  await checkBeach('after renaming its folder');
  assert.equal(hash(Buffer.from(await (await ashaPhotos.call('GET', `/assets/${beach.id}/original`)).arrayBuffer())), hash(plain));
});

const countAssets = async () => (await ashaPhotos.json('POST', '/search/metadata', { size: 1000 })).assets.items.length;
const scan = async () => {
  const { accessToken } = await (await fetch(`${immich.connection.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(immich.connection.admin) })).json();
  const headers = { authorization: `Bearer ${accessToken}` };
  const libraries = await (await fetch(`${immich.connection.url}/api/libraries`, { headers })).json();
  const { dataFolder } = nextcloud.connection;
  const allowed = [...['admin', 'asha', 'ben', 'chitra'].map((name) => `${dataFolder}/${name}/files`), forward(connected)];
  for (const { importPaths } of libraries) {
    assert.ok(importPaths.length === 1 && allowed.includes(importPaths[0]), `Immich may look through ${importPaths}`);
  }
  for (const { id, refreshedAt } of libraries) {
    await fetch(`${immich.connection.url}/api/libraries/${id}/scan`, { method: 'POST', headers });
    await until('the scan', async () => (await (await fetch(`${immich.connection.url}/api/libraries/${id}`, { headers })).json()).refreshedAt !== refreshedAt);
  }
};

await step('Immich can never be told to look through a whole drive', async () => {
  for (const folder of ['/', '', 'C:', 'c:', 'C:/', 'files', './files', 'D:/a/../..', '//server', '//']) {
    assert.throws(() => getImportPath(folder), /may not look/, folder);
  }
  assert.equal(getImportPath('D:/Photos'), 'D:/Photos');
  assert.equal(getImportPath('//server/share/Photos'), '//server/share/Photos');
});

await step('Immich\'s own nightly check finds nothing to change', async () => {
  const before = await countAssets();
  await scan();
  await sleep(4000);
  assert.equal(await countAssets(), before);
  await checkBeach('after a full check');
});

await step('deleted photos disappear, and come back with everything', async () => {
  await asha.dav('DELETE', '/Sorted ünïcode/renamed beach.jpg');
  const { ms } = await until('it to disappear', async () => !(await ashaPhotos.getTimeline()).includes(beach.id));
  note(`it was gone after ${ms} ms`);
  await asha.upload('/Sorted ünïcode/renamed beach.jpg', makePicture('another one'));
  const { result: other } = await ready(ashaPhotos, 'renamed beach.jpg');
  assert.notEqual(other.id, beach.id, 'a new file with the old name is another photo');
  assert.equal(other.isFavorite, false);
  await asha.move('/Sorted ünïcode/renamed beach.jpg', '/Sorted ünïcode/other.jpg');
  await asha.restore('renamed beach.jpg');
  await checkBeach('after restoring it');
  await scan();
  await checkBeach('after restoring and a full check');
});

await step('two photos can swap names', async () => {
  const other = await ashaPhotos.find('other.jpg');
  await asha.move('/Sorted ünïcode/renamed beach.jpg', '/Sorted ünïcode/between.jpg');
  await asha.move('/Sorted ünïcode/other.jpg', '/Sorted ünïcode/renamed beach.jpg');
  await asha.move('/Sorted ünïcode/between.jpg', '/Sorted ünïcode/other.jpg');
  await until('the swap', async () => (await ashaPhotos.find('other.jpg'))?.id === beach.id && (await ashaPhotos.find('renamed beach.jpg'))?.id === other.id);
  await checkBeach('after swapping names');
});

let folderId;
let firstShare;
let shared;
await step('sharing a folder tells the other person, who chooses whether it is in their timeline', async () => {
  shared = await ashaPhotos.find('iphone.heic');
  folderId = await asha.getId('/Goa trip');
  firstShare = await share(asha, '/Goa trip', { shareWith: 'ben' });
  const { ms } = await until('Ben to get access', () => benPhotos.canSee(shared.id));
  note(`Ben could see it after ${ms} ms`);
  const notices = await ben.ocs('GET', '/apps/notifications/api/v2/notifications');
  assert.deepEqual(notices.map(({ subject }) => subject), ['Asha shared the folder "Goa trip" with you']);
  assert.deepEqual(await benPhotos.getTimeline(), [], 'not in his timeline until he chooses');
  await benPhotos.setTimeline(folderId, true);
  assert.equal((await benPhotos.getTimeline()).length, 2);
  await benPhotos.setTimeline(folderId, false);
  assert.equal((await benPhotos.getTimeline()).length, 0);
  await benPhotos.setTimeline(folderId, true);
  const { id: notShared } = await ashaPhotos.find('other.jpg');
  assert.equal(await benPhotos.canSee(notShared), false, 'only that folder');
  const privateFolder = await asha.getId('/Sorted ünïcode');
  await assert.rejects(benPhotos.setTimeline(privateFolder, true), /404/, 'only folders he can open');
});

await step('sharing follows photos and folders', async () => {
  await asha.upload('/Goa trip/later.jpg', makePicture('later'));
  const { result: later } = await ready(ashaPhotos, 'later.jpg');
  await until('Ben to see a photo that was added later', () => benPhotos.canSee(later.id));
  await asha.move('/Goa trip/later.jpg', '/Sorted ünïcode/later.jpg');
  const { ms } = await until('Ben to lose a photo that was moved away', async () => !(await benPhotos.canSee(later.id)));
  note(`a photo moved out of the shared folder was hidden after ${ms} ms`);
  await asha.move('/Goa trip', '/Goa 2026');
  await until('the renamed folder', async () => (await benPhotos.canSee(shared.id)) && (await benPhotos.getTimeline()).length === 2);
});

await step('when sharing stops, access stops', async () => {
  await asha.ocs('DELETE', `/apps/files_sharing/api/v1/shares/${firstShare.id}`);
  const { ms } = await until('Ben to lose access', async () => !(await benPhotos.canSee(shared.id)));
  note(`access ended after ${ms} ms`);
  assert.ok(ms < 3000, `${ms} ms`);
  assert.equal((await benPhotos.getTimeline()).length, 0);
  assert.notEqual((await benPhotos.browser.ask('GET', `/photos-api/assets/${shared.id}/original`)).status, 200);
});

await step('sharing with a group works, and ends for someone who leaves the group', async () => {
  await nextcloud.me.ocs('POST', '/cloud/groups', { groupid: 'family' });
  await nextcloud.me.ocs('POST', '/cloud/users/chitra/groups', { groupid: 'family' });
  await share(asha, '/Goa 2026', { shareType: 1, shareWith: 'family' });
  const chitraPhotos = await openPhotos(chitra);
  await until('Chitra to get access', () => chitraPhotos.canSee(shared.id));
  assert.equal(await benPhotos.canSee(shared.id), false);
  await nextcloud.me.ocs('DELETE', '/cloud/users/chitra/groups?groupid=family');
  await until('Chitra to lose access', async () => !(await chitraPhotos.canSee(shared.id)));
});

await step('others can add photos to a shared folder, and a photo can move to someone else', async () => {
  await ben.makeFolder('/Family album');
  await ben.upload('/Family album/first.jpg', makePicture('first'));
  await ready(benPhotos, 'first.jpg');
  await share(ben, '/Family album', { shareWith: 'asha', permissions: 15 });
  await asha.upload('/Family album/from Asha.jpg', makePicture('from Asha'));
  await ready(benPhotos, 'from Asha.jpg');
  const mine = await ashaPhotos.find('later.jpg');
  const own = await ashaPhotos.json('POST', '/albums', { albumName: 'Only mine', assetIds: [mine.id] });
  await asha.move('/Sorted ünïcode/later.jpg', '/Family album/later.jpg');
  const { result: moved } = await ready(benPhotos, 'later.jpg');
  assert.equal(moved.id, mine.id);
  await until('Asha to still see it', () => ashaPhotos.canSee(moved.id));
  assert.equal((await ashaPhotos.json('GET', `/albums/${own.id}`)).assetCount, 0, 'an album can\'t keep access to a photo that now belongs to someone else');
  assert.equal((await asha.list('/Sorted ünïcode')).includes('later.jpg'), false);
});

await step('a connected folder shows only for people who choose it', async () => {
  const [folder] = await nextcloud.engine.call('getFolders');
  assert.equal(await until('it to be read', async () => (await nextcloud.engine.call('getFolders'))[0].files === 1).then(() => true), true);
  await nextcloud.engine.call('setFolderAccess', { id: folder.id, isForEveryone: true });
  await until('it to appear', async () => (await ben.list('/')).includes('Old photos'));
  const id = await ben.getId('/Old photos');
  await benPhotos.setTimeline(id, true);
  const before = (await ashaPhotos.getTimeline()).length;
  const { result: timeline } = await until('it in Ben\'s timeline', async () => {
    const all = await benPhotos.getTimeline();
    return all.length === 4 && all;
  });
  assert.equal((await ashaPhotos.getTimeline()).length, before, 'Asha did not choose it');
  assert.ok(timeline.length > 0);
  await writeFile(path.join(connected, '1998', 'from Explorer.jpg'), makePicture('from Explorer'));
  await until('a photo added in File Explorer', async () => {
    await ben.list('/Old photos/1998');
    return (await benPhotos.getTimeline()).length === 5;
  });
  assert.deepEqual((await readdir(connected, { recursive: true })).toSorted(), ['1998', path.join('1998', 'from Explorer.jpg'), path.join('1998', 'wedding.jpg')], 'nothing was added to the folder');
  await nextcloud.engine.call('setFolderAccess', { id: folder.id, isForEveryone: false });
  await until('it to disappear for Ben', async () => (await benPhotos.getTimeline()).length === 3);
});

await step('nothing is lost while the bridge is off', async () => {
  await bridge.stop();
  await asha.move('/Sorted ünïcode/other.jpg', '/moved while off.jpg');
  await asha.upload('/new while off.jpg', makePicture('while off'));
  await bridge.start();
  await until('the move', async () => (await ashaPhotos.find('moved while off.jpg'))?.id === beach.id);
  await checkBeach('after the bridge was off');
  await ready(ashaPhotos, 'new while off.jpg');
});

await step('300 photos can be added and their folder renamed', async () => {
  const folder = path.join(nextcloud.home, 'data', 'asha', 'files', 'Many');
  await mkdir(folder);
  await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(path.join(folder, `many ${index}.jpg`), makePicture(`many ${index}`))));
  await nextcloud.occ('files:scan', 'asha');
  const list = async () => (await ashaPhotos.json('POST', '/search/metadata', { originalFileName: 'many ', size: 1000 })).assets.items;
  const { ms } = await until('all to be added', async () => (await list()).length === 300, 120);
  note(`300 photos were added after ${(ms / 1000).toFixed(1)} s`);
  const ids = (await list()).map(({ id }) => id).toSorted();
  await asha.move('/Many', '/A lot');
  const { ms: renamed } = await until('all to move', async () => (await list()).every(({ originalPath }) => originalPath.includes('/A lot/')));
  note(`renaming their folder took ${renamed} ms`);
  assert.deepEqual((await list()).map(({ id }) => id).toSorted(), ids);
  const { ms: prepared } = await until('all to have thumbnails', async () => (await Promise.all(ids.map((id) => ashaPhotos.canSee(id)))).every(Boolean), 90);
  note(`all 300 had thumbnails ${(prepared / 1000).toFixed(1)} s later, although their folder was renamed meanwhile`);
});

await step('folders can be renamed and deleted again and again while their photos are being prepared', async () => {
  const folder = path.join(nextcloud.home, 'data', 'asha', 'files', 'Busy');
  await mkdir(folder);
  await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(path.join(folder, `busy ${index}.jpg`), makePicture(`busy ${index}`))));
  await nextcloud.occ('files:scan', 'asha');
  const times = [];
  let name = 'Busy';
  const home = path.join(nextcloud.home, 'data', 'asha', 'files');
  const countBoth = async () => {
    const onDisk = await readdir(path.join(home, name)).catch((error) => error.code);
    const listed = await asha.list(`/${name}`).catch((error) => error.message);
    const pool = new modules.pg.Pool(nextcloud.connection.database);
    const { rows } = await pool.query(`SELECT count(*)::int AS known, count(*) FILTER (WHERE parent = (SELECT fileid FROM oc_filecache AS folder WHERE folder.path = $1 AND folder.storage = cache.storage))::int AS inside FROM oc_filecache AS cache WHERE path LIKE $2`, [`files/${name}`, `files/${name}/%`]);
    await pool.end();
    return `${name}: ${onDisk.length} files on the disk, ${listed.length} listed, ${rows[0].known} known, ${rows[0].inside} of them inside it. First listed: ${String(listed).slice(0, 80)}`;
  };
  note(await countBoth());
  assert.equal((await asha.list(`/${name}`)).length, 200, 'every file is in its folder');
  for (let count = 0; count < 6; count++) {
    await sleep(700);
    const startedAt = Date.now();
    await asha.move(`/${name}`, `/Busy ${count}`);
    times.push(Date.now() - startedAt);
    name = `Busy ${count}`;
    note(await countBoth());
  }
  note(`renaming a folder in use took ${times.join(', ')} ms`);
  assert.deepEqual((await asha.list('/')).filter((other) => other.startsWith('Busy')), [name], 'no half copies');
  assert.equal((await asha.list(`/${name}`)).length, 200);
  const list = async () => (await ashaPhotos.json('POST', '/search/metadata', { originalFileName: 'busy ', size: 1000 })).assets.items;
  await until('all to be there', async () => (await list()).length === 200);
  await asha.dav('DELETE', `/${name}`);
  await until('all to go', async () => (await list()).length === 0);
  await asha.restore(name);
  await until('all to come back with thumbnails', async () => {
    const items = await list();
    return items.length === 200 && (await Promise.all(items.map(({ id }) => ashaPhotos.canSee(id)))).every(Boolean);
  }, 120);
});

const getPlaces = async (photos) => (await photos.json('GET', '/map/markers?withPartners=true')).map(({ id }) => id);

await step('photos from a shared folder are also on the map and in search, for people who chose them', async () => {
  await share(asha, '/Goa 2026', { shareWith: 'ben' });
  await until('access', () => benPhotos.canSee(shared.id));
  assert.ok((await benPhotos.getTimeline()).includes(shared.id), 'his earlier choice is remembered');
  assert.equal((await benPhotos.find('iphone.heic'))?.id, shared.id);
  assert.ok((await getPlaces(ashaPhotos)).includes(shared.id), 'the photo has a place');
  assert.ok((await getPlaces(benPhotos)).includes(shared.id));
  await benPhotos.setTimeline(folderId, false);
  assert.equal(await benPhotos.find('iphone.heic'), undefined);
  assert.ok(!(await getPlaces(benPhotos)).includes(shared.id));
  assert.equal(await benPhotos.canSee(shared.id), true, 'he can still open the folder');
  await benPhotos.setTimeline(folderId, true);
  await asha.dav('DELETE', '/Goa 2026/iphone.heic');
  await until('it to disappear for Ben', async () => !(await benPhotos.canSee(shared.id)));
  const { assets } = await benPhotos.json('POST', '/search/metadata', { size: 1000, withDeleted: true });
  assert.ok(!assets.items.some(({ id }) => id === shared.id), 'deleted photos of others stay private');
  await asha.restore('iphone.heic');
  await until('it to come back', () => benPhotos.canSee(shared.id));
});

await step('a choice for a folder inside a shared folder counts for that folder', async () => {
  await asha.makeFolder('/Goa 2026/Hotel');
  await asha.upload('/Goa 2026/Hotel/room.jpg', makePicture('room'));
  const { result: room } = await ready(ashaPhotos, 'room.jpg');
  await until('Ben to see it', async () => (await benPhotos.getTimeline()).includes(room.id));
  await benPhotos.setTimeline(await asha.getId('/Goa 2026/Hotel'), false);
  const timeline = await benPhotos.getTimeline();
  assert.deepEqual([timeline.includes(room.id), timeline.includes(shared.id)], [false, true]);
});

await step('people can hide their own folders from their own timeline', async () => {
  const id = await asha.getId('/Goa 2026');
  await ashaPhotos.setTimeline(id, false);
  assert.ok(!(await ashaPhotos.getTimeline()).includes(shared.id));
  assert.ok(!(await getPlaces(ashaPhotos)).includes(shared.id));
  assert.equal((await ashaPhotos.find('iphone.heic'))?.id, shared.id, 'she can still search for it');
  assert.ok((await benPhotos.getTimeline()).includes(shared.id), 'Ben decides for himself');
  await ashaPhotos.setTimeline(id, true);
  assert.ok((await ashaPhotos.getTimeline()).includes(shared.id));
});

await step('a single photo can be shared without its folder', async () => {
  const { id } = await ashaPhotos.find('new while off.jpg');
  assert.equal(await benPhotos.canSee(id), false);
  const single = await share(asha, '/new while off.jpg', { shareWith: 'ben' });
  await until('Ben to see it', () => benPhotos.canSee(id));
  const albums = await benPhotos.json('GET', '/albums');
  assert.ok(albums.some(({ description, assetCount }) => description === SHARED_ALBUM && assetCount === 1), JSON.stringify(albums));
  await asha.ocs('DELETE', `/apps/files_sharing/api/v1/shares/${single.id}`);
  await until('Ben to lose it', async () => !(await benPhotos.canSee(id)));
});
const openBrowser = async () => {
  const { chromium } = createRequire(path.join(tools, 'package.json'))('playwright-core');
  const browser = await chromium.launch({ channel: 'msedge' });
  const screens = path.join(work, 'screens');
  await mkdir(screens, { recursive: true });
  /** Someone at a computer. Everything that goes wrong on a page is kept. */
  const signIn = async ({ name, password }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', (error) => problems.push(`error: ${error.message}`));
    page.on('console', (message) => message.type() === 'error' && message.location().url.includes('sandook') && problems.push(`console: ${message.text()}`));
    page.on('response', (response) => response.status() >= 400 && /sandook|photos-api|remote\.php/.test(response.url()) && problems.push(`${response.status()} ${response.request().method()} ${response.url()}`));
    await page.goto(`${nextcloud.url}/login`);
    await page.fill('input[name=user]', name);
    await page.fill('input[name=password]', password);
    await page.click('button[type=submit]');
    await page.waitForURL((url) => !url.pathname.includes('/login'));
    const go = async (hash, wait) => {
      await page.goto(`${nextcloud.url}/apps/sandook/#${hash}`);
      await page.waitForSelector(wait, { timeout: 30_000 });
      await page.waitForFunction(() => !document.querySelector('#sandook .loading') && [...document.querySelectorAll('#sandook .photo img')].filter((image) => image.getBoundingClientRect().top < innerHeight).every((image) => image.complete), undefined, { timeout: 30_000 });
    };
    return { page, problems, go, picture: async (file) => page.screenshot({ path: path.join(screens, `${file}.png`) }), close: () => context.close() };
  };
  /** The sign-in page, as someone who has not signed in sees it. */
  const showSignIn = async (colorScheme) => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, colorScheme });
    await page.goto(`${nextcloud.url}/login`);
    await page.waitForSelector('input[name=user]');
    await page.screenshot({ path: path.join(screens, `sign in ${colorScheme}.png`) });
    await page.close();
  };
  return { signIn, showSignIn, close: () => browser.close() };
};

await step('only photos, videos, documents and music can be uploaded and shared', async () => {
  for (const name of ['notes.txt', 'paper.pdf', 'song.mp3', 'table.xlsx', 'no ending']) {
    await asha.upload(`/${name}`, 'content');
  }
  for (const name of ['virus.exe', 'run.BAT', 'script.ps1', 'photo.jpg.exe', 'page.html', 'link.lnk', 'packed.zip', 'something.xyz']) {
    const { status } = await asha.dav('PUT', `/${name}`, { body: 'content', isAnyStatus: true });
    assert.ok(status >= 400 && status < 500, `uploading ${name}: ${status}`);
    const renamed = await asha.dav('MOVE', '/notes.txt', { headers: { destination: `${nextcloud.url}/remote.php/dav/files/asha/${encodeURIComponent(name)}` }, isAnyStatus: true });
    assert.ok(renamed.status >= 400 && renamed.status < 500, `renaming to ${name}: ${renamed.status}`);
  }
  const target = `${nextcloud.url}/remote.php/dav/files/asha/in-pieces.exe`;
  await asha.request('MKCOL', '/remote.php/dav/uploads/asha/check', { headers: { destination: target }, isAnyStatus: true });
  await asha.request('PUT', '/remote.php/dav/uploads/asha/check/00001', { body: 'content', headers: { destination: target, 'oc-total-length': '7' }, isAnyStatus: true });
  const joined = await asha.request('MOVE', '/remote.php/dav/uploads/asha/check/.file', { headers: { destination: target, 'oc-total-length': '7' }, isAnyStatus: true });
  assert.ok(joined.status >= 400 && joined.status < 500, `uploading in pieces: ${joined.status}`);
  const files = await asha.list('/');
  assert.deepEqual(files.filter((name) => /\.(exe|bat|ps1|html|lnk|zip|xyz)$/i.test(name)), []);
  assert.ok(files.includes('notes.txt') && files.includes('no ending'));

  await writeFile(path.join(connected, 'old program.exe'), 'MZ');
  await until('the program to be seen', async () => (await nextcloud.me.list('/Old photos')).includes('old program.exe'));
  assert.notEqual((await nextcloud.me.dav('GET', '/Old photos/old program.exe', { isAnyStatus: true })).status, 200, 'a program in a connected folder can\'t be opened');
  await assert.rejects(share(nextcloud.me, '/Old photos/old program.exe', { shareWith: 'asha' }), /40[0-9]/);

  const link = await asha.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/Goa 2026', shareType: 3 });
  assert.equal((await fetch(link.url)).status, 200, 'people can share links with anyone');
  await nextcloud.me.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/Old photos', shareType: 3 });

  const boss = await nextcloud.me.openBrowser();
  const setPacked = async (isOn) => assert.equal((await boss.ask('PUT', '/apps/sandook/file-types/archives', { isOn })).status, 200);
  const download = async (person, folder) => {
    const answer = await person.dav('GET', folder, { headers: { accept: 'application/zip' }, isAnyStatus: true });
    return { status: answer.status, content: Buffer.from(await answer.arrayBuffer()).toString('latin1') };
  };
  const whole = await download(nextcloud.me, '/Old photos');
  assert.equal(whole.status, 200);
  assert.ok(whole.content.includes('wedding.jpg') && !whole.content.includes('old program.exe'), 'a folder can be downloaded, without the program');

  await setPacked(true);
  await asha.upload('/packed.zip', 'content');
  await asha.dav('MKCOL', '/Mixed');
  await asha.upload('/Mixed/inside.zip', 'content');
  await asha.upload('/Mixed/inside.txt', 'content');
  await setPacked(false);
  assert.deepEqual((await asha.list('/Mixed')).filter((name) => name.startsWith('inside')).toSorted(), ['inside.txt', 'inside.zip'], 'files that are already there stay visible');
  await asha.dav('MOVE', '/Mixed', { headers: { destination: `${nextcloud.url}/remote.php/dav/files/asha/Mixed%202` } });
  await asha.dav('DELETE', '/Mixed 2');
  const deleted = await readdir(path.join(nextcloud.connection.dataFolder, 'asha', 'files_trashbin', 'files'), { recursive: true });
  assert.ok(deleted.some((name) => name.endsWith('inside.zip')) && deleted.some((name) => name.endsWith('inside.txt')), 'a deleted folder is complete in the trash');  assert.notEqual((await asha.dav('GET', '/packed.zip', { isAnyStatus: true })).status, 200);
  assert.equal((await ashaPhotos.browser.ask('PUT', '/apps/sandook/file-types/archives', { isOn: true })).status, 403, 'only the admin decides');
});

await step('there is room for one admin and five others', async () => {
  const add = (userid) => nextcloud.me.ocs('POST', '/cloud/users', { userid, password: 'Purple-Window-63-Basket' });
  await add('dev');
  await add('esha');
  await assert.rejects(add('farid'), /one admin and five other people/);
  await assert.rejects(nextcloud.occ('group:adduser', 'admin', 'asha'), /one admin/);
  await nextcloud.me.ocs('DELETE', '/cloud/users/esha');
  await add('farid');
});

await step('new photos don\'t wait for bulk work', async () => {
  const boss = await nextcloud.me.openBrowser();
  const askAdmin = async (body) => {
    const answer = await boss.ask('POST', '/apps/sandook/admin', body);
    assert.equal(answer.status, 200, JSON.stringify(body));
    return answer.json();
  };
  const getWaiting = async () => (await askAdmin({ action: 'read' })).queues.find(({ name }) => name === 'thumbnailGeneration').statistics;
  await askAdmin({ action: 'start', queue: 'thumbnailGeneration', isForced: true });
  await until('the bulk work', async () => (await getWaiting()).waiting > 150);
  const startedAt = Date.now();
  await asha.upload('/urgent.jpg', makePicture('urgent'));
  const stages = [`uploaded ${Date.now() - startedAt}`];
  const pool = new modules.pg.Pool(immich.connection.database);
  const passed = new Set();
  const { ms } = await until('the new photo', async () => {
    const { rows } = await pool.query(`SELECT asset.id, asset.thumbhash IS NOT NULL AS "hasThumbnail", status."metadataExtractedAt" IS NOT NULL AS "hasDetails" FROM asset LEFT JOIN asset_job_status AS status ON status."assetId" = asset.id WHERE asset."originalFileName" = 'urgent.jpg'`);
    for (const [name, isPassed] of [['known', rows.length > 0], ['details', rows[0]?.hasDetails], ['thumbnail', rows[0]?.hasThumbnail]]) {
      if (isPassed && !passed.has(name)) {
        passed.add(name);
        const { queues } = await askAdmin({ action: 'read' });
        stages.push(`${name} ${Date.now() - startedAt} (${queues.map(({ name: queue, statistics }) => `${queue} ${statistics.active}+${statistics.waiting}`).join(', ')})`);
      }
    }
    return passed.has('thumbnail');
  });
  await pool.end();
  note(`stages in ms: ${stages.join(' | ')}`);
  const { waiting } = await getWaiting();
  note(`a new photo was ready after ${(ms / 1000).toFixed(1)} s, with ${waiting} others still waiting`);
  assert.ok(waiting > 50, `${waiting} waiting`);
  assert.ok(ms < 10_000, `${ms} ms`);
  await until('the bulk work to finish', async () => (await getWaiting()).waiting === 0, 180);

  const at = (day, time) => new Date(`2026-12-${day}T${time}:00`);
  assert.deepEqual(getLastDue('daily', '03:00', at(26, '04:00')), at(26, '03:00'));
  assert.deepEqual(getLastDue('daily', '03:00', at(26, '02:00')), at(25, '03:00'));
  assert.deepEqual(getLastDue('weekly-6', '03:00', at(26, '04:00')), at(26, '03:00'));
  assert.deepEqual(getLastDue('weekly-0', '03:00', at(26, '04:00')), at(20, '03:00'));
  assert.deepEqual(getLastDue('monthly', '03:00', at(26, '04:00')), at('01', '03:00'));
  assert.equal(getLastDue('off', '03:00', at(26, '04:00')), undefined);

  assert.equal((await boss.ask('POST', '/apps/sandook/admin', { action: 'schedule', schedule: { id: 'thumbnails-all', repeat: 'daily', at: '03:00' } })).status, 403, 'redoing everything can\'t be scheduled');
  // Nothing is missing now, so the queue is paused: the job that looks for missing ones then stays where it can be seen.
  const getQueued = async () => {
    const { waiting, paused = 0 } = await getWaiting();
    return waiting + paused;
  };
  await askAdmin({ action: 'pause', queue: 'thumbnailGeneration' });
  assert.equal(await getQueued(), 0);
  const soon = new Date(Date.now() + 60_000);
  await askAdmin({ action: 'schedule', schedule: { id: 'thumbnails-missing', repeat: 'daily', at: `${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}` } });
  await until('the scheduled work to start by itself', async () => (await getQueued()) > 0, 100);
  await askAdmin({ action: 'schedule', schedule: { id: 'thumbnails-missing', repeat: 'daily', at: '03:15' } });
  await askAdmin({ action: 'resume', queue: 'thumbnailGeneration' });
  await until('it to finish', async () => (await getQueued()) === 0, 180);
});

await step('memories hold what is in the timeline, also from shared folders', async () => {
  const lastYear = new Date();
  lastYear.setFullYear(lastYear.getFullYear() - 1);
  await asha.dav('PUT', '/Goa 2026/a year ago.jpg', { body: makePicture('a year ago'), headers: { 'x-oc-mtime': String(Math.floor(lastYear.valueOf() / 1000)) } });
  const { result: memory } = await ready(ashaPhotos, 'a year ago.jpg');
  await until('Ben to see it', () => benPhotos.canSee(memory.id));
  const browser = await openBrowser();
  try {
    const { page, go, picture } = await browser.signIn(people.ben);
    await go('', '.photo');
    await page.waitForSelector('.memories button');
    assert.match(await page.textContent('.memories button'), /1 year ago/);
    await sleep(1000);
    await picture('memories');
    await benPhotos.setTimeline(folderId, false);
    await go('albums', '.head');
    await go('', '.photo');
    await sleep(2000);
    assert.equal(await page.locator('.memories button').count(), 0, 'not in his timeline, so not in his memories');
    await benPhotos.setTimeline(folderId, true);
  } finally {
    await browser.close();
  }
});

await step('the photo pages work in a browser', async () => {
  const browser = await openBrowser();
  try {
    const { page, problems, go, picture } = await browser.signIn(people.asha);
    assert.match(page.url(), /\/apps\/sandook/, 'it opens with the timeline');
    await go('', '.photo');
    await sleep(1500);
    await picture('timeline');
    const { length } = await page.$$('.photo');
    assert.ok(length > 10, `${length} photos`);

    await page.click('.photo .pick', { force: true });
    await page.click('text="Add to album"');
    await page.selectOption('.sandook-dialog select', '');
    await page.fill('.sandook-dialog input', 'From the browser');
    await page.click('.sandook-dialog button.main');
    await page.waitForSelector('.sandook-message');
    await go('albums', '.covers a');
    await page.waitForSelector('text="From the browser"');
    await picture('albums');
    await page.click('text="From the browser"');
    await page.waitForSelector('.photo');

    await go('', '.photo');
    await page.click('.photo .open');
    await page.waitForSelector('.sandook-viewer .about h2');
    await page.waitForFunction(() => document.querySelector('.sandook-viewer .stage img, .sandook-viewer .stage video')?.getBoundingClientRect().height > 100);
    await picture('viewer');
    await page.click('text="Next"');
    await page.waitForSelector('.sandook-viewer .about h2');
    const showsAnother = async (key) => {
      const before = await page.getAttribute('.sandook-viewer .download', 'href');
      await page.keyboard.press(key);
      await page.waitForFunction((old) => document.querySelector('.sandook-viewer .download').getAttribute('href') !== old, before, { timeout: 5000 });
    };
    await showsAnother('ArrowRight');
    await showsAnother('ArrowLeft');
    await page.click('.sandook-viewer >> text="Delete"');
    await page.waitForSelector('.sandook-dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sandook-dialog', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('.sandook-viewer').count(), 1, 'Escape only closes the question');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sandook-viewer', { state: 'detached', timeout: 5000 });
    await go('map', '.streets canvas, .map > canvas');
    note((await page.locator('.streets').count()) > 0 ? 'the street map is shown' : 'the simple map is shown');
    assert.equal(await page.locator('.streets').count(), 1, 'the street map should be shown');
    await sleep(4000);
    await page.waitForSelector('.found .photo');
    await picture('map');
    await go('videos', '.photo .length');
    await go('favourites', '.photo');
    await go('people', '.empty');
    await go('search-Goa', '.sheet-search');
    await go('search-iphone', '.photo');

    await go('folders', '.folders li');
    await picture('folders');
    const row = page.locator('.folders li', { hasText: 'Goa 2026' });
    assert.equal(await row.locator('input').isChecked(), true);
    await row.locator('input').uncheck();
    await until('the choice', async () => !(await ashaPhotos.getTimeline()).includes(shared.id));
    await row.locator('input').check();
    await until('the choice', async () => (await ashaPhotos.getTimeline()).includes(shared.id));
    assert.equal(await page.locator('a[href="#tasks"]').count(), 0, 'only admins see the background tasks');
    assert.equal((await ashaPhotos.browser.ask('POST', '/apps/sandook/admin', { action: 'read' })).status, 403);

    await asha.upload('/delete me.jpg', makePicture('delete me'));
    const { result: gone } = await ready(ashaPhotos, 'delete me.jpg');
    await go('search-delete me', '.photo');
    await page.click('.photo .open');
    await page.click('.sandook-viewer >> text="Delete"');
    await page.click('.sandook-dialog button.main');
    await until('it to be deleted', async () => !(await ashaPhotos.getTimeline()).includes(gone.id), 15).catch(async (error) => {
      await picture('delete-failed');
      throw new Error(`${error.message}. Problems: ${problems.join(' | ')}. Message: ${await page.locator('.sandook-message').allTextContents()}`);
    });
    assert.ok(!(await asha.list('/')).includes('delete me.jpg'));
    await page.waitForFunction(() => document.querySelector('.head p').textContent.startsWith('0 '));
    assert.deepEqual(problems.filter((problem) => !/smart/.test(problem)), []);
  } finally {
    await browser.close();
  }
});

await step('the look is Sandook\'s own, in light and dark', async () => {
  const browser = await openBrowser();
  try {
    const { page, go, picture } = await browser.signIn(people.asha);
    for (const colorScheme of ['light', 'dark']) {
      await browser.showSignIn(colorScheme);
      await page.emulateMedia({ colorScheme });
      await go('', '.photo');
      await sleep(1500);
      await picture(`timeline ${colorScheme}`);
      await page.goto(`${nextcloud.url}/apps/files/`);
      await page.waitForSelector('#content-vue .app-content');
      await sleep(2000);
      await picture(`files ${colorScheme}`);
    }
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#content-vue')).backgroundColor), 'rgb(19, 19, 20)', 'the dark canvas is used on Files');
  } finally {
    await browser.close();
  }
});

await step('the admin controls the background tasks in a browser', async () => {
  const browser = await openBrowser();
  try {
    const { page, problems, go, picture } = await browser.signIn({ name: 'admin', password: nextcloud.adminPassword });
    await go('tasks', '.job');
    await picture('tasks');
    const job = page.locator('.job', { hasText: 'Make thumbnails' });
    await job.locator('text="Pause"').or(job.locator('text="Only missing"')).first().waitFor();
    await page.click('text="Pause everything"');
    await page.waitForSelector('text="Resume everything"');
    await asha.upload('/while paused.jpg', makePicture('while paused'));
    await sleep(4000);
    assert.equal(await ashaPhotos.find('while paused.jpg'), undefined, 'nothing is done while paused');
    await page.click('text="Resume everything"');
    await ready(ashaPhotos, 'while paused.jpg');
    await go('settings', '.types input');
    await picture('settings');
    assert.equal(await page.locator('.types input').count(), 5);
    const boss = await nextcloud.me.openBrowser();
    const line = page.locator('.settings .line');
    await line.locator('select').selectOption('weekly-6');
    await line.locator('input').fill('04:30');
    await line.locator('input').dispatchEvent('change');
    await page.waitForSelector('.sandook-message');
    const upkeep = ['folders-check', 'thumbnails-missing', 'videos-missing', 'details-missing'];
    await until('every part of the upkeep to follow the one choice', async () => {
      const { schedules } = await (await boss.ask('POST', '/apps/sandook/admin', { action: 'schedules' })).json();
      const saved = upkeep.map((id) => schedules.find((other) => other.id === id));
      return saved.map(({ repeat, at }) => `${repeat} ${at}`).join() === 'weekly-6 04:30,weekly-6 04:45,weekly-6 05:00,weekly-6 05:15';
    });
    await go('tasks', '.job');
    await go('settings', '.types input');
    assert.deepEqual([await line.locator('select').inputValue(), await line.locator('input').inputValue()], ['weekly-6', '04:30'], 'it was saved');
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
  }
});
await step('turning off an account or signing out closes the photos too', async () => {
  const { id } = await ashaPhotos.find('new while off.jpg');
  const second = await openPhotos(asha);
  const kept = second.browser.cookies.get('immich_access_token');
  await second.browser.ask('GET', `/logout?requesttoken=${encodeURIComponent(second.browser.token)}`);
  const withOldCookie = await fetch(`${nextcloud.url}/photos-api/assets/${id}/thumbnail`, { headers: { cookie: `immich_access_token=${kept}` } });
  assert.equal(withOldCookie.status, 401, 'the old sign-in no longer works');
  assert.equal(await ashaPhotos.canSee(id), true, 'her other browser stays signed in');
  await nextcloud.me.ocs('PUT', '/cloud/users/asha/disable');
  const { ms } = await until('the photos to close', async () => !(await ashaPhotos.canSee(id)), 15);
  note(`a disabled account lost its photos after ${ms} ms`);
});

await step('Nextcloud\'s own list of files is sound', async () => {
  const pool = new modules.pg.Pool(nextcloud.connection.database);
  const { rows } = await pool.query(`
    SELECT cache.path FROM oc_filecache AS cache LEFT JOIN oc_filecache AS folder ON folder.fileid = cache.parent
    WHERE cache.path <> '' AND (folder.fileid IS NULL OR folder.storage <> cache.storage OR folder.path <> coalesce(substring(cache.path from '^(.*)/[^/]*$'), ''))`);
  await pool.end();
  assert.deepEqual(rows.map(({ path: file }) => file), [], 'every file and folder is inside the right folder');
});

await step('the originals are untouched', async () => {
  assert.equal(hash(await readFile(path.join(nextcloud.home, 'data', 'asha', 'files', 'moved while off.jpg'))), hash(plain));
  const log = await readFile(path.join(nextcloud.home, 'system', 'logs', 'site.log'), 'utf8').catch(() => '');
  const seen = new Map();
  for (const line of log.split('\n').filter(Boolean)) {
    const { level, app, message, exception } = JSON.parse(line);
    const key = `${level >= 3 ? 'error' : 'warning'} ${app}: ${String(message).slice(0, 200)}${exception ? ` [${exception.Exception} ${exception.File}:${exception.Line}]` : ''}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, times] of seen) {
    note(`${times}x ${key}`);
  }
});

await step('a connected folder is found again when its drive has another letter', async () => {
  const drive = path.join(work, 'Drive');
  await mkdir(path.join(drive, 'Trips'), { recursive: true });
  await writeFile(path.join(drive, 'Trips', 'mountain.jpg'), makePicture('mountain'));
  const setLetter = (...args) => execFileSync('subst', args);
  setLetter('X:', drive);
  await nextcloud.engine.call('addFolder', { path: 'X:\\Trips', readOnly: true, isForEveryone: true });
  await until('it to appear', async () => (await ben.list('/')).includes('Trips'));
  const folder = await ben.getId('/Trips');
  await benPhotos.setTimeline(folder, true);
  const { result: photo } = await ready(benPhotos, 'mountain.jpg');
  const mine = await benPhotos.json('POST', '/albums', { albumName: 'Mountains', assetIds: [photo.id] });
  await nextcloud.engine.call('stop');
  setLetter('X:', '/D');
  setLetter('Y:', drive);
  await nextcloud.engine.call('start');
  assert.ok((await nextcloud.engine.call('getFolders')).some((other) => other.path === 'Y:\\Trips'), 'it is known at its new place');
  benPhotos = await openPhotos(ben);
  assert.equal(await ben.getId('/Trips'), folder, 'Nextcloud sees the same folder');
  assert.equal(hash(await ben.download('/Trips/mountain.jpg')), hash(makePicture('mountain')));
  await until('the photo at its new place', async () => (await benPhotos.json('GET', `/assets/${photo.id}`)).originalPath.startsWith('Y:/'));
  assert.equal(await benPhotos.canSee(photo.id), true);
  assert.equal((await benPhotos.json('GET', `/albums/${mine.id}`)).assetCount, 1, 'it is still in the album');
  assert.ok((await benPhotos.getTimeline()).includes(photo.id), 'the timeline choice is kept');
  assert.equal(hash(Buffer.from(await (await benPhotos.call('GET', `/assets/${photo.id}/original`)).arrayBuffer())), hash(makePicture('mountain')));
});

await step('photos of others can be in your own album, for as long as you may see them', async () => {
  await nextcloud.me.ocs('PUT', '/cloud/users/asha/enable');
  ashaPhotos = await openPhotos(asha);
  await asha.makeFolder('/For Ben');
  await asha.upload('/For Ben/boat trip.jpg', makePicture('boat trip'));
  await asha.upload('/one for Ben.jpg', makePicture('one for Ben'));
  await ready(ashaPhotos, 'one for Ben.jpg');
  await ready(ashaPhotos, 'boat trip.jpg');
  const folder = await share(asha, '/For Ben', { shareWith: 'ben' });
  const single = await share(asha, '/one for Ben.jpg', { shareWith: 'ben' });
  const idOf = async (name) => (await ashaPhotos.find(name)).id;
  const [inFolder, alone] = [await idOf('boat trip.jpg'), await idOf('one for Ben.jpg')];
  await until('Ben to see both', async () => (await benPhotos.canSee(inFolder)) && (await benPhotos.canSee(alone)));
  const { id } = await benPhotos.json('POST', '/albums', { albumName: 'From Asha', assetIds: [inFolder, alone] });
  const count = async () => (await benPhotos.json('GET', `/albums/${id}`)).assetCount;
  assert.equal(await count(), 2);
  await asha.move('/For Ben', '/For Ben and others');
  await until('the photo to move', async () => (await ashaPhotos.json('GET', `/assets/${inFolder}`)).originalPath.includes('/For Ben and others/'));
  await sleep(8000);
  assert.equal(await count(), 2, 'renaming the folder changes nothing');
  await asha.ocs('DELETE', `/apps/files_sharing/api/v1/shares/${single.id}`);
  await until('the single photo to leave', async () => (await count()) === 1 && !(await benPhotos.canSee(alone)));
  await asha.ocs('DELETE', `/apps/files_sharing/api/v1/shares/${folder.id}`);
  await until('the other to leave', async () => (await count()) === 0 && !(await benPhotos.canSee(inFolder)));
});

await step('a whole drive can be connected', async () => {
  const drive = path.join(work, 'Whole drive');
  await mkdir(path.join(drive, 'Summer'), { recursive: true });
  await writeFile(path.join(drive, 'top.jpg'), makePicture('top'));
  await writeFile(path.join(drive, 'Summer', 'lake.jpg'), makePicture('lake'));
  execFileSync('subst', ['W:', drive]);
  await nextcloud.engine.call('addFolder', { path: 'W:\\', readOnly: true, isForEveryone: true });
  await until('it to appear', async () => (await ben.list('/')).includes('Drive W'));
  const { result: id, ms } = await until('it to open', () => ben.getId('/Drive W'));
  note(`it could be opened after ${ms} ms`);
  await benPhotos.setTimeline(id, true);
  await ready(benPhotos, 'lake.jpg');
  const { result: photo } = await ready(benPhotos, 'top.jpg');
  assert.ok((await benPhotos.getTimeline()).includes(photo.id));
  assert.ok((await benPhotos.json('GET', '/folders')).some(({ name }) => name === 'Summer'));
});

await step('pages do not show the name of what Sandook is built on', async () => {
  const link = await asha.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/For Ben and others', shareType: 3 });
  const browser = await openBrowser();
  const found = [];
  try {
    const { page } = await browser.signIn({ name: 'admin', password: nextcloud.adminPassword });
    const look = async (address) => {
      await page.goto(new URL(address, nextcloud.url).href);
      await sleep(4000);
      // The sentence that says where the code comes from, and under which licence, stays.
      await page.addStyleTag({ content: '.development-notice { display: none !important; }' });
      const text = `${await page.title()}\n${await page.evaluate(() => document.body.innerText)}`;
      found.push(...text.split('\n').filter((line) => /nextcloud/i.test(line)).map((line) => `${address}: ${line.trim()}`));
    };
    for (const address of ['/apps/files/', '/settings/user', '/settings/user/security', '/settings/user/notifications', '/settings/user/language-locale', '/settings/user/theming', '/settings/admin/sharing', '/settings/users', '/apps/spreed/', '/apps/notes/']) {
      await look(address);
    }
    await page.context().clearCookies();
    for (const address of ['/login', link.url]) {
      await look(address);
    }
  } finally {
    await browser.close();
  }
  for (const line of found) {
    note(line);
  }
  assert.deepEqual(found, []);
});

await step('settings a home does not need are gone', async () => {
  for (const [address, to] of [
    ['/settings/admin', '/settings/admin/sharing'],
    ['/index.php/settings/admin/overview', '/settings/admin/sharing'],
    ['/settings/admin/externalstorages', '/settings/admin/sharing'],
    ['/settings/admin/talk', '/settings/admin/sharing'],
    ['/settings/user/workflow', '/settings/user'],
    ['/settings/user/availability', '/settings/user'],
  ]) {
    const answer = await nextcloud.me.request('GET', address, { isAnyStatus: true });
    assert.equal(answer.headers.get('location'), to, address);
  }
  const { ask } = await nextcloud.me.openBrowser();
  for (const address of ['/settings/user', '/settings/user/language-locale', '/settings/user/security', '/settings/user/notifications', '/settings/user/theming', '/settings/admin/sharing', '/settings/users']) {
    const answer = await ask('GET', address);
    assert.equal(answer.status, 200, address);
    assert.match(await answer.text(), /data-requesttoken/, address);
  }
  assert.doesNotMatch(await (await fetch(`${nextcloud.url}/login`)).text(), /lost-password"/);
});

await step('it leaves maintenance mode when it starts', async () => {
  await nextcloud.occ('maintenance:mode', '--on');
  await nextcloud.engine.call('restart');
  assert.equal((await nextcloud.me.dav('PROPFIND', '/', { headers: { depth: '0' }, isAnyStatus: true })).status, 207);
});

/** Asks over HTTPS and says which certificate answered. */
const askSecurely = (url, { servername, headers, ...options } = {}) =>
  new Promise((resolve, reject) => {
    const asked = requestHttps(url, { rejectUnauthorized: false, agent: false, ...(servername && { servername }), headers: { ...(servername && { host: servername }), ...headers }, ...options }, async (answer) => {
      const { subjectaltname } = answer.socket.getPeerCertificate();
      resolve({ status: answer.statusCode, names: subjectaltname, cookies: answer.headers['set-cookie'] ?? [], text: Buffer.concat(await answer.toArray()).toString() });
    });
    asked.on('error', reject).end();
  });

await step('the connection can be secured with a certificate made here', async () => {
  const { engine, url: base } = nextcloud;
  await engine.call('setHttps', { mode: 'own' });
  assert.equal((await engine.call('load')).state.phase, 'ready');
  const addresses = await engine.call('getAddresses');
  assert.ok(addresses.length > 0);
  for (const { url } of addresses) {
    assert.match(url, /^https:/);
    const { status, names, text } = await askSecurely(`${url}/login`);
    assert.equal(status, 200, url);
    assert.ok(names.includes(new URL(url).hostname), names);
    assert.doesNotMatch(text, /(?:src|href)="http:/);
    assert.equal((await askSecurely(`${url}/photos-api/users/me`)).status, 401, 'photos are reached the same way');
    const plain = await fetch(`http://${new URL(url).hostname}:${new URL(base).port}/status.php`, { redirect: 'manual' });
    assert.equal(plain.status, 307);
    assert.equal(plain.headers.get('location'), `${url}/status.php`);
  }
  // Signing in to the photos sets a cookie the browser only sends back securely.
  const authorization = `Basic ${Buffer.from(`${people.ben.name}:${people.ben.password}`).toString('base64')}`;
  const opened = await askSecurely(`${addresses[0].url}/apps/sandook/session`, { method: 'POST', headers: { authorization, 'ocs-apirequest': 'true' } });
  assert.equal(opened.status, 200);
  assert.match(opened.cookies.find((cookie) => cookie.startsWith('immich_access_token=')), /;\s*secure/i);
  assert.equal((await fetch(`${base}/login`)).status, 200, 'this PC itself needs no certificate');
  const { mode, expiresAt } = await engine.call('getHttps');
  assert.equal(mode, 'own');
  assert.ok(expiresAt > Date.now() + 700 * 86_400_000 && expiresAt < Date.now() + 825 * 86_400_000);
});

await step('the connection can be secured with a bought certificate', async () => {
  const { engine, php } = nextcloud;
  const folder = path.join(work, 'From the seller');
  await mkdir(folder, { recursive: true });
  const [mine, other] = [await php.makeCertificate(['cloud.example.com', 'www.cloud.example.com']), await php.makeCertificate(['other.example.com'])];
  const files = { certificate: path.join(folder, 'cloud_example_com.crt'), key: path.join(folder, 'private.key'), wrong: path.join(folder, 'other.key'), pfx: path.join(folder, 'cloud.pfx') };
  await writeFile(files.certificate, mine.certificate);
  await writeFile(files.key, mine.key);
  await writeFile(files.wrong, other.key);
  await writeFile(files.pfx, 'x');
  await assert.rejects(engine.call('setHttps', { mode: 'bought', files: [files.certificate] }), /private key is missing/);
  await assert.rejects(engine.call('setHttps', { mode: 'bought', files: [files.key] }), /has a certificate/);
  await assert.rejects(engine.call('setHttps', { mode: 'bought', files: [files.certificate, files.wrong] }), /do not belong together/);
  await assert.rejects(engine.call('setHttps', { mode: 'bought', files: [files.pfx] }), /pfx/);
  assert.equal((await engine.call('getHttps')).mode, 'own', 'a wrong file changes nothing');
  await engine.call('setHttps', { mode: 'bought', files: [files.key, files.certificate] });
  const [{ url }] = await engine.call('getAddresses');
  assert.equal(new URL(url).hostname, 'cloud.example.com');
  const secure = `https://127.0.0.1:${new URL(url).port || 443}/login`;
  const { status, names } = await askSecurely(secure, { servername: 'cloud.example.com' });
  assert.equal(status, 200, 'Sandook knows the name in the certificate');
  assert.match(names, /cloud\.example\.com/);
  await engine.call('setHttps', { mode: 'off' });
  assert.match((await engine.call('getAddresses'))[0].url, /^http:/);
  await assert.rejects(askSecurely(secure));
});

await step('everything is still there after a restart', async () => {
  const before = beach.id;
  await nextcloud.engine.call('restart');
  ashaPhotos = await openPhotos(asha);
  assert.equal((await ashaPhotos.find('moved while off.jpg'))?.id, before);
  await checkBeach('after a restart');
  await asha.upload('/after the restart.jpg', makePicture('after the restart'));
  await ready(ashaPhotos, 'after the restart.jpg');
});

await nextcloud?.engine.quit();
process.exit(finish());

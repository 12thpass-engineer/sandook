// Checks that Nextcloud and Immich can work as one app for photos. Uses made-up people and pictures.
// Usage: node photos.mjs <Nextcloud app> <Immich app> <work folder> <folder with samples> <folder with playwright-core>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { getImportPath } from '../bridge/bridge.mjs';
import { createBridge, createClient, createReport, forward, loadModules, openPhotos, people, startImmich, startNextcloud, until } from './setup.mjs';

const [nextcloudApp, immichApp, work, samples, tools] = process.argv.slice(2).map((folder) => path.resolve(folder));
const { step, note, gap, finish } = createReport();
const connected = path.join(work, 'Old photos');
const plain = await readFile(path.join(samples, 'plain.jpg'));
/** The same picture as a different file each time. */
const picture = (text) => Buffer.concat([plain, Buffer.from(text)]);
const hash = (content) => createHash('sha256').update(content).digest('hex');

await mkdir(path.join(connected, '1998'), { recursive: true });
await writeFile(path.join(connected, '1998', 'wedding.jpg'), picture('wedding'));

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

await step('both apps start, and the bridge joins them', async () => {
  [nextcloud, immich] = await Promise.all([
    startNextcloud({ app: nextcloudApp, work, folders: [{ path: connected, readOnly: true }] }),
    startImmich({ app: immichApp, work }),
  ]);
  modules = await loadModules(immichApp);
  bridge = await createBridge({ modules, nextcloud, immich });
  [asha, ben, chitra] = ['asha', 'ben', 'chitra'].map((name) => createClient(nextcloud.url, people[name]));
}, { isEssential: true });

await step('signing in to Nextcloud is enough to see your photos', async () => {
  ashaPhotos = await openPhotos(asha);
  benPhotos = await openPhotos(ben);
  assert.equal((await ashaPhotos.json('GET', '/users/me')).name, 'Asha');
  assert.equal((await benPhotos.json('GET', '/users/me')).name, 'Ben');
  assert.equal((await fetch(`${nextcloud.url}/photos-api/users/me`)).status, 401, 'strangers see nothing');
  for (const route of ['/auth/login', '/admin/users', '/libraries', '/api-keys', '/queues']) {
    assert.equal((await ashaPhotos.browser.ask('GET', `/photos-api${route}`)).status, 404, route);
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
  await asha.upload('/Sorted ünïcode/renamed beach.jpg', picture('another one'));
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
  await asha.upload('/Goa trip/later.jpg', picture('later'));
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
  await ben.upload('/Family album/first.jpg', picture('first'));
  await ready(benPhotos, 'first.jpg');
  await share(ben, '/Family album', { shareWith: 'asha', permissions: 15 });
  await asha.upload('/Family album/from Asha.jpg', picture('from Asha'));
  await ready(benPhotos, 'from Asha.jpg');
  await asha.move('/Sorted ünïcode/later.jpg', '/Family album/later.jpg');
  const { result: moved } = await ready(benPhotos, 'later.jpg');
  await until('Asha to still see it', () => ashaPhotos.canSee(moved.id));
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
  await writeFile(path.join(connected, '1998', 'from Explorer.jpg'), picture('from Explorer'));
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
  await asha.upload('/new while off.jpg', picture('while off'));
  bridge = await createBridge({ modules, nextcloud, immich });
  await until('the move', async () => (await ashaPhotos.find('moved while off.jpg'))?.id === beach.id);
  await checkBeach('after the bridge was off');
  await ready(ashaPhotos, 'new while off.jpg');
});

await step('300 photos can be added and their folder renamed', async () => {
  const folder = path.join(nextcloud.home, 'data', 'asha', 'files', 'Many');
  await mkdir(folder);
  await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(path.join(folder, `many ${index}.jpg`), picture(`many ${index}`))));
  await nextcloud.occ('files:scan', 'asha');
  const list = async () => (await ashaPhotos.json('POST', '/search/metadata', { originalFileName: 'many ', size: 1000 })).assets.items;
  const { ms } = await until('all to be added', async () => (await list()).length === 300, 120);
  note(`300 photos were added after ${(ms / 1000).toFixed(1)} s`);
  const ids = (await list()).map(({ id }) => id).toSorted();
  await asha.move('/Many', '/A lot');
  const { ms: renamed } = await until('all to move', async () => (await list()).every(({ originalPath }) => originalPath.includes('/A lot/')));
  note(`renaming their folder took ${renamed} ms`);
  assert.deepEqual((await list()).map(({ id }) => id).toSorted(), ids);
});

await step('what a shared photo is still missing in Immich', async () => {
  await share(asha, '/Goa 2026', { shareWith: 'ben' });
  await until('access', () => benPhotos.canSee(shared.id));
  assert.equal((await benPhotos.getTimeline()).length, 5, 'his earlier choice is remembered');
  if (!(await benPhotos.find('iphone.heic'))) {
    gap('Search doesn\'t find photos in folders others shared with you, even when they are in your timeline.');
  }
  const places = async (photos) => (await photos.json('GET', '/map/markers?withPartners=true')).map(({ id }) => id);
  note(`photos on the map: ${(await places(ashaPhotos)).length} for Asha, ${(await places(benPhotos)).length} for Ben`);
  if ((await places(ashaPhotos)).includes(shared.id) && !(await places(benPhotos)).includes(shared.id)) {
    gap('The map doesn\'t show photos in folders others shared with you.');
  }
  const { id } = await ashaPhotos.find('new while off.jpg');
  await share(asha, '/new while off.jpg', { shareWith: 'ben' });
  await sleep(2000);
  if (!(await benPhotos.canSee(id))) {
    gap('A single photo shared without its folder is only visible under Files, not on the photo pages.');
  }
  await asha.upload('/Goa 2026/hide me.jpg', picture('hide me'));
  await ready(ashaPhotos, 'hide me.jpg');
  await ashaPhotos.setTimeline(await asha.getId('/Goa 2026'), false);
  await sleep(1000);
  if ((await ashaPhotos.getTimeline()).includes((await ashaPhotos.find('hide me.jpg')).id)) {
    gap('You can\'t hide your own folders from your own timeline yet.');
  }
});

await step('the timeline page works in a browser', async () => {
  const { chromium } = createRequire(path.join(tools, 'package.json'))('playwright-core');
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    await page.goto(`${nextcloud.url}/login`);
    await page.fill('input[name=user]', people.ben.name);
    await page.fill('input[name=password]', people.ben.password);
    await page.click('button[type=submit]');
    await page.waitForURL((url) => !url.pathname.includes('/login'));
    await page.goto(`${nextcloud.url}/apps/sandook/`);
    await page.waitForFunction(() => /photo/.test(document.querySelector('#sandook-state')?.textContent) && !/Loading|not/.test(document.querySelector('#sandook-state').textContent), undefined, { timeout: 60_000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#sandook-days img')].every((image) => image.complete && image.naturalWidth > 0), undefined, { timeout: 60_000 });
    await page.keyboard.press('Escape');
    await sleep(1500);
    await mkdir(path.join(work, 'screens'), { recursive: true });
    await page.screenshot({ path: path.join(work, 'screens', 'timeline.png') });
    note(await page.textContent('#sandook-state'));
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

await step('the originals are untouched', async () => {
  assert.equal(hash(await readFile(path.join(nextcloud.home, 'data', 'asha', 'files', 'moved while off.jpg'))), hash(plain));
  const log = await readFile(path.join(nextcloud.home, 'system', 'logs', 'nextcloud.log'), 'utf8').catch(() => '');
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

await cp(path.join(immich?.mediaLocation ?? work, 'system', 'logs', 'server.log'), path.join(work, 'immich-server.log')).catch(() => {});
await bridge?.stop();
await Promise.all([nextcloud?.engine.quit(), immich?.engine.quit()]);
process.exit(finish());

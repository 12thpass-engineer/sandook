// Checks that installing a new version over an old one keeps everything.
// Usage: node update.mjs before|after <installed app> <work folder> <folder with samples>
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HARDWARE, createClient, createReport, loadModules, openPhotos, people, startEngine, startSandook, until } from './setup.mjs';

const [moment, ...folders] = process.argv.slice(2);
const [app, work, samples] = folders.map((folder) => path.resolve(folder));
const { step, note, finish } = createReport();
const notes = path.join(work, 'before.json');
const plain = await readFile(path.join(samples, 'plain.jpg'));
let engine;

if (moment === 'before') {
  await step('the old version is used', async () => {
    const { nextcloud } = await startSandook({ app, work });
    ({ engine } = nextcloud);
    const [asha, ben] = ['asha', 'ben'].map((name) => createClient(nextcloud.url, people[name]));
    await asha.makeFolder('/Goa');
    await asha.upload('/Goa/beach.jpg', plain);
    await asha.upload('/plan.txt', 'our plan');
    await asha.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/Goa', shareType: 0, shareWith: 'ben', permissions: 1 });
    const link = await asha.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/Goa', shareType: 3 });
    const photos = await openPhotos(asha);
    const { result: photo } = await until('the photo', async () => {
      const found = await photos.find('beach.jpg');
      return found && (await photos.canSee(found.id)) && found;
    });
    await photos.json('PUT', `/assets/${photo.id}`, { isFavorite: true, description: 'Our beach' });
    const album = await photos.json('POST', '/albums', { albumName: 'Best of', assetIds: [photo.id] });
    const room = await asha.ocs('POST', '/apps/spreed/api/v4/room', { roomType: 1, invite: 'ben' });
    await asha.ocs('POST', `/apps/spreed/api/v1/chat/${room.token}`, { message: 'Written before the update' });
    await (await openPhotos(ben)).setTimeline(await ben.getId('/Goa'), true);
    const admin = await nextcloud.me.openBrowser();
    const save = (id) => admin.ask('POST', '/apps/sandook/admin', { action: 'schedule', schedule: { id, repeat: 'weekly-6', at: '04:30' } });
    assert.equal((await save('details-missing')).status, 200);
    // Older versions could redo every video by schedule. Newer ones refuse.
    assert.ok([200, 503].includes((await save('videos-all')).status));
    await writeFile(notes, JSON.stringify({ photo: photo.id, album: album.id, room: room.token, link: link.url }));
  });
} else {
  const kept = JSON.parse(await readFile(notes, 'utf8'));
  let url;
  await step('the new version starts with the same library', async () => {
    engine = startEngine(app, path.join(work, 'Profile'));
    const startedAt = Date.now();
    await engine.call('launch', { hardware: HARDWARE });
    const status = await engine.call('load');
    assert.equal(status.state.phase, 'ready', status.state.detail);
    ({ url } = status);
    note(`the first start after the update took ${((Date.now() - startedAt) / 1000).toFixed(0)} s`);
  }, { isEssential: true });

  await step('nothing is left under the old names', async () => {
    assert.ok(!existsSync(path.join(app, 'nextcloud')), 'the old program folder is gone');
    assert.ok(existsSync(path.join(app, 'site', 'version.php')));
    await engine.call('signIn', { name: 'admin', password: 'Correct-Horse-42-Battery' });
    const { nextcloud } = await engine.call('check', {});
    assert.ok(!existsSync(path.join(nextcloud.dataFolder, '..', 'system', 'logs', 'nextcloud.log')), 'the old log has its new name');
    const logo = await fetch(`${url}/index.php/apps/theming/image/logo`);
    assert.equal(logo.status, 200, 'the logo is still there');
  });

  await step('files, shares and links are still there', async () => {
    const [asha, ben] = ['asha', 'ben'].map((name) => createClient(url, people[name]));
    assert.equal((await asha.download('/plan.txt')).toString(), 'our plan');
    assert.ok((await ben.download('/Goa/beach.jpg')).equals(plain));
    assert.equal((await fetch(kept.link)).status, 200);
  });

  await step('albums, favourites, descriptions and timeline choices are still there', async () => {
    const photos = await openPhotos(createClient(url, people.asha));
    const photo = await photos.json('GET', `/assets/${kept.photo}`);
    assert.deepEqual([photo.isFavorite, photo.exifInfo.description], [true, 'Our beach']);
    assert.equal((await photos.json('GET', `/albums/${kept.album}`)).assetCount, 1);
    assert.ok(await photos.canSee(kept.photo));
    assert.equal((await (await openPhotos(createClient(url, people.ben))).getTimeline()).length, 1);
  });

  await step('chats and schedules are still there', async () => {
    const ben = createClient(url, people.ben);
    const messages = await ben.ocs('GET', `/apps/spreed/api/v1/chat/${kept.room}?lookIntoFuture=0&limit=20`);
    assert.ok(messages.some(({ message }) => message === 'Written before the update'));
    const admin = await createClient(url, { name: 'admin', password: 'Correct-Horse-42-Battery' }).openBrowser();
    const { schedules } = await (await admin.ask('POST', '/apps/sandook/admin', { action: 'schedules' })).json();
    const upkeep = schedules.find(({ id }) => id === 'details-missing');
    assert.deepEqual([upkeep.repeat, upkeep.at], ['weekly-6', '04:30']);
    // Redoing everything is no longer listed, so the database says whether it was turned off.
    const { nextcloud } = await engine.call('check', {});
    const pool = new (await loadModules(app)).pg.Pool(nextcloud.database);
    const { rows } = await pool.query(`SELECT repeat FROM sandook_schedules WHERE id = 'videos-all'`);
    await pool.end();
    assert.ok(rows.every(({ repeat }) => repeat === 'off'), 'redoing every video no longer runs by itself');
  });

  await step('new photos are still prepared', async () => {
    const asha = createClient(url, people.asha);
    await asha.upload('/after the update.jpg', Buffer.concat([plain, Buffer.from('new')]));
    const photos = await openPhotos(asha);
    await until('the new photo', async () => {
      const found = await photos.find('after the update.jpg');
      return found && photos.canSee(found.id);
    });
  });
}
await engine?.quit();
process.exit(finish());

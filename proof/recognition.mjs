// Turns on faces and word search in Sandook and uses them, with free pictures of well-known people.
// Usage: node recognition.mjs <app> <work folder> <folder with the pictures> <folder with playwright-core>
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient, createReport, openPhotos, people, startSandook, until } from './setup.mjs';

const [app, work, pictures, tools] = process.argv.slice(2).map((folder) => path.resolve(folder));
const { step, note, finish } = createReport();
const entries = JSON.parse(await readFile(path.join(import.meta.dirname, '..', 'machine-learning', 'test', 'pictures.json'), 'utf8'));
const MIN_FACES = 3;
const getClearPhotos = (name) => entries.filter(({ person, hard }) => person === name && !hard).map(({ file }) => file).toSorted();
const names = [...new Set(entries.map(({ person }) => person).filter(Boolean))].filter((name) => getClearPhotos(name).length >= MIN_FACES);
const late = entries.find(({ english }) => english).file;

let nextcloud;
let asha;
let ashaPhotos;
let benPhotos;
const models = path.join(work, 'Library', 'system', 'models');

const searchWords = async (photos, query) => (await photos.json('POST', '/search/smart', { query, size: 100 })).assets.items.map(({ originalFileName }) => originalFileName);
const readGroups = async (photos) => {
  const { people: list } = await photos.json('GET', '/people?size=500');
  const groups = await Promise.all(list.map(async ({ id }) => (await photos.json('POST', '/search/metadata', { personIds: [id], size: 100 })).assets.items.map(({ originalFileName }) => originalFileName).toSorted()));
  return groups.toSorted((a, b) => (a.join() < b.join() ? -1 : 1));
};

await step('Sandook starts, with faces and word search off', async () => {
  ({ nextcloud } = await startSandook({ app, work }));
  asha = createClient(nextcloud.url, people.asha);
  ashaPhotos = await openPhotos(asha);
  benPhotos = await openPhotos(createClient(nextcloud.url, people.ben));
  const state = await nextcloud.engine.call('getRecognition');
  assert.equal(state.isOn, false);
  assert.ok(state.downloadBytes > 1e9 && !existsSync(models), 'nothing is fetched before it is turned on');
  await asha.makeFolder('/People');
  for (const { file } of entries.filter((entry) => entry.file !== late)) {
    await asha.upload(`/People/${file}`, await readFile(path.join(pictures, file)));
  }
}, { isEssential: true });

await step('the download can be stopped, and goes on later', async () => {
  await nextcloud.engine.call('turnOnRecognition');
  await until('some progress', async () => (await nextcloud.engine.call('getRecognition')).progress?.done > 5e6);
  await nextcloud.engine.call('cancelRecognition');
  await until('it to stop', async () => !(await nextcloud.engine.call('getRecognition')).progress);
  assert.equal((await nextcloud.engine.call('getRecognition')).isOn, false);
});

await step('the admin can turn it on', async () => {
  await nextcloud.engine.call('turnOnRecognition');
  const { ms } = await until('the download and the restart', async () => {
    const { isOn, problem } = await nextcloud.engine.call('getRecognition');
    if (problem) {
      throw new Error(problem);
    }
    return isOn && (await nextcloud.engine.call('load')).state.phase === 'ready';
  }, 480);
  note(`it was on after ${(ms / 1000).toFixed(0)} s`);
  ashaPhotos = await openPhotos(asha);
  benPhotos = await openPhotos(createClient(nextcloud.url, people.ben));
}, { isEssential: true });

await step('photos that were already there can be found by words, in English and Hindi', async () => {
  const { ms } = await until('all photos in the search', async () => (await searchWords(ashaPhotos, 'photo')).length === entries.length - 1, 420);
  note(`${entries.length - 1} photos could be searched after ${(ms / 1000).toFixed(0)} s`);
  const wrong = [];
  for (const { file, english, hindi } of entries.filter((entry) => entry.english && entry.file !== late)) {
    for (const query of [english, hindi]) {
      if ((await searchWords(ashaPhotos, query))[0] !== file) {
        wrong.push(query);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

await step('people appear by themselves, each with their own photos', async () => {
  const expected = names.map(getClearPhotos).toSorted((a, b) => (a.join() < b.join() ? -1 : 1));
  let groups;
  const { ms } = await until('everyone', async () => {
    groups = await readGroups(ashaPhotos);
    return JSON.stringify(groups) === JSON.stringify(expected);
  }, 300).catch((error) => {
    note(JSON.stringify(groups));
    throw error;
  });
  note(`${groups.length} people after another ${(ms / 1000).toFixed(0)} s`);
});

await step('a new photo can be found soon after it is uploaded', async () => {
  const { file, english } = entries.find((entry) => entry.file === late);
  await asha.upload(`/People/${file}`, await readFile(path.join(pictures, file)));
  const { ms } = await until('it in the search', async () => (await searchWords(ashaPhotos, english))[0] === file, 120);
  note(`after ${(ms / 1000).toFixed(1)} s`);
});

await step('other people find nothing of it, until the folder is shared and shown', async () => {
  assert.deepEqual(await searchWords(benPhotos, 'photo'), []);
  assert.deepEqual(await readGroups(benPhotos), []);
  const share = await asha.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/People', shareType: 0, shareWith: 'ben', permissions: 1 });
  const ben = createClient(nextcloud.url, people.ben);
  const { result: id } = await until('the folder', () => ben.getId('/People'));
  await benPhotos.setTimeline(id, true);
  await until('Ben to find them by words', async () => (await searchWords(benPhotos, 'photo')).length === entries.length);
  note(`Ben sees ${(await readGroups(benPhotos)).length} people in the shared folder`);
  await asha.ocs('DELETE', `/apps/files_sharing/api/v1/shares/${share.id}`);
  await until('it to end', async () => (await searchWords(benPhotos, 'photo')).length === 0);
  assert.deepEqual(await readGroups(benPhotos), []);
});

await step('the pages show people and search results', async () => {
  const { chromium } = createRequire(path.join(tools, 'package.json'))('playwright-core');
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((file) => existsSync(file));
  const screens = path.join(work, 'screens');
  await mkdir(screens, { recursive: true });
  const browser = await chromium.launch({ executablePath: edge });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    await page.goto(`${nextcloud.url}/login`);
    await page.locator('#user').fill(people.asha.name);
    await page.locator('#password').fill(people.asha.password);
    await page.locator('button[type=submit]').first().click();
    await page.waitForURL(/\/apps\//);
    await page.goto(`${nextcloud.url}/apps/sandook/#people`);
    await page.locator('#sandook .covers a').first().waitFor();
    await sleep(2000);
    await page.screenshot({ path: path.join(screens, 'people.png') });
    assert.equal(await page.locator('#sandook .covers a').count(), names.length);
    await page.locator('#sandook .covers a').first().click();
    await page.locator('#sandook .photo').first().waitFor();
    await sleep(2000);
    await page.screenshot({ path: path.join(screens, 'person.png') });
    await page.getByRole('searchbox', { name: 'Search your photos' }).fill('birthday cake');
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: /birthday cake/ }).waitFor();
    await page.locator('#sandook .photo').first().waitFor();
    await sleep(2000);
    await page.screenshot({ path: path.join(screens, 'word search.png') });
  } finally {
    await browser.close();
  }
});

await step('it can be turned off again, which frees its space', async () => {
  await nextcloud.engine.call('turnOffRecognition');
  await until('the restart', async () => (await nextcloud.engine.call('load')).state.phase === 'ready', 120);
  assert.equal((await nextcloud.engine.call('getRecognition')).isOn, false);
  assert.ok(!existsSync(models));
  ashaPhotos = await openPhotos(asha);
  assert.ok((await ashaPhotos.getTimeline()).length === entries.length);
});

await nextcloud?.engine.quit();
process.exit(finish());

// Joins the packed service to the installed Immich app: a search by words and people appearing by themselves.
//   node immich.mjs IMMICH_APP PACK MODELS PICTURES WORK CLIP_MODEL
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createReport, startImmich, until } from '../../proof/setup.mjs';

const [app, pack, models, pictures, work, clipModel] = process.argv.slice(2);
const PORT = 3912;
const { step, note, finish } = createReport();
const entries = JSON.parse(await readFile(path.join(import.meta.dirname, 'pictures.json'), 'utf8'));

// The separate Immich app switches machine learning off at every start.
const engineFile = path.join(app, 'runtime', 'engine.mjs');
const engine = await readFile(engineFile, 'utf8');
const off = "IMMICH_CONFIG_MACHINE_LEARNING_ENABLED: 'false',";
assert.equal(engine.split(off).length, 2, 'engine.mjs is as expected');
const settings = {
  IMMICH_CONFIG_MACHINE_LEARNING_ENABLED: 'true',
  IMMICH_CONFIG_MACHINE_LEARNING_URLS: `http://127.0.0.1:${PORT}`,
  IMMICH_CONFIG_MACHINE_LEARNING_CLIP_MODEL_NAME: clipModel,
  IMMICH_CONFIG_MACHINE_LEARNING_FACIAL_RECOGNITION_MODEL_NAME: 'sandook-faces',
  IMMICH_CONFIG_MACHINE_LEARNING_FACIAL_RECOGNITION_MAX_DISTANCE: '0.65',
  IMMICH_CONFIG_MACHINE_LEARNING_OCR_ENABLED: 'false',
  IMMICH_CONFIG_MACHINE_LEARNING_DUPLICATE_DETECTION_ENABLED: 'false',
};
await writeFile(engineFile, engine.replace(off, () => Object.entries(settings).map(([name, value]) => `${name}: ${JSON.stringify(value)},`).join('\n      ')));

const service = spawn(path.join(pack, 'python', 'python.exe'), ['-X', 'utf8', '-m', 'sandook_ml', 'serve', '--models', models, '--port', String(PORT), '--threads', '2', '--stop-with-stdin'], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
const ended = new Promise((resolve) => service.once('exit', resolve));
let immich;
let call;
const ids = new Map();

await step('the service answers', () => until('the service', async () => (await fetch(`http://127.0.0.1:${PORT}/ping`)).ok), { isEssential: true });
await step('Immich starts with it', async () => {
  immich = await startImmich({ app, work });
  const { url, admin } = immich.connection;
  const { accessToken } = await (await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(admin) })).json();
  call = async (method, route, body) => {
    const isForm = body instanceof FormData;
    const response = await fetch(`${url}/api${route}`, { method, body: isForm ? body : body && JSON.stringify(body), headers: { authorization: `Bearer ${accessToken}`, ...(!isForm && body && { 'content-type': 'application/json' }) } });
    if (!response.ok) {
      throw new Error(`${method} ${route}: ${response.status} ${(await response.text()).slice(0, 500)}`);
    }
    return response.json();
  };
}, { isEssential: true });

const startedAt = Date.now();
await step('photos are added', async () => {
  for (const { file } of entries) {
    const form = new FormData();
    const time = new Date().toISOString();
    form.append('fileCreatedAt', time);
    form.append('fileModifiedAt', time);
    form.append('assetData', new Blob([await readFile(path.join(pictures, file))]), file);
    ids.set((await call('POST', '/assets', form)).id, file);
  }
  assert.equal(ids.size, entries.length);
}, { isEssential: true });

const search = async (query) => (await call('POST', '/search/smart', { query, size: 100 })).assets.items.map(({ id }) => ids.get(id));
await step('every photo can be searched', async () => {
  await until('all photos in the search', async () => (await search('photo')).length === entries.length, 420);
  note(`${entries.length} photos, thumbnails and all, after ${((Date.now() - startedAt) / 1000).toFixed(0)} s`);
});
for (const { file, english, hindi } of entries.filter(({ english }) => english)) {
  await step(`searching "${english}" shows its photo first`, async () => assert.equal((await search(english))[0], file));
  await step(`searching "${hindi}" shows its photo first`, async () => assert.equal((await search(hindi))[0], file));
}

// Immich shows a person from three photos on. The hard pictures may stay without one.
const MIN_FACES = 3;
const getPhotos = (name) => entries.filter(({ person, hard }) => person === name && !hard).map(({ file }) => file).sort();
const names = [...new Set(entries.map(({ person }) => person).filter(Boolean))].filter((name) => getPhotos(name).length >= MIN_FACES);
await step('each person with three clear photos appears, with their own photos', async () => {
  const read = async () => {
    const { people } = await call('GET', '/people?withHidden=true');
    return Promise.all(people.map(async ({ id }) => (await call('POST', '/search/metadata', { personIds: [id], size: 100 })).assets.items.map(({ id }) => ids.get(id)).sort()));
  };
  const expected = names.map(getPhotos).sort();
  let groups = [];
  try {
    await until('everyone', async () => {
      groups = (await read()).sort();
      return JSON.stringify(groups) === JSON.stringify(expected);
    }, 420);
  } finally {
    note(`people: ${JSON.stringify(groups)}`);
  }
  note(`${groups.length} people after ${((Date.now() - startedAt) / 1000).toFixed(0)} s`);
});

await step('both stop', async () => {
  await immich.engine.quit();
  service.stdin.end();
  assert.equal(await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 20_000, 'still running'))]), 0);
});
service.kill();
process.exit(finish());

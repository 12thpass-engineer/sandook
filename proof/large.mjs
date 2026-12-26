// Measures Sandook with a larger library, and how much memory it takes.
// Usage: node large.mjs <app> <work folder> <folder with samples>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient, createReport, openPhotos, people, startSandook, until } from './setup.mjs';

const [app, work, samples] = process.argv.slice(2).map((folder) => path.resolve(folder));
const { step, note, finish } = createReport();
const PHOTOS = 6000;
const IN_ONE_FOLDER = 1500;
const YEARS = 8;
let nextcloud;
let asha;
let photos;

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const time = async (action) => {
  const startedAt = performance.now();
  const result = await action();
  return { result, ms: Math.round(performance.now() - startedAt) };
};
/** Memory only these programs use, without what they share, which Windows would count for each of them. */
const describeMemory = () =>
  execFileSync('pwsh', ['-NoProfile', '-Command', `
    $all = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${app}*' }
    $list = $all | Group-Object Name | ForEach-Object { [pscustomobject]@{ Name = $_.Name; Count = $_.Count; MB = [int](($_.Group | Measure-Object PrivatePageCount -Sum).Sum / 1MB) } }
    "$(($list | Measure-Object MB -Sum).Sum) MB: " + (($list | ForEach-Object { "$($_.Name) x$($_.Count) $($_.MB)" }) -join ', ')`]).toString().trim();

await step('Sandook starts', async () => {
  ({ nextcloud } = await startSandook({ app, work }));
  asha = createClient(nextcloud.url, people.asha);
  photos = await openPhotos(asha);
  await sleep(15_000);
  note(`memory with an empty library: ${describeMemory()}`);
}, { isEssential: true });

await step(`${PHOTOS} photos are added`, async () => {
  const small = path.join(work, 'small.jpg');
  execFileSync(path.join(app, 'ffmpeg', 'ffmpeg.exe'), ['-loglevel', 'error', '-y', '-i', path.join(samples, 'plain.jpg'), '-vf', 'scale=800:600', small]);
  const picture = await readFile(small);
  const home = path.join(nextcloud.home, 'data', 'asha', 'files', 'Library');
  const now = Date.now() / 1000;
  const list = Array.from({ length: PHOTOS }, (_, index) => ({ index, folder: index < IN_ONE_FOLDER ? 'Big' : `Folder ${index % 60}` }));
  for (const folder of new Set(list.map((item) => item.folder))) {
    await mkdir(path.join(home, folder), { recursive: true });
  }
  while (list.length > 0) {
    await Promise.all(
      list.splice(0, 100).map(async ({ index, folder }) => {
        const file = path.join(home, folder, `photo ${index}.jpg`);
        await writeFile(file, Buffer.concat([picture, Buffer.from(`${index}`)]));
        const takenAt = now - (index / PHOTOS) * YEARS * 365 * 86_400;
        await utimes(file, takenAt, takenAt);
      }),
    );
  }
  const { ms: scanned } = await time(() => nextcloud.occ('files:scan', 'asha'));
  note(`Nextcloud read them in ${seconds(scanned)}`);
  const count = async () => (await photos.json('GET', '/timeline/buckets?withPartners=true')).reduce((sum, bucket) => sum + bucket.count, 0);
  const { ms: known } = await until('all in the timeline', async () => (await count()) === PHOTOS, 600);
  note(`all were in the timeline ${seconds(known)} later`);
}, { isEssential: true });

await step('the timeline and folders stay quick while thumbnails are made', async () => {
  const { result: buckets, ms: overview } = await time(() => photos.json('GET', '/timeline/buckets?withPartners=true'));
  const { ms: month } = await time(() => photos.json('GET', `/timeline/bucket?withPartners=true&timeBucket=${encodeURIComponent(buckets[3].timeBucket)}`));
  const { result: names, ms: folder } = await time(() => asha.list('/Library/Big'));
  assert.equal(names.length, IN_ONE_FOLDER);
  note(`busy: timeline overview ${overview} ms, one month ${month} ms, a folder of ${IN_ONE_FOLDER} files ${folder} ms`);
  note(`memory while busy: ${describeMemory()}`);
  assert.ok(overview < 3000 && month < 3000, 'the timeline');
  assert.ok(folder < 15_000, 'the folder');
});

await step('all thumbnails are made', async () => {
  const admin = await nextcloud.me.openBrowser();
  const read = async () => {
    const { queues } = await (await admin.ask('POST', '/apps/sandook/admin', { action: 'read' })).json();
    return queues.filter(({ name }) => ['thumbnailGeneration', 'metadataExtraction'].includes(name)).reduce((sum, { statistics }) => sum + statistics.waiting + statistics.active, 0);
  };
  const left = await read();
  const { ms } = await until('the thumbnails', async () => (await read()) === 0, 900);
  note(`the last ${left} took ${seconds(ms)}`);
});

await step('it is quick when nothing else is going on', async () => {
  await sleep(20_000);
  const { result: buckets, ms: overview } = await time(() => photos.json('GET', '/timeline/buckets?withPartners=true'));
  const months = [];
  for (const { timeBucket } of buckets.slice(0, 5)) {
    months.push((await time(() => photos.json('GET', `/timeline/bucket?withPartners=true&timeBucket=${encodeURIComponent(timeBucket)}`))).ms);
  }
  const { ms: folder } = await time(() => asha.list('/Library/Big'));
  const { ms: move } = await time(() => asha.move('/Library/Big', '/Library/Moved'));
  const { ms: followed } = await until('the photos to follow', async () => (await photos.json('GET', '/folders')).some(({ name, assetCount }) => name === 'Moved' && assetCount === IN_ONE_FOLDER), 300);
  note(`idle: timeline overview ${overview} ms, months ${months.join(', ')} ms, the folder ${folder} ms, renaming it ${move} ms, and its photos followed after ${seconds(followed)}`);
  note(`memory when idle: ${describeMemory()}`);
  assert.ok(overview < 1000 && Math.max(...months) < 1000, 'the timeline');
  assert.ok(folder < 6000, 'the folder');
});

await step('it starts again quickly', async () => {
  const { ms } = await time(() => nextcloud.engine.call('restart'));
  note(`a restart took ${seconds(ms)}`);
  assert.equal((await nextcloud.engine.call('load')).state.phase, 'ready');
});

await nextcloud?.engine.quit();
process.exit(finish());

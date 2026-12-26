// Starts Sandook's two PHP programs over and over on a busy PC, one after the other as Sandook does it. None may crash.
// Started at the same moment, 9 of 2,904 crashed, and none of 3,184 one after the other (26 December 2026). To see that
// again, add "together". It needs this much load: with only one pair at a time it did not crash in 900 starts.
// Usage: node php.mjs <app> <work folder> <minutes> [together]
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createReport } from './setup.mjs';

const [app, work] = process.argv.slice(2, 4).map((folder) => path.resolve(folder));
const minutes = Number(process.argv[4]);
const isTogether = process.argv[5] === 'together';
const PAIRS = 4;
const CHILDREN = [8, 10];
const OFFSETS = [0, 2, 5, 10, 20];
const { step, note, finish } = createReport();
const load = (name) => import(pathToFileURL(path.join(app, 'runtime', `${name}.mjs`)).href);
const [{ Php, formatIni, getIni }, { findFreePort }, { startPhp }] = await Promise.all([load('php'), load('services'), load('workers')]);

const folders = Object.fromEntries(['config', 'temporary', 'sessions', 'logs'].map((name) => [name, path.join(work, 'php', name)]));
for (const folder of Object.values(folders)) {
  await mkdir(folder, { recursive: true });
}
const php = new Php({ app, getFolders: () => folders });
await writeFile(php.iniFile, formatIni(getIni({ app, folders, workerMemoryMb: 512 })));

/** Each pair shares memory of its own, as the two programs of one Sandook do. */
const launch = (port, pair, children) => {
  const child = spawn(path.join(app, 'php', 'php-cgi.exe'), ['-b', `127.0.0.1:${port}`, '-c', php.iniFile, '-d', `opcache.cache_id=check${pair}`], {
    cwd: path.join(app, 'nextcloud'),
    env: { ...php.env, PHP_FCGI_CHILDREN: String(children), PHP_FCGI_MAX_REQUESTS: '1000' },
    stdio: 'ignore',
    windowsHide: true,
  });
  return { child, exited: new Promise((resolve) => child.once('exit', resolve).once('error', resolve)) };
};
const end = async ({ child, exited }) => {
  if (child.exitCode === null) {
    await promisify(execFile)('taskkill', ['/PID', String(child.pid), '/T', '/F']).catch(() => {});
    await exited;
  }
};
const startPair = async (pair, offset) => {
  const programs = [];
  for (const children of CHILDREN) {
    if (isTogether) {
      programs.push(launch(await findFreePort(), pair, children));
      await sleep(offset);
    } else {
      programs.push(await startPhp({ launch: async (port) => launch(port, pair, children), findPort: findFreePort, end }));
    }
  }
  return programs;
};

await step(`PHP starts ${isTogether ? 'at the same moment' : 'one after the other'} for ${minutes} minutes`, async () => {
  const crashes = [];
  let started = 0;
  const deadline = Date.now() + minutes * 60_000;
  for (let round = 0; Date.now() < deadline; round++) {
    await Promise.all(
      Array.from({ length: PAIRS }, async (_, pair) => {
        const programs = await startPair(pair, OFFSETS[(round + pair) % OFFSETS.length]);
        started += programs.length;
        await sleep(1500);
        crashes.push(...programs.filter(({ child, tries = 1 }) => child.exitCode !== null || tries > 1).map(({ child, tries = 1 }) => `${child.exitCode}, try ${tries}`));
        await Promise.all(programs.map((program) => end(program)));
      }),
    );
  }
  note(`${crashes.length} of ${started} crashed`);
  if (!isTogether) {
    assert.deepEqual(crashes, []);
  }
});
process.exit(finish());

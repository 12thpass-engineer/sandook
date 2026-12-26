// Starts Sandook's two PHP programs very often: both at the same moment, which crashes now and then, and one after the
// other as Sandook does it, which never may. Usage: node php.mjs <app> <work folder> [how often]
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createReport } from './setup.mjs';

const [app, work] = process.argv.slice(2, 4).map((folder) => path.resolve(folder));
const rounds = Number(process.argv[4] ?? 150);
const { step, note, finish } = createReport();
const load = (name) => import(pathToFileURL(path.join(app, 'runtime', `${name}.mjs`)).href);
const [{ Php, formatIni, getIni }, { findFreePort }, { startPhp }] = await Promise.all([load('php'), load('services'), load('workers')]);

const folders = Object.fromEntries(['config', 'temporary', 'sessions', 'logs'].map((name) => [name, path.join(work, 'php', name)]));
for (const folder of Object.values(folders)) {
  await mkdir(folder, { recursive: true });
}
const php = new Php({ app, getFolders: () => folders });
await writeFile(php.iniFile, formatIni(getIni({ app, folders, workerMemoryMb: 512 })));

const launch = (port) => {
  const child = spawn(path.join(app, 'php', 'php-cgi.exe'), ['-b', `127.0.0.1:${port}`, '-c', php.iniFile], {
    cwd: path.join(app, 'nextcloud'),
    env: { ...php.env, PHP_FCGI_CHILDREN: '2', PHP_FCGI_MAX_REQUESTS: '1000' },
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
const count = (codes) => Object.entries(Object.groupBy(codes, (code) => code)).map(([code, list]) => `${list.length}x ${code}`).join(', ');

await step(`both at the same moment, ${rounds} times`, async () => {
  const crashes = [];
  for (let round = 0; round < rounds; round++) {
    const ports = [await findFreePort(), await findFreePort()];
    const programs = ports.map((port) => launch(port));
    await sleep(700); // a crash comes within half a second
    crashes.push(...programs.filter(({ child }) => child.exitCode !== null).map(({ child }) => child.exitCode));
    await Promise.all(programs.map((program) => end(program)));
  }
  note(`${crashes.length} of ${rounds * 2} ended by themselves${crashes.length > 0 ? `: ${count(crashes)}` : ''}`);
});

await step(`one after the other, ${rounds} times`, async () => {
  const again = [];
  const startedAt = Date.now();
  for (let round = 0; round < rounds; round++) {
    const programs = [];
    for (let number = 0; number < 2; number++) {
      programs.push(await startPhp({ launch, findPort: findFreePort, end }));
    }
    await sleep(300);
    again.push(...programs.filter(({ tries, child }) => tries > 1 || child.exitCode !== null).map(({ tries, child }) => `try ${tries}, ${child.exitCode}`));
    await Promise.all(programs.map((program) => end(program)));
  }
  note(`${again.length} of ${rounds * 2} ended by themselves, ${((Date.now() - startedAt) / rounds / 1000).toFixed(1)} s for each round`);
  assert.deepEqual(again, []);
});
process.exit(finish());

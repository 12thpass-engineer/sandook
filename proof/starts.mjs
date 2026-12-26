// Starts Sandook again and again while another program keeps using network connections, as on a busy PC.
// Usage: node starts.mjs <app> <work folder> [how often]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient, createReport, openPhotos, people, startSandook } from './setup.mjs';

const [app, work] = process.argv.slice(2, 4).map((folder) => path.resolve(folder));
const times = Number(process.argv[4] ?? 12);
const { step, note, finish } = createReport();
let nextcloud;

// Windows gives each of these connections a port, and keeps it reserved for two minutes. It has 16,384 of them, so this
// uses about half. With more, no program on the PC could connect to anything.
const server = createServer((socket) => socket.on('error', () => {}).resume());
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let isBusy = true;
let made = 0;
const keepBusy = async () => {
  while (isBusy) {
    const sockets = Array.from({ length: 16 }, () => connect(server.address().port, '127.0.0.1').on('error', () => {}));
    made += sockets.length;
    await sleep(250);
    for (const socket of sockets) {
      socket.destroy();
    }
  }
};
const busy = keepBusy();

await step('Sandook starts', async () => {
  ({ nextcloud } = await startSandook({ app, work }));
}, { isEssential: true });

const durations = [];
for (let count = 1; count <= times; count++) {
  await step(`start ${count} of ${times}`, async () => {
    nextcloud.engine.states.length = 0;
    const startedAt = Date.now();
    await nextcloud.engine.call('restart');
    durations.push(Date.now() - startedAt);
    try {
      const photos = await openPhotos(createClient(nextcloud.url, people.asha));
      assert.equal((await photos.json('GET', '/users/me')).name, 'Asha');
    } catch (error) {
      const log = await readFile(path.join(nextcloud.home, 'system', 'logs', 'web.log'), 'utf8');
      note(`the web server says: ${log.split('\n').filter((line) => line.includes('"level":"error"')).slice(-3).join('\n')}`);
      throw error;
    }    await sleep(4000);
    assert.equal((await nextcloud.engine.call('load')).state.phase, 'ready');
    const problems = nextcloud.engine.states.filter(({ phase, detail }) => phase === 'failed' || /unexpectedly/.test(detail));
    assert.deepEqual(problems, []);
  });
}
note(`starts took ${durations.map((ms) => (ms / 1000).toFixed(0)).join(', ')} s, while ${made} other connections were made`);
isBusy = false;
await busy;
server.close();
await nextcloud?.engine.quit();
process.exit(finish());

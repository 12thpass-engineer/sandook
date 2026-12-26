// Checks Nextcloud's chat (Talk), user status and notes on Windows, and what many open chats do to the rest.
// Usage: node chat.mjs <app> <work folder>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient, createReport, people, startSandook, until } from './setup.mjs';

const [app, work] = process.argv.slice(2).map((folder) => path.resolve(folder));
const { step, note, finish } = createReport();
const CHAT = '/apps/spreed/api/v1/chat';
/** Six people with two open chats each. */
const OPEN_CHATS = 12;

let nextcloud;
let asha;
let ben;
let room;

/** Waits for the next message, as an open chat window does all the time. */
const listen = (client, token, lastId, { timeout = 30 } = {}) =>
  client.ocs('GET', `${CHAT}/${token}?lookIntoFuture=1&timeout=${timeout}&lastKnownMessageId=${lastId}&setReadMarker=0`, undefined, {
    isAnyStatus: true,
  });
const say = (client, token, message) => client.ocs('POST', `${CHAT}/${token}`, { message });

await step('Sandook starts with chat', async () => {
  ({ nextcloud } = await startSandook({ app, work }));
  asha = createClient(nextcloud.url, people.asha);
  ben = createClient(nextcloud.url, people.ben);
}, { isEssential: true });

await step('two people can chat, and messages arrive at once', async () => {
  room = await asha.ocs('POST', '/apps/spreed/api/v4/room', { roomType: 1, invite: 'ben' });
  let last = await say(asha, room.token, 'Hello Ben');
  const rooms = await ben.ocs('GET', '/apps/spreed/api/v4/room');
  assert.ok(rooms.some(({ token }) => token === room.token));
  const times = [];
  for (let count = 0; count < 5; count++) {
    const waiting = listen(ben, room.token, last.id);
    await sleep(700);
    const startedAt = performance.now();
    last = await say(asha, room.token, `Message ${count} with ünïcödé 🎉`);
    const received = await waiting;
    times.push(Math.round(performance.now() - startedAt));
    assert.equal(received.at(-1).message, `Message ${count} with ünïcödé 🎉`);
  }
  note(`messages arrived after ${times.join(', ')} ms`);
  assert.ok(Math.max(...times) < 3000, times.join());
});

await step('a new message gives a notification', async () => {
  await say(asha, room.token, 'Are you there?');
  await until('the notification', async () => (await ben.ocs('GET', '/apps/notifications/api/v2/notifications')).some(({ app: from }) => from === 'spreed'));
});

await step('a group chat works, and a folder can be shared in it', async () => {
  const group = await asha.ocs('POST', '/apps/spreed/api/v4/room', { roomType: 2, roomName: 'Family' });
  for (const name of ['ben', 'chitra']) {
    await asha.ocs('POST', `/apps/spreed/api/v4/room/${group.token}/participants`, { newParticipant: name, source: 'users' });
  }
  await asha.makeFolder('/Diwali');
  await asha.upload('/Diwali/plan.txt', 'plan');
  await asha.ocs('POST', '/apps/files_sharing/api/v1/shares', { path: '/Diwali', shareType: 10, shareWith: group.token });
  const messages = await ben.ocs('GET', `${CHAT}/${group.token}?lookIntoFuture=0&limit=50`);
  assert.ok(messages.some(({ messageParameters }) => messageParameters?.file?.name === 'Diwali'), JSON.stringify(messages.map(({ message }) => message)));
  const everything = await ben.request('PROPFIND', '/remote.php/dav/files/ben/', { headers: { depth: 'infinity' } });
  assert.match(await everything.text(), /Diwali\/plan\.txt/);
});

await step('people can see who is available', async () => {
  await asha.ocs('PUT', '/apps/user_status/api/v1/user_status/status', { statusType: 'dnd' });
  await asha.ocs('PUT', '/apps/user_status/api/v1/user_status/message/custom', { message: 'On a trip', statusIcon: null, clearAt: null });
  const status = await ben.ocs('GET', '/apps/user_status/api/v1/statuses/asha');
  assert.deepEqual([status.status, status.message], ['dnd', 'On a trip']);
});

await step('notes work', async () => {
  const answer = await asha.request('POST', '/index.php/apps/notes/api/v1/notes', { body: JSON.stringify({ title: 'Shopping', content: 'Rice\nDal' }), headers: { 'content-type': 'application/json' } });
  const { id } = await answer.json();
  assert.equal((await (await asha.request('GET', `/index.php/apps/notes/api/v1/notes/${id}`)).json()).content, 'Rice\nDal');
});

const measureOthers = async () => {
  const times = [];
  for (let count = 0; count < 6; count++) {
    const startedAt = performance.now();
    await nextcloud.me.dav('PROPFIND', '/', { headers: { depth: '1' } });
    times.push(performance.now() - startedAt);
  }
  return Math.round(times.toSorted((a, b) => a - b)[3]);
};
await step('many open chats don\'t slow down the rest', async () => {
  const { id } = await say(asha, room.token, 'Quiet now');
  const normal = await measureOthers();
  const open = Array.from({ length: OPEN_CHATS }, () => listen(ben, room.token, id, { timeout: 12 }));
  await sleep(1500);
  const busy = await measureOthers();
  const memory = execFileSync('pwsh', ['-NoProfile', '-Command', `
    $all = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${app}*' }
    ($all | Group-Object Name | ForEach-Object { '{0} x{1} {2:n0} MB' -f $_.Name, $_.Count, (($_.Group | Measure-Object WorkingSetSize -Sum).Sum / 1MB) }) -join ', '`]).toString().trim();
  note(`opening a folder takes ${normal} ms, and ${busy} ms with ${OPEN_CHATS} open chats`);
  note(`all programs now: ${memory}`);
  await Promise.all(open);
  assert.ok(busy < normal * 3 + 200, `${normal} ms became ${busy} ms`);
});

await nextcloud?.engine.quit();
process.exit(finish());

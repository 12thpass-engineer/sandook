// Starts PHP's programs, which must never happen at the same moment. They share memory for the code they have read. PHP
// creates that memory, unlocks it, and only then fills it in, so another PHP that starts in between crashes. PHP only
// answers after it is done with that, so the next one may start as soon as the one before it answers.
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const LONGEST_START_MS = 60_000;
const MOST_TRIES = 5;

const isAnswering = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.setTimeout(2000, () => socket.destroy());
    socket.once('connect', () => {
      resolve(true);
      socket.destroy();
    });
    socket.once('error', () => resolve(false));
    socket.once('close', () => resolve(false));
  });

/** Starts one PHP and waits until it answers. If it ends by itself instead, it is started again. */
export const startPhp = async ({ launch, findPort, end, signal }) => {
  for (let tries = 1; ; tries++) {
    signal?.throwIfAborted();
    const port = await findPort();
    const program = await launch(port);
    let hasEnded = false;
    void program.exited.then(() => {
      hasEnded = true;
    });
    const deadline = Date.now() + LONGEST_START_MS;
    while (!hasEnded && !signal?.aborted && Date.now() < deadline) {
      if (await isAnswering(port)) {
        return { ...program, port, tries };
      }
      await sleep(50);
    }
    await end(program);
    signal?.throwIfAborted();
    console.error(`PHP did not start, try ${tries}. It ended with ${program.child.exitCode}.`);
    if (tries === MOST_TRIES) {
      throw new Error('PHP, a part of Sandook, does not start on this PC. Restart the PC, then try again.');
    }
  }
};

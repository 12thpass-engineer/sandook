// Finding people and searching photos by words. The program for it comes with Sandook, but its models are large, so they
// are only fetched once the admin turns it on. After that nothing leaves this PC.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const MODELS = { words: 'ViT-B-32-SigLIP2-256__webli', faces: 'sandook-faces' };
// The model Immich expects is for research only. For this one, faces of the same person are a bit further apart.
const FACE_DISTANCE = '0.65';
const LONGEST_START_MS = 60_000;
const LONGEST_STOP_MS = 8000;
const TRY_AGAIN_MS = 15_000;
const MOST_TRIES = 5;

/** With the copy of the models that is made for the processor at the first use. */
export const NEEDED_BYTES = 3.3 * 1024 ** 3;

export class Recognition {
  /** What the window shows while the models are fetched. */
  progress;
  #app;
  #folder;
  #onChange;
  #fetching;
  #program;
  #isWanted = false;
  #tries = 0;

  constructor({ app, onChange }) {
    this.#app = app;
    this.#onChange = onChange;
  }

  /** The models say nothing about anyone, so they stay outside the vault. */
  use(systemFolder) {
    this.#folder = path.join(systemFolder, 'models');
  }

  get #python() {
    return path.join(this.#app, 'recognition', 'python', 'python.exe');
  }

  async #getFiles() {
    const catalog = JSON.parse(await readFile(path.join(this.#app, 'recognition', 'models.json'), 'utf8'));
    return Object.values(MODELS).flatMap((name) => catalog[name].files);
  }

  async getDownloadBytes() {
    return (await this.#getFiles()).reduce((sum, { size }) => sum + size, 0);
  }

  /** Fetches the models and checks each of them. After an interruption it goes on where it was. */
  async fetch() {
    if (this.#fetching) {
      throw new Error('The download is already going on.');
    }
    const total = await this.getDownloadBytes();
    const files = new Map();
    const args = ['-X', 'utf8', '-m', 'sandook_ml', 'fetch', '--models', this.#folder, ...Object.values(MODELS).flatMap((name) => ['--model', name])];
    const child = spawn(this.#python, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.#fetching = { child, isCancelled: false };
    const { signal } = this.#fetching;
    void signal;
    this.progress = { done: 0, total };
    this.#onChange();
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (text) => {
      errors = (errors + text).slice(-2000);
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const { file, done } = JSON.parse(line);
        files.set(file, done);
        this.progress = { done: [...files.values()].reduce((sum, bytes) => sum + bytes, 0), total };
        this.#onChange();
      } catch {
        // not a message about the progress
      }
    });
    const code = await new Promise((resolve) => child.once('close', resolve).once('error', () => resolve(-1)));
    const { isCancelled } = this.#fetching;
    this.#fetching = undefined;
    this.progress = undefined;
    this.#onChange();
    if (isCancelled) {
      return false;
    }
    if (code !== 0) {
      console.error(`Fetching the models ended with ${code}: ${errors}`);
      throw new Error('The download did not finish. Check the internet connection, then turn it on again. It goes on where it stopped.');
    }
    return true;
  }

  cancel() {
    if (this.#fetching) {
      this.#fetching.isCancelled = true;
      this.#fetching.child.kill();
    }
  }

  async remove() {
    await rm(this.#folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  /** What Immich's server has to know to use it. */
  getEnv(port) {
    return {
      IMMICH_CONFIG_MACHINE_LEARNING_ENABLED: 'true',
      IMMICH_CONFIG_MACHINE_LEARNING_URLS: `http://127.0.0.1:${port}`,
      IMMICH_CONFIG_MACHINE_LEARNING_CLIP_MODEL_NAME: MODELS.words,
      IMMICH_CONFIG_MACHINE_LEARNING_FACIAL_RECOGNITION_MODEL_NAME: MODELS.faces,
      IMMICH_CONFIG_MACHINE_LEARNING_FACIAL_RECOGNITION_MAX_DISTANCE: FACE_DISTANCE,
      IMMICH_CONFIG_MACHINE_LEARNING_OCR_ENABLED: 'false',
      IMMICH_CONFIG_MACHINE_LEARNING_DUPLICATE_DETECTION_ENABLED: 'false',
    };
  }

  /** Sandook works without it, so a problem here is written down and tried again, but stops nothing else. */
  async start({ port, threads, launch }) {
    this.#isWanted = true;
    this.#tries = 0;
    await this.#launch({ port, threads, launch });
  }

  async #launch(options) {
    if (!this.#isWanted) {
      return;
    }
    const { port, threads, launch } = options;
    if (!existsSync(this.#python)) {
      console.error('Faces and word search: the program for it is missing.');
      return;
    }
    const args = ['-X', 'utf8', '-m', 'sandook_ml', 'serve', '--models', this.#folder, '--port', String(port), '--threads', String(threads), '--stop-with-stdin'];
    const program = await launch(this.#python, args);
    this.#program = program;
    void program.exited.then(async () => {
      if (!this.#isWanted || this.#program !== program) {
        return;
      }
      console.error(`Faces and word search ended with ${program.child.exitCode}.`);
      if (++this.#tries <= MOST_TRIES) {
        await sleep(TRY_AGAIN_MS, undefined, { ref: false });
        await this.#launch(options).catch((error) => console.error(error));
      }
    });
    const deadline = Date.now() + LONGEST_START_MS;
    while (this.#isWanted && Date.now() < deadline && program.child.exitCode === null) {
      const isReady = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(5000) }).then(
        ({ ok }) => ok,
        () => false,
      );
      if (isReady) {
        return;
      }
      await sleep(250);
    }
  }

  async stop() {
    this.#isWanted = false;
    const program = this.#program;
    this.#program = undefined;
    if (program && program.child.exitCode === null) {
      program.child.stdin.end(); // which it takes as the sign to close
      await Promise.race([program.exited, sleep(LONGEST_STOP_MS, undefined, { ref: false })]);
      program.child.kill();
    }
  }
}

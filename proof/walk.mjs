// Checks that the program that looks through folders stays inside them. Usage: node walk.mjs <Immich app>
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { resolve } = createRequire(path.join(path.resolve(process.argv[2]), 'server', 'package.json'));
const { walkOrdered } = await import(pathToFileURL(resolve('@immich/walkrs')).href);
const root = (await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), 'walk '))).replaceAll('\\', '/');
await mkdir(`${root}/data/asha/files/Goa trip`, { recursive: true });
await writeFile(`${root}/data/asha/files/Goa trip/a.jpg`, 'a');
await writeFile(`${root}/data/outside.jpg`, 'b');
await mkdir(`${root}/data/empty/files`, { recursive: true });

const problems = [];
for (const [name, folder, exclusionPatterns] of [
  ['no exclusions', 'asha', []],
  ['exclusions left out', 'asha', undefined],
  ['with exclusions', 'asha', ['**/$RECYCLE.BIN/**']],
  ['an empty folder', 'empty', []],
  ['an empty folder with exclusions', 'empty', ['**/$RECYCLE.BIN/**']],
]) {
  const found = [];
  for await (const { files, errors } of walkOrdered({ paths: [`${root}/data/${folder}/files`], exclusionPatterns, includeHidden: false, extensions: ['.jpg', '.png', '.svg'] })) {
    found.push(...files);
    if (errors.length > 0) {
      console.log(errors);
    }
    if (found.length > 5000) {
      break;
    }
  }
  const outside = found.filter((file) => !file.startsWith(`${root}/data/${folder}/files/`));
  console.log(`${outside.length > 0 ? 'FAIL' : 'ok  '} ${name}: ${found.length} found, ${outside.length} outside ${outside.slice(0, 3).join(' | ')}`);
  if (outside.length > 0) {
    problems.push(name);
  }
}
assert.deepEqual(problems, []);
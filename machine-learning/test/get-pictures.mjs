// Downloads the free pictures the test uses. pictures.json says where each comes from and under which licence.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const folder = process.argv[2];
const pictures = JSON.parse(await readFile(path.join(import.meta.dirname, 'pictures.json'), 'utf8'));
await mkdir(folder, { recursive: true });
for (const { file, url, sha1 } of pictures) {
  let body;
  for (let attempt = 1; !body; attempt++) {
    const response = await fetch(url, { headers: { 'user-agent': 'SandookTest/1.0 (https://github.com/12thpassengineer/sandook)' } });
    if (response.ok) {
      body = Buffer.from(await response.arrayBuffer());
    } else if (attempt === 6) {
      throw new Error(`${url}: ${response.status}`);
    } else {
      await sleep((Number(response.headers.get('retry-after')) || attempt * 10) * 1000);
    }
  }
  if (createHash('sha1').update(body).digest('hex') !== sha1) {
    throw new Error(`${file} is not the expected picture`);
  }
  await writeFile(path.join(folder, file), body);
  console.log(file, body.length);
  await sleep(1500);
}

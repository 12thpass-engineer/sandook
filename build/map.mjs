// Makes the small map file from Natural Earth's public domain borders. Usage: node map.mjs <file to write>
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson';
const EXPECTED = '3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb';

const download = async () => {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(SOURCE).catch((error) => ({ ok: false, status: error.message }));
    if (response.ok) {
      return Buffer.from(await response.arrayBuffer());
    }
    if (attempt === 6) {
      throw new Error(`${SOURCE}: ${response.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
  }
};
const content = await download();
const hash = createHash('sha256').update(content).digest('hex');
if (hash !== EXPECTED) {
  throw new Error(`The map is not the expected file: ${hash}`);
}
const round = (value) => Math.round(value * 100) / 100;
const lines = [];
for (const { geometry } of JSON.parse(content).features) {
  for (const polygon of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) {
    for (const ring of polygon) {
      const points = ring.map(([x, y]) => [round(x), round(y)]).filter(([x, y], index, all) => index === 0 || x !== all[index - 1][0] || y !== all[index - 1][1]);
      if (points.length > 3) {
        lines.push(points.flat());
      }
    }
  }
}
await writeFile(process.argv[2], JSON.stringify(lines));
console.log(`${lines.length} borders, source ${hash}`);
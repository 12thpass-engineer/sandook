// Makes the small map file from Natural Earth's public domain borders. Usage: node map.mjs <file to write>
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const SOURCE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson';
const EXPECTED = process.env.MAP_SHA256;

const response = await fetch(SOURCE);
if (!response.ok) {
  throw new Error(`${SOURCE}: ${response.status}`);
}
const content = Buffer.from(await response.arrayBuffer());
const hash = createHash('sha256').update(content).digest('hex');
if (EXPECTED && hash !== EXPECTED) {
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
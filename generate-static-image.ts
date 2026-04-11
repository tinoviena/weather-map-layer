import sharp from 'sharp';
import { WeatherMapLayerFileReader } from './src/om-file-reader';
import { GridFactory } from './src/grids/factory';
import { getColor, getColorScale } from './src/utils/styling';
import { domainOptions } from './src/domains';
import type { DomainMetaDataJson, RegularGridData } from './src/types';

// --- Configuration ---
const DOMAIN_NAME = 'dwd_icon';
const WIDTH = 2048;
const HEIGHT = 1024;

// Layers to render, bottom to top. Each produces its own PNG too.
const LAYERS = [
  { variable: 'temperature_2m', file: 'temperature_2m_weather.png' },
//  { variable: 'precipitation', file: 'precipitation_weather.png' },
  { variable: 'convective_cloud_base', file: 'convective_cloud_base_weather.png' },
];
// 
const VARIABLES = LAYERS.map(layer => layer.variable).join('_');

function getCurrentDateTime(): string {
  const now = new Date();

  // Extract date and time components
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');

  // Format as YYYYMMDDHHmmss
  return `${year}${month}${day}${hours}${minutes}${seconds}`;
}

const currentDateTime = getCurrentDateTime();
const COMPOSITE_FILE = `weather_${VARIABLES}_${currentDateTime}.png`;

async function resolveOmUrl(domainName: string) {
  const metaUrl = `https://map-tiles.open-meteo.com/data_spatial/${domainName}/latest.json`;
  const metaResp = await fetch(metaUrl);
  if (!metaResp.ok) throw new Error(`Failed to fetch metadata: ${metaResp.status}`);
  const meta = (await metaResp.json()) as DomainMetaDataJson;

  const refTime = new Date(meta.reference_time);
  const now = new Date();

  let bestTime = meta.valid_times[0];
  let bestDiff = Infinity;
  for (const vt of meta.valid_times) {
    const diff = Math.abs(new Date(vt).getTime() - now.getTime());
    if (diff < bestDiff) { bestDiff = diff; bestTime = vt; }
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const rY = refTime.getUTCFullYear(), rM = pad(refTime.getUTCMonth() + 1);
  const rD = pad(refTime.getUTCDate()), rH = pad(refTime.getUTCHours());
  const v = new Date(bestTime);
  const vY = v.getUTCFullYear(), vM = pad(v.getUTCMonth() + 1);
  const vD = pad(v.getUTCDate()), vH = pad(v.getUTCHours());

  return {
    omUrl: `https://map-tiles.open-meteo.com/data_spatial/${domainName}/${rY}/${rM}/${rD}/${rH}00Z/${vY}-${vM}-${vD}T${vH}00.om`,
    validTime: bestTime,
  };
}

async function renderLayer(omUrl: string, variable: string, outputFile: string) {
  const domain = domainOptions.find((d) => d.value === DOMAIN_NAME);
  if (!domain) throw new Error(`Domain ${DOMAIN_NAME} not found`);
  const gridData = domain.grid as RegularGridData;

  const reader = new WeatherMapLayerFileReader();
  await reader.setToOmFile(omUrl);
  const data = await reader.readVariable(variable);
  if (!data.values) throw new Error(`No data for ${variable}`);
  console.log(`  ${variable}: ${data.values.length} data points`);

  const ranges = [
    { start: 0, end: gridData.ny },
    { start: 0, end: gridData.nx },
  ];
  const grid = GridFactory.create(gridData, ranges);
  const colorScale = getColorScale(variable, false);

  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let row = 0; row < HEIGHT; row++) {
    const lat = 90 - (row / HEIGHT) * 180;
    for (let col = 0; col < WIDTH; col++) {
      const lon = -180 + (col / WIDTH) * 360;
      const idx = (row * WIDTH + col) * 4;
      const value = grid.getLinearInterpolatedValue(data.values, lat, lon);
      if (isFinite(value)) {
        const color = getColor(colorScale, value);
        rgba[idx] = color[0];
        rgba[idx + 1] = color[1];
        rgba[idx + 2] = color[2];
        rgba[idx + 3] = Math.round(255 * color[3]);
      }
    }
  }

  const buf = Buffer.from(rgba.buffer);
  await sharp(buf, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } })
    .png()
    .toFile(outputFile);
  console.log(`  -> ${outputFile}`);

  reader.dispose();
  return buf;
}

async function main() {
  console.log('Fetching latest model run...');
  const { omUrl, validTime } = await resolveOmUrl(DOMAIN_NAME);
  console.log(`Valid time: ${validTime}`);
  console.log(`OM file: ${omUrl}\n`);

  const buffers: Buffer[] = [];
  for (const layer of LAYERS) {
    console.log(`Rendering ${layer.variable}...`);
    const buf = await renderLayer(omUrl, layer.variable, layer.file);
    buffers.push(buf);
  }

  // Composite: stack layers bottom to top
  console.log(`\nCompositing ${LAYERS.length} layers -> ${COMPOSITE_FILE}...`);
  const base = sharp(buffers[0], { raw: { width: WIDTH, height: HEIGHT, channels: 4 } });
  const overlays = buffers.slice(1).map((buf) => ({
    input: buf,
    raw: { width: WIDTH, height: HEIGHT, channels: 4 as const },
    top: 0,
    left: 0,
  }));
  await base.composite(overlays).png().toFile(COMPOSITE_FILE);

  console.log('Done!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

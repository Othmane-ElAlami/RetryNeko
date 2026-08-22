import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const sizes = [16, 32, 48, 128];
const outputPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, 'artifacts', 'retryneko-icon-preview.png');

const width = 1080;
const height = 560;
const cellWidth = 240;
const leftGutter = 100;

function labelSvg(label, width, height, color, fontSize = 18) {
  const escaped = label
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle"
        font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="600" fill="${color}">${escaped}</text>
    </svg>
  `);
}

async function createPreview() {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const composite = [
    {
      input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <rect width="${width}" height="280" fill="#F3E7D3"/>
        <rect y="280" width="${width}" height="280" fill="#190F1D"/>
        <line x1="0" y1="280" x2="${width}" y2="280" stroke="#C8B49B"/>
      </svg>`),
      top: 0,
      left: 0,
    },
    { input: labelSvg('LIGHT', 80, 24, '#190F1D', 14), top: 128, left: 10 },
    { input: labelSvg('DARK', 80, 24, '#F3E7D3', 14), top: 408, left: 10 },
  ];

  for (const [index, size] of sizes.entries()) {
    const centerX = leftGutter + index * cellWidth + cellWidth / 2;
    const iconPath = path.join(__dirname, 'icons', `icon${size}.png`);
    const label = `${size} x ${size}`;

    composite.push(
      { input: iconPath, top: Math.round(140 - size / 2), left: Math.round(centerX - size / 2) },
      { input: iconPath, top: Math.round(420 - size / 2), left: Math.round(centerX - size / 2) },
      { input: labelSvg(label, cellWidth, 30, '#190F1D'), top: 232, left: leftGutter + index * cellWidth },
      { input: labelSvg(label, cellWidth, 30, '#F3E7D3'), top: 512, left: leftGutter + index * cellWidth },
    );
  }

  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 243, g: 231, b: 211, alpha: 1 },
    },
  })
    .composite(composite)
    .png({ compressionLevel: 9 })
    .toFile(outputPath);

  console.log(`Generated ${outputPath}`);
}

createPreview().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

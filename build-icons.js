import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const svgPath = path.join(__dirname, 'assets', 'icon-source.svg');
const sizes = [16, 32, 48, 128];
const iconsDir = path.join(__dirname, 'icons');

async function buildIcons() {
  const buffer = await fs.readFile(svgPath);
  await fs.mkdir(iconsDir, { recursive: true });

  for (const size of sizes) {
    await sharp(buffer)
      .resize(size, size, { fit: 'fill' })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toFile(path.join(iconsDir, `icon${size}.png`));
    console.log(`Generated icon${size}.png`);
  }
}

buildIcons().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

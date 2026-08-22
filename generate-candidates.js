import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const candidatesDir = path.join(__dirname, 'candidates');
if (!fs.existsSync(candidatesDir)) {
  fs.mkdirSync(candidatesDir);
}

// CANDIDATE A: Massive Cat Silhouette with Cutout Arrow
const svgA = `
<svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <mask id="arrow-cutout">
      <rect width="256" height="256" fill="white" />
      <!-- Very chunky retry arrow in black to cut it out -->
      <path d="M 128 70 A 58 58 0 1 1 70 128" fill="none" stroke="black" stroke-width="40" stroke-linecap="round" />
      <!-- Arrow head pointing UP -->
      <polygon points="70,50 110,110 30,110" fill="black" />
    </mask>
  </defs>
  <!-- Chunky Cat Head -->
  <polygon points="20,40 85,80 128,95 171,80 236,40 246,150 128,240 10,150" fill="#cba6f7" mask="url(#arrow-cutout)" />
</svg>
`;

// CANDIDATE B: Circular Retry Arrow with Cat Ears (Anti-Crown)
const svgB = `
<svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <g fill="#cba6f7">
    <!-- Left Ear (angled outward to avoid turret look) -->
    <polygon points="10,30 90,50 40,110" />
    <!-- Right Ear -->
    <polygon points="246,30 166,50 216,110" />
    <!-- Arrow Head -->
    <polygon points="48,50 108,120 0,120" />
  </g>
  <!-- Circular Loop -->
  <path d="M 128 50 A 78 78 0 1 1 48 128" fill="none" stroke="#cba6f7" stroke-width="56" stroke-linecap="round" />
</svg>
`;

// CANDIDATE C: Continuous Line Cat Head (The Mask)
const svgC = `
<svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <!-- Line draws the cat head and ends in an arrow -->
  <path d="M 160 210 L 216 150 L 216 50 L 128 90 L 40 50 L 40 150 L 96 210" fill="none" stroke="#cba6f7" stroke-width="44" stroke-linejoin="round" stroke-linecap="round" />
  <!-- Arrow Head pointing Left/Up at the end -->
  <polygon points="60,240 130,220 100,160" fill="#cba6f7" />
</svg>
`;

const candidates = {
  'candidate-A': svgA,
  'candidate-B': svgB,
  'candidate-C': svgC
};

const sizes = [16, 128];

async function generate() {
  for (const [name, svg] of Object.entries(candidates)) {
    // Save SVG
    fs.writeFileSync(path.join(candidatesDir, `${name}.svg`), svg);
    
    // Generate PNGs
    const buffer = Buffer.from(svg);
    for (const size of sizes) {
      await sharp(buffer)
        .resize(size, size)
        .png()
        .toFile(path.join(candidatesDir, `${name}-${size}.png`));
    }
  }
  console.log('Candidates generated.');
}

generate().catch(console.error);

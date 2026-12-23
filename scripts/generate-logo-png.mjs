import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(root, "media", "pi.svg");
const outputDir = path.join(root, "media", "logo");

const BRAND_BLUE = "#056FC9";
const WHITE = "#FFFFFF";

/**
 * Only keep the two logos that are actually used:
 * - Marketplace icon: solid blue bubble on white, 128px
 * - Chat tab icon: solid blue bubble on transparent, 32px
 * Geometry comes from media/pi.svg unchanged; the Pi and dot are white.
 */
const OUTPUTS = [
  {
    name: "pi-nook-solid-blue-white-bg-128.png",
    size: 128,
    background: WHITE,
  },
  {
    name: "pi-nook-solid-blue-32.png",
    size: 32,
    background: null,
  },
];

function buildSvg(source, background) {
  let svg = source.replace('stroke="currentColor"', `stroke="${WHITE}"`);

  // Fill the speech-bubble path with brand blue; the Pi strokes become white.
  svg = svg.replace(
    /(<path d="M5\.5 4\.75[^>]*?)(\s*\/>)/,
    `$1 fill="${BRAND_BLUE}" stroke="${BRAND_BLUE}"$2`,
  );

  // The dot is white too.
  svg = svg.replace(/(<circle\b[^>]*?)\sfill="currentColor"/, `$1 fill="${WHITE}"`);

  if (background) {
    svg = svg.replace(/(<svg\b[^>]*>)/, `$1\n  <rect width="24" height="24" fill="${background}" />`);
  }
  return svg;
}

function renderPng(svg, size) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: size },
    background: "rgba(0, 0, 0, 0)",
  });
  return resvg.render().asPng();
}

fs.mkdirSync(outputDir, { recursive: true });
for (const entry of fs.readdirSync(outputDir)) {
  if (entry.startsWith("pi-nook-")) {
    fs.unlinkSync(path.join(outputDir, entry));
  }
}

const source = fs.readFileSync(sourcePath, "utf8");
for (const output of OUTPUTS) {
  const svg = buildSvg(source, output.background);
  fs.writeFileSync(path.join(outputDir, output.name), renderPng(svg, output.size));
}

console.log(`Generated ${OUTPUTS.length} logo PNGs in media/logo/`);

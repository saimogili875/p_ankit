import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { resolveGeometryDiagram } from '../ankit_reso/frontend/lib/geometry/engine';
import { renderGeometrySceneToSvg } from '../ankit_reso/frontend/lib/geometry/svg-renderer';
import { GEOMETRY_DIAGRAM_REGISTRY } from '../ankit_reso/frontend/lib/geometry/registry';
import { classifyGeneralConic } from '../ankit_reso/frontend/lib/geometry/conics';

const svgDir = path.resolve(__dirname, '../ankit_reso/frontend/lib/geometry/diagrams/output');
const outDir = '/Users/saikumar/.gemini/antigravity/brain/901583b1-19c5-4f47-80f2-a794c071f010/scratch';
fs.mkdirSync(svgDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

const conicIds = ['PROTO-CONIC-01', 'PROTO-CONIC-02', 'PROTO-CONIC-03', 'PROTO-CONIC-04', 'PROTO-CONIC-05'];
let allPassed = true;

for (const id of conicIds) {
  const spec = GEOMETRY_DIAGRAM_REGISTRY.get(id)!;
  const scene = resolveGeometryDiagram(spec);
  const errors = scene.issues.filter((i) => i.level === 'error');
  if (errors.length > 0) {
    allPassed = false;
    console.error(`[FAIL] ${id}:`, errors);
  } else {
    console.log(`[PASS] ${id}: ${scene.curves.size} curves, ${scene.circles.size} circles, ${scene.lines.size} lines, ${scene.points.size} pts`);
  }
  fs.writeFileSync(path.join(svgDir, `${id}.svg`), renderGeometrySceneToSvg(scene), 'utf-8');
}

// Verify general conic classification (degenerate & imaginary)
const degen = classifyGeneralConic(1, 0, -1, 0, 0, 0); // x^2 - y^2 = 0 (pair of lines)
const imag = classifyGeneralConic(1, 0, 1, 0, 0, 4);   // x^2 + y^2 + 4 = 0 (imaginary)
if (degen.kind !== 'degenerate' || imag.kind !== 'imaginary') {
  allPassed = false;
  console.error('[FAIL] General conic classification:', degen, imag);
} else {
  console.log('[PASS] General conic classification: degenerate & imaginary detected.');
}

async function main() {
  const cards = conicIds
    .map((id, idx) => {
      const spec = GEOMETRY_DIAGRAM_REGISTRY.get(id)!;
      const svg = fs.readFileSync(path.join(svgDir, `${id}.svg`), 'utf-8');
      return `<div style="background:#0f172a;border:1px solid #1e293b;border-radius:16px;padding:18px;margin-bottom:18px;">
        <div style="margin-bottom:10px;"><span style="background:rgba(56,189,248,0.15);border:1px solid rgba(56,189,248,0.35);color:#7dd3fc;padding:3px 9px;border-radius:6px;font-size:11px;font-weight:700;">TEST ${idx + 1} · ${id}</span>
        <span style="color:#94a3b8;font-size:12px;margin-left:8px;">${spec.diagram_metadata.description}</span></div>
        <div style="max-width:440px;width:100%;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">${svg}</div>
      </div>`;
    })
    .join('');

  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#020617;color:#f8fafc;font-family:ui-sans-serif,system-ui,sans-serif;">
    <div style="max-width:900px;margin:0 auto;">
      <h1 style="font-size:20px;margin:0 0 16px 0;">Conic Section — 5 Prototype Diagrams</h1>
      ${cards}
    </div></body></html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({ path: path.join(outDir, 'conic-prototypes-desktop.png'), fullPage: true });
    console.log('Captured conic-prototypes-desktop.png');
  } finally {
    await browser.close();
  }
}

main().then(() => {
  if (!allPassed) process.exit(1);
});

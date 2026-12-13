import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { resolveGeometryDiagram } from '../ankit_reso/frontend/lib/geometry/engine';
import { renderGeometrySceneToSvg } from '../ankit_reso/frontend/lib/geometry/svg-renderer';
import { GEOMETRY_DIAGRAM_REGISTRY } from '../ankit_reso/frontend/lib/geometry/registry';
import {
  validateDifferentialEquationSpec,
  type DifferentialEquationSpec,
} from '../ankit_reso/frontend/lib/geometry/de-schema';

const svgDir = path.resolve(__dirname, '../ankit_reso/frontend/lib/geometry/diagrams/output');
const outDir = '/Users/saikumar/.gemini/antigravity/brain/901583b1-19c5-4f47-80f2-a794c071f010/scratch';
fs.mkdirSync(svgDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

const exprPath = path.resolve(
  __dirname,
  '../ankit_reso/frontend/lib/geometry/diagrams/de-prototype-expressions.json'
);
const expressions = JSON.parse(fs.readFileSync(exprPath, 'utf-8')) as DifferentialEquationSpec[];

let allPassed = true;
const exprResults = expressions.map((expr) => {
  const res = validateDifferentialEquationSpec(expr);
  if (!res.valid) {
    allPassed = false;
    console.error(`[FAIL] DE Expression ${expr.expression_id}:`, res.errors);
  } else {
    console.log(`[PASS] DE Expression ${expr.expression_id} verified (y(x0) & dy/dx).`);
  }
  return res;
});

const deIds = ['PROTO-DE-01', 'PROTO-DE-02', 'PROTO-DE-03', 'PROTO-DE-04', 'PROTO-DE-05'];
const graphResults = deIds.map((id) => {
  const spec = GEOMETRY_DIAGRAM_REGISTRY.get(id)!;
  const scene = resolveGeometryDiagram(spec);
  const errors = scene.issues.filter((i) => i.level === 'error');
  if (errors.length > 0) {
    allPassed = false;
    console.error(`[FAIL] ${id}:`, errors);
  } else {
    console.log(`[PASS] ${id}: ${scene.curves.size} curves, ${scene.segments.size} segs, ${scene.points.size} pts`);
  }
  const svgPath = path.join(svgDir, `${id}.svg`);
  fs.writeFileSync(svgPath, renderGeometrySceneToSvg(scene), 'utf-8');
  return { diagram_id: id, valid: errors.length === 0, curves: scene.curves.size, segments: scene.segments.size, points: scene.points.size, svg_path: svgPath };
});

fs.writeFileSync(
  path.join(svgDir, 'de-validation-report.json'),
  JSON.stringify({ allPassed, generatedAt: new Date().toISOString(), expressions: exprResults, graphs: graphResults }, null, 2)
);

async function main() {
  const cards = deIds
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
      <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#38bdf8;text-transform:uppercase;">Chapter: Differential Equation</div>
      <h1 style="font-size:20px;margin:4px 0 16px 0;">Differential Equation — 5 Prototype Visualizations</h1>
      ${cards}
    </div></body></html>`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({ path: path.join(outDir, 'de-prototypes-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(outDir, 'de-prototypes-mobile.png'), fullPage: true });
    console.log('Captured DE prototype screenshots.');
  } finally {
    await browser.close();
  }
}

main().then(() => {
  if (!allPassed) process.exit(1);
});

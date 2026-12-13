import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const svgDir = path.resolve(__dirname, '../ankit_reso/frontend/lib/geometry/diagrams/output');
const report = JSON.parse(fs.readFileSync(path.join(svgDir, 'validation-report.json'), 'utf-8'));
const outDir = '/Users/saikumar/.gemini/antigravity/brain/901583b1-19c5-4f47-80f2-a794c071f010/scratch';
fs.mkdirSync(outDir, { recursive: true });

const questions = [
  {
    id: 'PROTO-CIRCLE-01',
    topic: 'Centre and Radius',
    q: 'A circle <i>C</i> has centre <i>O</i>(0, 0) and passes through <i>P</i>(2.8, 2.1). Find the radius <i>OP</i>.',
    opts: ['2.5', '3.5', '4.0', '4.5'],
    correct: 1,
    sol: '1. Radius = distance from O(0,0) to P(2.8, 2.1).<br>2. r = √(2.8² + 2.1²) = √(7.84 + 4.41) = √12.25 = 3.5.',
  },
  {
    id: 'PROTO-CIRCLE-02',
    topic: 'Tangent to a Circle',
    q: 'A tangent is drawn to the circle <i>x</i>² + <i>y</i>² = 9 at <i>P</i>(1.8, 2.4). What is the angle between radius <i>OP</i> and the tangent at <i>P</i>?',
    opts: ['45°', '60°', '90°', '120°'],
    correct: 2,
    sol: '1. Tangent at P(x₁, y₁) is xx₁ + yy₁ = r².<br>2. Radius OP is normal to the tangent at P, so ∠OPT = 90°.',
  },
  {
    id: 'PROTO-CIRCLE-03',
    topic: 'Chord & Perpendicular Bisector',
    q: 'For a circle of radius 4 centred at <i>O</i>(0, 0), chord <i>AB</i> joins <i>A</i>(-3.2, 2.4) and <i>B</i>(3.2, 2.4). Find perpendicular distance <i>OM</i>.',
    opts: ['1.8', '2.4', '3.2', '4.0'],
    correct: 1,
    sol: '1. Midpoint M of AB is ((−3.2 + 3.2)/2, (2.4 + 2.4)/2) = (0, 2.4).<br>2. Since OM ⊥ AB, perpendicular distance OM = 2.4.',
  },
  {
    id: 'PROTO-CIRCLE-04',
    topic: 'Secant Intersection',
    q: 'The line <i>y</i> = 0.75<i>x</i> + 1 intersects <i>x</i>² + <i>y</i>² = 12.25 at two distinct points <i>P</i> and <i>Q</i>. Which statement is true?',
    opts: ['Tangent to the circle', 'Secant intersecting at P and Q', 'Does not intersect', 'Passes through origin'],
    correct: 1,
    sol: '1. Distance from O(0,0) to 0.75x − y + 1 = 0 is d = 1 / √(0.75² + 1²) = 0.8.<br>2. Since d = 0.8 < r = 3.5, the line is a secant.',
  },
  {
    id: 'PROTO-CIRCLE-05',
    topic: 'Intersecting Circles',
    q: 'Circle <i>C</i>₁ has centre <i>O</i>₁(-1, 0), <i>r</i>₁ = 3, and <i>C</i>₂ has centre <i>O</i>₂(2.5, 0), <i>r</i>₂ = 2.5. Find distance <i>O</i>₁<i>O</i>₂.',
    opts: ['2.5', '3.0', '3.5', '5.5'],
    correct: 2,
    sol: '1. Distance O₁O₂ = |2.5 − (−1)| = 3.5.<br>2. Since |r₁ − r₂| = 0.5 < 3.5 < 5.5, they intersect at A and B.',
  },
];

function buildHtml(mode: 'admin' | 'student'): string {
  const cards = questions
    .map((item, idx) => {
      const svg = fs.readFileSync(path.join(svgDir, `${item.id}.svg`), 'utf-8');
      const meta = report.prototypes.find((p: { diagram_id: string }) => p.diagram_id === item.id);
      const badge =
        mode === 'admin'
          ? `<span style="background:rgba(16,185,129,0.15);border:1px solid rgba(16,185,129,0.35);color:#6ee7b7;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:600;">Validated · ${meta.circles}C / ${meta.points}P / ${meta.lines}L / ${meta.segments}S</span>`
          : '';
      const optsHtml = item.opts
        .map((o, oIdx) => {
          const letter = String.fromCharCode(65 + oIdx);
          const isCorr = mode === 'admin' && oIdx === item.correct;
          return `<div style="padding:10px 12px;border-radius:10px;border:1px solid ${
            isCorr ? 'rgba(16,185,129,0.5)' : '#1e293b'
          };background:${isCorr ? 'rgba(16,185,129,0.1)' : '#020617'};display:flex;align-items:center;gap:10px;font-size:13px;">
            <span style="width:22px;height:22px;border-radius:999px;background:${
              isCorr ? '#10b981' : '#1e293b'
            };color:${isCorr ? '#fff' : '#94a3b8'};display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;">${letter}</span>
            <span>${o}</span>
          </div>`;
        })
        .join('');

      return `<div style="background:#0f172a;border:1px solid #1e293b;border-radius:16px;padding:18px;margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
          <div>
            <span style="background:rgba(56,189,248,0.15);border:1px solid rgba(56,189,248,0.35);color:#7dd3fc;padding:3px 9px;border-radius:6px;font-size:11px;font-weight:700;">TEST ${idx + 1} · ${item.id}</span>
            <span style="color:#94a3b8;font-size:12px;margin-left:8px;">${item.topic}</span>
          </div>
          ${badge}
        </div>
        <div style="background:#020617;border:1px solid #1e293b;border-radius:12px;padding:14px;margin-bottom:12px;">
          <p style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#f1f5f9;">${item.q}</p>
          <div style="max-width:380px;width:100%;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">${svg}</div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:12px;">${optsHtml}</div>
        <div style="background:#020617;border:1px solid #1e293b;border-radius:10px;padding:10px 12px;font-size:12px;color:#cbd5e1;line-height:1.5;">
          <strong style="color:#38bdf8;">Verified Solution:</strong><br>${item.sol}
        </div>
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html>
  <html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Geometry Prototype (${mode})</title></head>
  <body style="margin:0;padding:24px;background:#020617;color:#f8fafc;font-family:ui-sans-serif,system-ui,sans-serif;">
    <div style="max-width:960px;margin:0 auto;">
      <div style="border-bottom:1px solid #1e293b;padding-bottom:14px;margin-bottom:20px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#38bdf8;text-transform:uppercase;">AdeptEduverse Mathematical Geometry Engine</div>
        <h1 style="margin:4px 0 0 0;font-size:22px;">Circle Chapter — 5 Prototype Diagrams (${mode === 'admin' ? 'Admin Preview' : 'Student View'})</h1>
      </div>
      ${cards}
    </div>
  </body></html>`;
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.setContent(buildHtml('admin'), { waitUntil: 'load' });
    await page.screenshot({ path: path.join(outDir, 'admin-preview-desktop.png'), fullPage: true });

    await page.setContent(buildHtml('student'), { waitUntil: 'load' });
    await page.screenshot({ path: path.join(outDir, 'student-preview-desktop.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(outDir, 'student-preview-mobile.png'), fullPage: true });

    console.log('Captured 3 prototype screenshots in:', outDir);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const svgDir = path.resolve(__dirname, '../ankit_reso/frontend/lib/geometry/diagrams/output');
const report = JSON.parse(fs.readFileSync(path.join(svgDir, 'aod-validation-report.json'), 'utf-8'));
const outDir = '/Users/saikumar/.gemini/antigravity/brain/901583b1-19c5-4f47-80f2-a794c071f010/scratch';
fs.mkdirSync(outDir, { recursive: true });

const questions = [
  {
    id: 'PROTO-AOD-01',
    topic: 'Tangent to a Parabola',
    q: 'Find the equation of the tangent to the parabola <i>y</i> = <i>x</i>² at <i>x</i> = 2.',
    opts: ['y = 2x', 'y = 4x − 4', 'y = 4x + 4', 'y = x + 2'],
    correct: 1,
    sol: '1. Given f(x) = x², differentiating gives dy/dx = 2x.<br>2. At x = 2, P = (2, 4) and slope m = 4.<br>3. Tangent: y − 4 = 4(x − 2) ⇒ y = 4x − 4.',
  },
  {
    id: 'PROTO-AOD-02',
    topic: 'Tangent and Normal',
    q: 'For the curve <i>y</i> = 0.5<i>x</i>² at <i>P</i>(2, 2), find the equations of the tangent and normal.',
    opts: ['y = 2x − 2, x + 2y = 6', 'y = x, x + y = 4', 'y = 2x + 2, x − 2y = 6', 'y = 4x − 6, x + 4y = 10'],
    correct: 0,
    sol: '1. dy/dx = x, so at P(2, 2), tangent slope m<sub>T</sub> = 2.<br>2. Normal slope m<sub>N</sub> = −1/2 = −0.5.<br>3. Tangent: y = 2x − 2; Normal: y − 2 = −0.5(x − 2) ⇒ x + 2y = 6.',
  },
  {
    id: 'PROTO-AOD-03',
    topic: 'Angle Between Curves',
    q: 'Find the acute angle of intersection between <i>y</i> = <i>x</i>² and <i>y</i> = √<i>x</i> at <i>P</i>(1, 1).',
    opts: ['tan⁻¹(1/2)', 'tan⁻¹(3/4)', 'tan⁻¹(4/3)', '90°'],
    correct: 1,
    sol: '1. At P(1, 1): m₁ = 2(1) = 2 and m₂ = 1/(2√1) = 0.5.<br>2. tan θ = |m₁ − m₂| / |1 + m₁m₂| = |2 − 0.5| / |1 + 1| = 1.5 / 2 = 3/4 ⇒ θ ≈ 36.9°.',
  },
  {
    id: 'PROTO-AOD-04',
    topic: 'Local Maxima and Minima',
    q: 'Find the local maximum and local minimum values of <i>f</i>(<i>x</i>) = <i>x</i>³ − 3<i>x</i>.',
    opts: ['Max 2, Min −2', 'Max 3, Min −3', 'Max 1, Min −1', 'Max 4, Min −4'],
    correct: 0,
    sol: "1. f'(x) = 3x² − 3 = 0 ⇒ x = ±1; f''(x) = 6x.<br>2. At x = −1, f''(−1) = −6 < 0 ⇒ Local Max = 2.<br>3. At x = 1, f''(1) = 6 > 0 ⇒ Local Min = −2.",
  },
  {
    id: 'PROTO-AOD-05',
    topic: 'Increasing & Decreasing Intervals',
    q: 'Identify the interval in which <i>f</i>(<i>x</i>) = <i>x</i>³ − 6<i>x</i>² + 9<i>x</i> + 1 is strictly decreasing.',
    opts: ['(−∞, 1)', '(1, 3)', '(3, ∞)', '(0, 4)'],
    correct: 1,
    sol: "1. f'(x) = 3x² − 12x + 9 = 3(x − 1)(x − 3).<br>2. f'(x) < 0 for x ∈ (1, 3), so f(x) is strictly decreasing on (1, 3) and increasing on (−∞, 1) ∪ (3, ∞).",
  },
];

function buildHtml(mode: 'admin' | 'student'): string {
  const cards = questions
    .map((item, idx) => {
      const svg = fs.readFileSync(path.join(svgDir, `${item.id}.svg`), 'utf-8');
      const meta = report.graphs.find((g: { diagram_id: string }) => g.diagram_id === item.id);
      const badge =
        mode === 'admin'
          ? `<span style="background:rgba(16,185,129,0.15);border:1px solid rgba(16,185,129,0.35);color:#6ee7b7;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:600;">Validated · ${meta.curves} Curve(s) / ${meta.lines} Line(s) / ${meta.points} Pt(s)</span>`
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
          <div style="max-width:460px;width:100%;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">${svg}</div>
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
  <title>AOD Prototype (${mode})</title></head>
  <body style="margin:0;padding:24px;background:#020617;color:#f8fafc;font-family:ui-sans-serif,system-ui,sans-serif;">
    <div style="max-width:960px;margin:0 auto;">
      <div style="border-bottom:1px solid #1e293b;padding-bottom:14px;margin-bottom:20px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#38bdf8;text-transform:uppercase;">AdeptEduverse Calculus &amp; Graph Engine · Chapter: Application of Derivative</div>
        <h1 style="margin:4px 0 0 0;font-size:22px;">AOD — 5 Prototype Graphs (${mode === 'admin' ? 'Admin Preview' : 'Student View'})</h1>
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
    await page.screenshot({ path: path.join(outDir, 'aod-admin-preview-desktop.png'), fullPage: true });

    await page.setContent(buildHtml('student'), { waitUntil: 'load' });
    await page.screenshot({ path: path.join(outDir, 'aod-student-preview-desktop.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(outDir, 'aod-student-preview-mobile.png'), fullPage: true });

    console.log('Captured 3 AOD prototype screenshots in:', outDir);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

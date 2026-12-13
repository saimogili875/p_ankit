import fs from 'node:fs';
import path from 'node:path';
import { resolveGeometryDiagram } from '../ankit_reso/frontend/lib/geometry/engine';
import { renderGeometrySceneToSvg } from '../ankit_reso/frontend/lib/geometry/svg-renderer';
import { GEOMETRY_DIAGRAM_REGISTRY } from '../ankit_reso/frontend/lib/geometry/registry';
import { validateQuestionV2, toLegacyQuestionText } from '../ankit_reso/frontend/lib/geometry/question-schema';
import type { GeometryDiagramSpec } from '../ankit_reso/frontend/lib/geometry/types';

const outDir = path.resolve(__dirname, '../ankit_reso/frontend/lib/geometry/diagrams/output');
fs.mkdirSync(outDir, { recursive: true });

let allPassed = true;
const report: Array<{
  diagram_id: string;
  valid: boolean;
  circles: number;
  points: number;
  lines: number;
  segments: number;
  angles: number;
  intersections: Record<string, [number, number][]>;
  issues: unknown[];
  svg_path: string;
}> = [];

for (const [id, spec] of GEOMETRY_DIAGRAM_REGISTRY.entries()) {
  const scene = resolveGeometryDiagram(spec);
  const errors = scene.issues.filter((i) => i.level === 'error');
  if (errors.length > 0) {
    allPassed = false;
    console.error(`[FAIL] ${id}:`, errors);
  } else {
    console.log(`[PASS] ${id}: ${scene.circles.size} circles, ${scene.points.size} pts, ${scene.lines.size} lines, ${scene.segments.size} segs, ${scene.angles.size} angles`);
  }

  const svg = renderGeometrySceneToSvg(scene);
  const svgPath = path.join(outDir, `${id}.svg`);
  fs.writeFileSync(svgPath, svg, 'utf-8');

  const intersectionObj: Record<string, [number, number][]> = {};
  for (const [k, v] of scene.intersections.entries()) {
    intersectionObj[k] = v.map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))]);
  }

  report.push({
    diagram_id: id,
    valid: errors.length === 0,
    circles: scene.circles.size,
    points: scene.points.size,
    lines: scene.lines.size,
    segments: scene.segments.size,
    angles: scene.angles.size,
    intersections: intersectionObj,
    issues: scene.issues,
    svg_path: svgPath,
  });
}

// Test general circle equation: x^2 + y^2 - 4x + 6y - 12 = 0 => g=-2, f=3, c=-12 => center (2,-3), r = sqrt(4+9+12) = 5
const generalCircleSpec: GeometryDiagramSpec = {
  schema_version: '1.0',
  diagram_id: 'TEST-GENERAL-CIRCLE',
  diagram_metadata: { chapter: 'Circle', topic: 'General Equation', description: 'x^2+y^2-4x+6y-12=0' },
  canvas: { width: 400, height: 400, aspect_ratio: '1:1' },
  coordinate_system: {
    type: 'cartesian',
    origin: [0, 0],
    x_min: -5,
    x_max: 9,
    y_min: -10,
    y_max: 4,
    equal_axis_scale: true,
    show_x_axis: true,
    show_y_axis: true,
    show_grid: false,
  },
  objects: [{ id: 'c_gen', type: 'circle', geometry: { general: { g: -2, f: 3, c: -12 } } }],
  rendering: { format: 'svg', responsive: true, preserve_aspect_ratio: true },
};
const genScene = resolveGeometryDiagram(generalCircleSpec);
const cGen = genScene.circles.get('c_gen');
if (!cGen || Math.abs(cGen.cx - 2) > 1e-6 || Math.abs(cGen.cy + 3) > 1e-6 || Math.abs(cGen.r - 5) > 1e-6) {
  allPassed = false;
  console.error('[FAIL] General circle equation calculation failed:', cGen);
} else {
  console.log('[PASS] General circle equation x^2+y^2-4x+6y-12=0 => center=(2,-3), r=5');
}

// Negative validation test: point not on circle
const invalidSpec: GeometryDiagramSpec = {
  schema_version: '1.0',
  diagram_id: 'TEST-INVALID-CONSTRAINT',
  diagram_metadata: { chapter: 'Circle', topic: 'Negative Test', description: 'Should fail validation' },
  canvas: { width: 400, height: 400, aspect_ratio: '1:1' },
  coordinate_system: {
    type: 'cartesian',
    origin: [0, 0],
    x_min: -5,
    x_max: 5,
    y_min: -5,
    y_max: 5,
    equal_axis_scale: true,
    show_x_axis: true,
    show_y_axis: true,
    show_grid: false,
  },
  objects: [
    { id: 'c1', type: 'circle', geometry: { center: [0, 0], radius: 3 } },
    { id: 'p_bad', type: 'point', geometry: { coordinates: [1, 1] } },
  ],
  constraints: [{ type: 'point_on_circle', object_1: 'p_bad', object_2: 'c1' }],
  rendering: { format: 'svg', responsive: true, preserve_aspect_ratio: true },
};
const invalidScene = resolveGeometryDiagram(invalidSpec);
if (invalidScene.issues.some((i) => i.code === 'CONSTRAINT_POINT_NOT_ON_CIRCLE' && i.object_id === 'p_bad')) {
  console.log('[PASS] Negative validation test caught CONSTRAINT_POINT_NOT_ON_CIRCLE with object_id=p_bad');
} else {
  allPassed = false;
  console.error('[FAIL] Negative validation test did not catch invalid point_on_circle');
}

// QuestionV2 validation + legacy conversion test
const sampleQ = validateQuestionV2(
  {
    schema_version: '2.0',
    question_id: 'CIRCLE-PROTO-TEST',
    metadata: { subject: 'Mathematics', chapter: 'Circle', difficulty: 'easy', question_type: 'single_correct' },
    content: {
      question_text: 'Find radius of circle with $O(0,0)$ and $P(2.8, 2.1)$.\n\n[[diagram:PROTO-CIRCLE-01]]',
      options: { A: '$2.5$', B: '$3.5$', C: '$4.0$', D: '$4.5$' },
    },
    answer: { correct_options: ['B'], answer_source: 'verified_manual', verification_status: 'verified' },
    solution: { steps: [{ step: 1, text: '$r = \\sqrt{2.8^2 + 2.1^2} = 3.5$.' }] },
    diagrams: [{ diagram_id: 'PROTO-CIRCLE-01', diagram_type: 'geometry', render_mode: 'svg' }],
    validation: { json_valid: true, latex_valid: true, diagram_valid: true, mathematics_verified: true },
  },
  GEOMETRY_DIAGRAM_REGISTRY
);
if (!sampleQ.valid) {
  allPassed = false;
  console.error('[FAIL] QuestionV2 validation failed:', sampleQ);
} else {
  console.log('[PASS] QuestionV2 validation & legacy mapping:', toLegacyQuestionText({
    schema_version: '2.0',
    question_id: 'CIRCLE-PROTO-TEST',
    metadata: { subject: 'Mathematics', chapter: 'Circle', difficulty: 'easy', question_type: 'single_correct' },
    content: {
      question_text: 'Find radius of circle with $O(0,0)$ and $P(2.8, 2.1)$.',
      options: { A: '$2.5$', B: '$3.5$', C: '$4.0$', D: '$4.5$' },
    },
    answer: { correct_options: ['B'], answer_source: 'verified_manual', verification_status: 'verified' },
    solution: { steps: [{ step: 1, text: '$r = \\sqrt{2.8^2 + 2.1^2} = 3.5$.' }] },
    diagrams: [{ diagram_id: 'PROTO-CIRCLE-01', diagram_type: 'geometry', render_mode: 'svg' }],
    validation: { json_valid: true, latex_valid: true, diagram_valid: true, mathematics_verified: true },
  }).question_text.includes('[[diagram:PROTO-CIRCLE-01]]'));
}

const reportPath = path.join(outDir, 'validation-report.json');
fs.writeFileSync(reportPath, JSON.stringify({ allPassed, generatedAt: new Date().toISOString(), prototypes: report }, null, 2));
console.log('Validation report written to:', reportPath);

if (!allPassed) process.exit(1);

import fs from 'node:fs';
import path from 'node:path';
import { resolveGeometryDiagram } from '../ankit_reso/frontend/lib/geometry/engine';
import { renderGeometrySceneToSvg } from '../ankit_reso/frontend/lib/geometry/svg-renderer';
import { GEOMETRY_DIAGRAM_REGISTRY } from '../ankit_reso/frontend/lib/geometry/registry';
import {
  validateMathExpressionSpec,
  type MathExpressionSpec,
} from '../ankit_reso/frontend/lib/geometry/expression-schema';
import type { GeometryDiagramSpec } from '../ankit_reso/frontend/lib/geometry/types';

const outDir = path.resolve(__dirname, '../ankit_reso/frontend/lib/geometry/diagrams/output');
fs.mkdirSync(outDir, { recursive: true });

const exprPath = path.resolve(
  __dirname,
  '../ankit_reso/frontend/lib/geometry/diagrams/aod-prototype-expressions.json'
);
const expressions = JSON.parse(fs.readFileSync(exprPath, 'utf-8')) as MathExpressionSpec[];

let allPassed = true;
const exprResults = expressions.map((expr) => {
  const res = validateMathExpressionSpec(expr);
  if (!res.valid) {
    allPassed = false;
    console.error(`[FAIL] Expression ${expr.expression_id}:`, res.errors);
  } else {
    console.log(`[PASS] Expression ${expr.expression_id} verified mathematically.`);
  }
  return res;
});

const aodIds = ['PROTO-AOD-01', 'PROTO-AOD-02', 'PROTO-AOD-03', 'PROTO-AOD-04', 'PROTO-AOD-05'];
const graphResults = aodIds.map((id) => {
  const spec = GEOMETRY_DIAGRAM_REGISTRY.get(id);
  if (!spec) {
    allPassed = false;
    throw new Error(`Missing diagram ${id}`);
  }
  const scene = resolveGeometryDiagram(spec);
  const errors = scene.issues.filter((i) => i.level === 'error');
  if (errors.length > 0) {
    allPassed = false;
    console.error(`[FAIL] Graph ${id}:`, errors);
  } else {
    console.log(
      `[PASS] Graph ${id}: ${scene.curves.size} curves, ${scene.lines.size} lines, ${scene.points.size} pts, ${scene.angles.size} angles`
    );
  }
  const svg = renderGeometrySceneToSvg(scene);
  const svgPath = path.join(outDir, `${id}.svg`);
  fs.writeFileSync(svgPath, svg, 'utf-8');
  return {
    diagram_id: id,
    valid: errors.length === 0,
    curves: scene.curves.size,
    lines: scene.lines.size,
    points: scene.points.size,
    angles: scene.angles.size,
    issues: scene.issues,
    svg_path: svgPath,
  };
});

// Negative test 1: Reject arbitrary code injection in expression parser
const maliciousExpr: MathExpressionSpec = {
  expression_id: 'TEST-NO-CODE-EXEC',
  function: { variable: 'x', expression: 'process.exit(1)' },
};
const malRes = validateMathExpressionSpec(maliciousExpr);
if (!malRes.valid) {
  console.log('[PASS] Safe parser rejected non-mathematical code expression:', malRes.errors[0]);
} else {
  allPassed = false;
  console.error('[FAIL] Safe parser should have rejected malicious expression');
}

// Negative test 2: Catch wrong local_max claim
const badCritSpec: GeometryDiagramSpec = {
  schema_version: '1.0',
  diagram_id: 'TEST-BAD-CRIT',
  diagram_metadata: { chapter: 'Application of Derivative', topic: 'Test', description: 'Bad local_max' },
  canvas: { width: 400, height: 300, aspect_ratio: '4:3' },
  coordinate_system: {
    type: 'cartesian',
    origin: [0, 0],
    x_min: -3,
    x_max: 3,
    y_min: -4,
    y_max: 4,
    equal_axis_scale: false,
    show_x_axis: true,
    show_y_axis: true,
    show_grid: false,
  },
  objects: [
    { id: 'c', type: 'function_graph', function: 'x^3 - 3*x' },
    { id: 'bad_max', type: 'critical_point', geometry: { function_id: 'c', at_x: 1, kind: 'local_max' } },
  ],
  rendering: { format: 'svg', responsive: true, preserve_aspect_ratio: true },
};
const badCritScene = resolveGeometryDiagram(badCritSpec);
if (badCritScene.issues.some((i) => i.code === 'INVALID_LOCAL_MAX' && i.object_id === 'bad_max')) {
  console.log('[PASS] Negative validation caught INVALID_LOCAL_MAX on local minimum x=1.');
} else {
  allPassed = false;
  console.error('[FAIL] Did not catch INVALID_LOCAL_MAX');
}

const reportPath = path.join(outDir, 'aod-validation-report.json');
fs.writeFileSync(
  reportPath,
  JSON.stringify({ allPassed, generatedAt: new Date().toISOString(), expressions: exprResults, graphs: graphResults }, null, 2)
);
console.log('AOD validation report written to:', reportPath);

if (!allPassed) process.exit(1);

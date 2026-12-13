import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium, type Locator, type Page } from 'playwright';

type OptionLetter = 'A' | 'B' | 'C' | 'D';

interface QuestionInput {
  chapter: string;
  course: string;
  batch: string;
  question_number?: string;
  source_pdf?: string;
  source_page?: number | string;
  source_section?: string;
  extraction_status?: string;
  difficulty: string;
  question_type: string;
  question: string;
  options?: Partial<Record<OptionLetter, string>>;
  correct_answer?: string | string[];
  answer?: unknown;
  solution: string;
  final_answer?: unknown;
  source_answer?: unknown;
}

interface SubmittedRecord {
  fingerprint: string;
  questionId: string;
  question_number?: string;
  chapter: string;
  course: string;
  batch: string;
  submittedAt: string;
}

interface FailedRecord {
  index: number;
  question_number?: string;
  chapter: string;
  error: string;
  failedAt: string;
}

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DEFAULT_INPUT_PATH = path.join(DATA_DIR, 'current-question.json');
const SUBMITTED_LEDGER_PATH = path.join(DATA_DIR, 'submitted-questions.json');
const UPDATED_LEDGER_PATH = path.join(DATA_DIR, 'updated-questions.json');
const FAILED_LEDGER_PATH = path.join(DATA_DIR, 'failed-submissions.json');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
const AUDIT_REPORT_PATH = path.join(DATA_DIR, 'audit-report.json');
const CHECKPOINT_PATH = path.join(DATA_DIR, 'checkpoint.json');

interface CheckpointState {
  completedIds: string[];
  pendingIds: string[];
  failedIds: string[];
  lastSuccessfulUpdate: string | null;
  currentBatch: number;
  authStatus: string;
  updatedAt: string;
}

function saveCheckpoint(state: CheckpointState): void {
  fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(state, null, 2) + '\n', 'utf-8');
}
const PROFILE_DIR = path.join(ROOT_DIR, '.playwright-profile');
const LOGIN_URL = 'https://www.adepteduverse.com/admin/login';
const TARGET_URL = 'https://www.adepteduverse.com/admin/questions';
const MAX_SESSION_MS = 60 * 60 * 1000; // 1 hour max session
const RAW_LATEX_LEAK_RE = /\\(?:frac|binom|sum|sqrt|int|begin\{|cdot|equiv|pmod|mathbb|left|right|cdots|dots)/;

function loadLocalEnv(): void {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function isDryRun(): boolean {
  // Safe by default: DRY_RUN is enabled unless explicitly set to 'false'
  return process.env.DRY_RUN !== 'false';
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function mapDifficulty(raw: string): 'EASY' | 'MEDIUM' | 'HARD' {
  const norm = normalizeText(raw);
  if (norm === 'easy') return 'EASY';
  if (norm === 'medium') return 'MEDIUM';
  if (norm === 'hard') return 'HARD';
  throw new Error(`Unsupported difficulty "${raw}". Expected Easy, Medium, or Hard.`);
}

function mapQuestionType(
  raw: string
): 'SINGLE' | 'MULTIPLE' | 'NUMERICAL' | 'multi_part_numerical' | 'symbolic_numerical' {
  const norm = normalizeText(raw);
  if (norm === 'single_correct' || norm === 'single') return 'SINGLE';
  if (norm === 'multiple_correct' || norm === 'multiple') return 'MULTIPLE';
  if (norm === 'numerical' || norm === 'integer') return 'NUMERICAL';
  if (norm === 'multi_part_numerical') return 'multi_part_numerical';
  if (norm === 'symbolic_numerical') return 'symbolic_numerical';
  throw new Error(
    `Unsupported question_type "${raw}". Expected single_correct, multiple_correct, numerical, multi_part_numerical, or symbolic_numerical.`
  );
}

function computeFingerprint(q: QuestionInput): string {
  const payload = JSON.stringify({
    course: normalizeText(q.course),
    batch: normalizeText(q.batch),
    chapter: normalizeText(q.chapter),
    question_number: q.question_number ? normalizeText(q.question_number) : '',
    question: q.question.trim(),
    options: q.options,
    correct_answer: q.correct_answer ?? q.answer ?? q.final_answer,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function readJsonInput(filePath: string, indexArg?: number): QuestionInput {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Question JSON file not found: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  const rawJson = JSON.parse(raw) as unknown;

  let parsed: Partial<QuestionInput>;
  if (Array.isArray(rawJson)) {
    const idx = indexArg ?? 0;
    if (idx < 0 || idx >= rawJson.length) {
      throw new Error(`Question index ${idx} out of range (0..${rawJson.length - 1}) in ${filePath}`);
    }
    parsed = rawJson[idx] as Partial<QuestionInput>;
  } else {
    parsed = rawJson as Partial<QuestionInput>;
  }

  const requiredStrings: Array<keyof QuestionInput> = [
    'chapter',
    'course',
    'batch',
    'difficulty',
    'question_type',
    'question',
    'solution',
  ];
  for (const key of requiredStrings) {
    if (typeof parsed[key] !== 'string' || !String(parsed[key]).trim()) {
      throw new Error(`Missing or empty required field "${key}" in ${filePath}`);
    }
  }

  const qType = mapQuestionType(parsed.question_type!);

  if (qType === 'NUMERICAL') {
    if (typeof parsed.correct_answer !== 'string' || !parsed.correct_answer.trim()) {
      throw new Error(`Numerical question requires a non-empty string "correct_answer" in ${filePath}`);
    }
  } else if (qType === 'multi_part_numerical') {
    const mp = parsed.answer ?? parsed.final_answer;
    if (!mp || typeof mp !== 'object') {
      throw new Error(`Multi-part numerical question requires "answer" or "final_answer" object in ${filePath}`);
    }
  } else if (qType === 'symbolic_numerical') {
    const sym = parsed.answer ?? parsed.final_answer;
    if (typeof sym !== 'string' || !sym.trim()) {
      throw new Error(`Symbolic numerical question requires a non-empty string "answer" in ${filePath}`);
    }
  } else {
    if (!parsed.options || typeof parsed.options !== 'object') {
      throw new Error(`Missing "options" object in ${filePath}`);
    }
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      if (typeof parsed.options[letter] !== 'string' || !parsed.options[letter]!.trim()) {
        throw new Error(`Missing or empty option "${letter}" in ${filePath}`);
      }
    }

    const answers = Array.isArray(parsed.correct_answer)
      ? parsed.correct_answer
      : typeof parsed.correct_answer === 'string'
      ? [parsed.correct_answer]
      : [];
    if (qType === 'SINGLE' && answers.length !== 1) {
      throw new Error(`Single choice question must have exactly 1 "correct_answer" in ${filePath}`);
    }
    if (qType === 'MULTIPLE' && answers.length < 1) {
      throw new Error(`Multiple choice question must have at least 1 "correct_answer" in ${filePath}`);
    }
    for (const ans of answers) {
      if (!['A', 'B', 'C', 'D'].includes(ans)) {
        throw new Error(`Invalid "correct_answer" entry "${ans}". Must be A, B, C, or D.`);
      }
    }
  }

  return parsed as QuestionInput;
}

function loadSubmittedLedger(): SubmittedRecord[] {
  if (!fs.existsSync(SUBMITTED_LEDGER_PATH)) {
    return [];
  }
  const raw = fs.readFileSync(SUBMITTED_LEDGER_PATH, 'utf-8');
  return JSON.parse(raw) as SubmittedRecord[];
}

function saveSubmittedRecord(record: SubmittedRecord): void {
  const ledger = loadSubmittedLedger();
  ledger.push(record);
  fs.writeFileSync(SUBMITTED_LEDGER_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf-8');
}

function loadUpdatedLedger(): SubmittedRecord[] {
  if (!fs.existsSync(UPDATED_LEDGER_PATH)) {
    return [];
  }
  const raw = fs.readFileSync(UPDATED_LEDGER_PATH, 'utf-8');
  return JSON.parse(raw) as SubmittedRecord[];
}

function saveUpdatedRecord(record: SubmittedRecord): void {
  const ledger = loadUpdatedLedger();
  ledger.push(record);
  fs.writeFileSync(UPDATED_LEDGER_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf-8');
}

function saveFailedRecord(record: FailedRecord): void {
  let list: FailedRecord[] = [];
  if (fs.existsSync(FAILED_LEDGER_PATH)) {
    try {
      list = JSON.parse(fs.readFileSync(FAILED_LEDGER_PATH, 'utf-8')) as FailedRecord[];
    } catch {
      list = [];
    }
  }
  list.push(record);
  fs.writeFileSync(FAILED_LEDGER_PATH, JSON.stringify(list, null, 2) + '\n', 'utf-8');
}

function validateBalancedLatexDelimiters(text: string, label: string): void {
  // Strip $$...$$ blocks first, then count remaining unescaped $
  const withoutBlock = text.replace(/\$\$[\s\S]*?\$\$/g, '');
  const unescapedDollars = withoutBlock.match(/(?<!\\)\$/g) ?? [];
  if (unescapedDollars.length % 2 !== 0) {
    throw new Error(`Pre-update validation failed: unbalanced $ delimiter in ${label}.`);
  }

  // Validate balanced curly braces inside every $...$ and $$...$$ math segment
  const mathSegments = text.match(/(\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\n])+\$)/g) ?? [];
  for (const seg of mathSegments) {
    let depth = 0;
    for (let i = 0; i < seg.length; i++) {
      if (seg[i] === '\\') {
        i++; // skip escaped character like \{ or \}
        continue;
      }
      if (seg[i] === '{') depth++;
      else if (seg[i] === '}') {
        depth--;
        if (depth < 0) {
          throw new Error(`Pre-update validation failed: unexpected '}' in ${label}.`);
        }
      }
    }
    if (depth !== 0) {
      throw new Error(`Pre-update validation failed: unclosed '{' in ${label}.`);
    }
  }
}

function validatePreUpdateBatch(
  items: Array<{ idx: number; input: QuestionInput; fingerprint: string; existingId: string }>
): void {
  const seenIds = new Set<string>();
  for (const item of items) {
    if (!item.existingId) {
      throw new Error(`Pre-update validation failed: missing ID for [${item.idx}] ${item.input.question_number ?? ''}.`);
    }
    if (seenIds.has(item.existingId)) {
      throw new Error(`Pre-update validation failed: duplicate question ID ${item.existingId}.`);
    }
    seenIds.add(item.existingId);
    validateBalancedLatexDelimiters(item.input.question, `${item.input.question_number ?? item.idx} question`);
    validateBalancedLatexDelimiters(item.input.solution, `${item.input.question_number ?? item.idx} solution`);
    if (item.input.options) {
      for (const [k, v] of Object.entries(item.input.options)) {
        if (v) validateBalancedLatexDelimiters(v, `${item.input.question_number ?? item.idx} option ${k}`);
      }
    }
  }
  console.log(`[PRE-UPDATE] Validated ${items.length} record(s), all IDs unique & LaTeX delimiters balanced.`);
}

interface ServerQuestionRecord {
  id: string;
  question_text: string;
  solution_text: string;
  question_type: string;
  difficulty: string;
  chapter?: string | null;
  subject?: number | string | null;
  numerical_lower_bound?: string | number | null;
  numerical_upper_bound?: string | number | null;
  multi_part_answers?: Record<string, number | string> | Array<number | string> | null;
  symbolic_answer?: string;
  options?: Array<{ id?: string; option_text?: string; is_correct?: boolean }>;
}

async function fetchQuestionRecordById(page: Page, questionId: string): Promise<ServerQuestionRecord> {
  const res = await page.evaluate(async (id) => {
    const r = await fetch(`/api/admin-panel/questions/${id}/`, { credentials: 'include' });
    return { ok: r.ok, status: r.status, data: r.ok ? await r.json() : await r.text() };
  }, questionId);
  if (!res.ok) {
    throw new Error(`Failed to fetch question ${questionId} (HTTP ${res.status}): ${String(res.data)}`);
  }
  return res.data as ServerQuestionRecord;
}

function saveSnapshotIfMissing(questionId: string, record: ServerQuestionRecord, input: QuestionInput): void {
  fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
  const snapPath = path.join(SNAPSHOTS_DIR, `${questionId}.json`);
  if (fs.existsSync(snapPath)) return;
  const snapshot = {
    questionId,
    question_number: input.question_number,
    capturedAt: new Date().toISOString(),
    before: record,
    intended: {
      question_text: input.question.trim(),
      solution_text: input.solution.trim(),
      options: input.options ?? {},
    },
  };
  fs.writeFileSync(snapPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf-8');
}

function inputUsesLatex(input: QuestionInput): boolean {
  const parts = [
    input.question,
    input.solution,
    ...(input.options ? Object.values(input.options) : []),
  ];
  return parts.some((p) => typeof p === 'string' && p.includes('$'));
}

async function findExistingQuestionOnServer(page: Page, questionText: string): Promise<string | null> {
  const snippet = questionText.trim().slice(0, 50);
  if (!snippet) return null;

  const searchInput = page.getByPlaceholder('Search problem text...');
  if (!(await searchInput.isVisible().catch(() => false))) {
    return null;
  }

  const [res] = await Promise.all([
    page
      .waitForResponse(
        (r) => r.url().includes('/admin-panel/questions') && r.request().method() === 'GET',
        { timeout: 10_000 }
      )
      .catch(() => null),
    searchInput.fill(snippet),
  ]);

  let matchedId: string | null = null;
  if (res && res.ok()) {
    try {
      const data = (await res.json()) as
        | Array<{ id?: string | number; question_text?: string }>
        | { results?: Array<{ id?: string | number; question_text?: string }> };
      const list = Array.isArray(data) ? data : data.results ?? [];
      const targetNorm = normalizeText(questionText);
      const hit = list.find((q) => normalizeText(q.question_text || '') === targetNorm);
      if (hit?.id !== undefined) {
        matchedId = String(hit.id);
      }
    } catch {
      // Ignore JSON parse errors
    }
  }

  await searchInput.fill('').catch(() => {});
  return matchedId;
}

async function waitForQuestionsPageReady(page: Page, timeoutMs = 15_000): Promise<boolean> {
  const addBtn = page.getByRole('button', { name: 'Add Question' });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const url = page.url();
    if (url.endsWith('/admin') || url.endsWith('/admin/')) {
      const qbLink = page.locator('a[href="/admin/questions"]:visible').first();
      if ((await qbLink.count()) > 0) {
        await qbLink.click().catch(() => {});
        await page.waitForTimeout(800);
        continue;
      }
    }
    if (url.includes('/admin/questions')) {
      const addVisible = await addBtn.isVisible().catch(() => false);
      const treeLoading = await page.getByText('Loading library tree...').isVisible().catch(() => false);
      if (addVisible && !treeLoading) {
        // Confirm URL stays on /admin/questions for 1s (no pending redirect to /admin/login)
        await page.waitForTimeout(1_000);
        if (page.url().includes('/admin/questions') && (await addBtn.isVisible().catch(() => false))) {
          return true;
        }
      }
    }
    await page.waitForTimeout(500);
  }
  return false;
}

async function ensureAuthenticated(page: Page): Promise<void> {
  if (!page.url().includes('adepteduverse.com/admin')) {
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
  }

  // Wait briefly to see if /admin/questions settles cleanly or redirects to /admin/login -> /admin
  if (await waitForQuestionsPageReady(page, 6_000)) {
    console.log('[AUTH] Admin questions page ready.\n');
    return;
  }

  // If /admin/login auto-redirected to /admin, navigate via Question Bank link
  if (page.url().endsWith('/admin') || page.url().endsWith('/admin/')) {
    const qbLink = page.locator('a[href="/admin/questions"]:visible').first();
    if ((await qbLink.count()) > 0) {
      await qbLink.click();
      if (await waitForQuestionsPageReady(page, 10_000)) {
        console.log('[AUTH] Admin questions page ready.\n');
        return;
      }
    }
  }

  const envEmail = process.env.ADMIN_EMAIL;
  const envPassword = process.env.ADMIN_PASSWORD;

  if (envEmail && envPassword) {
    console.log('[AUTH] Opening /admin/login and signing in with configured environment credentials...');
    if (!page.url().includes('/admin/login')) {
      await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
    }

    const emailInput = page.getByPlaceholder('admin@adepteduverse.com');
    const passwordInput = page.getByPlaceholder('Enter your password');
    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});

    // If already signed in, /admin/login auto-redirects to /admin; skip filling the form
    if (!page.url().includes('/admin/login')) {
      if (!(await waitForQuestionsPageReady(page, 15_000))) {
        throw new Error(`Expected /admin/questions after auto-redirect, got ${page.url()}`);
      }
      console.log('[AUTH] Authenticated admin session verified.\n');
      return;
    }

    await emailInput.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(500);
    await emailInput.fill(envEmail);
    await passwordInput.fill(envPassword);

    const rememberBox = page.getByRole('checkbox');
    if ((await rememberBox.count()) > 0 && !(await rememberBox.isChecked())) {
      await rememberBox.check();
    }

    const signInBtn = page.getByRole('button', { name: 'Sign in' });
    await signInBtn.click();

    // Wait for either redirect off /admin/login OR a visible login error/lockout message
    const errorBanner = page.locator('div.text-rose-300, p.text-rose-300, div.bg-rose-500\\/10').first();
    const outcome = await Promise.race([
      page
        .waitForURL((u) => !u.pathname.includes('/login'), { timeout: 25_000 })
        .then(() => 'REDIRECTED' as const),
      errorBanner
        .waitFor({ state: 'visible', timeout: 25_000 })
        .then(() => 'ERROR' as const),
    ]).catch(() => 'TIMEOUT' as const);

    if (outcome === 'ERROR') {
      const errText = (await errorBanner.innerText().catch(() => 'Login failed.')).trim();
      throw new Error(`Admin login failed on /admin/login: ${errText}`);
    }
    if (outcome === 'TIMEOUT') {
      throw new Error('Admin login timed out waiting for redirect off /admin/login.');
    }

    // Wait for /admin dashboard to settle, then navigate to /admin/questions
    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});

    if (!page.url().includes('/admin/questions')) {
      const qbLink = page.locator('a[href="/admin/questions"]:visible').first();
      if ((await qbLink.count()) > 0) {
        await qbLink.click();
        await page.waitForURL('**/admin/questions**', { timeout: 15_000 }).catch(() => {});
      }
      if (!page.url().includes('/admin/questions')) {
        await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
      }
    }

    if (!(await waitForQuestionsPageReady(page, 25_000))) {
      throw new Error(`Expected /admin/questions to be ready after login, got ${page.url()}`);
    }
    console.log('[AUTH] Authenticated admin session verified.\n');
    return;
  }

  const addBtn = page.getByRole('button', { name: 'Add Question' });
  console.log('\n[AUTH REQUIRED] Please log in manually in the opened browser window.');
  console.log('Waiting up to 5 minutes for login to complete...');

  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const afterUrl = page.url();
    const isAuthPage =
      afterUrl.includes('/login') ||
      afterUrl.includes('/sign-in') ||
      afterUrl.includes('/forgot-password') ||
      afterUrl.includes('/reset-password');

    if (!isAuthPage) {
      if (!afterUrl.includes('/admin/questions')) {
        const qbLink = page.getByRole('link', { name: 'Question Bank' });
        if (await qbLink.isVisible().catch(() => false)) {
          await qbLink.click();
        } else {
          await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
        }
      }
      const visible = await addBtn
        .waitFor({ state: 'visible', timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
      if (visible) {
        await page
          .getByText('Loading library tree...')
          .waitFor({ state: 'hidden', timeout: 10_000 })
          .catch(() => {});
        await page.waitForTimeout(1_000);
        if (page.url().includes('/admin/questions') && (await addBtn.isVisible().catch(() => false))) {
          console.log('[AUTH] Admin questions page ready.\n');
          return;
        }
      }
    }

    await page.waitForTimeout(1_500);
  }

  throw new Error('Timed out waiting for manual login to /admin/questions.');
}

async function selectLocationInModal(page: Page, input: QuestionInput): Promise<void> {
  const modalHeading = page.getByRole('heading', {
    name: 'New Question: Pick Course > Class > Subject > Chapter',
  });
  await modalHeading.waitFor({ state: 'visible', timeout: 10_000 });

  const searchInput = page.getByPlaceholder('Search courses...');
  await searchInput.waitFor({ state: 'visible', timeout: 15_000 });

  // Wait for courses list to finish loading
  const modal = modalHeading.locator('xpath=ancestor::div[contains(@class,"max-w-2xl")]');
  const courseButtons = modal.locator('div.grid button');
  await courseButtons.first().waitFor({ state: 'visible', timeout: 15_000 });
  const courseCount = await courseButtons.count();
  if (courseCount === 0) {
    throw new Error('No courses found in LocationPickerModal.');
  }

  const courseTitles: string[] = [];
  for (let i = 0; i < courseCount; i++) {
    courseTitles.push((await courseButtons.nth(i).innerText()).trim());
  }

  const normCourse = normalizeText(input.course);
  const normBatch = normalizeText(input.batch);

  // Prefer a course matching both course & batch (e.g. "JEE Mains and Advanced – Dropper"),
  // otherwise match course name alone (where batch is a Class node inside the tree).
  let matchedCourseIdx = courseTitles.findIndex(
    (t) => normalizeText(t).includes(normCourse) && normalizeText(t).includes(normBatch)
  );
  if (matchedCourseIdx === -1) {
    matchedCourseIdx = courseTitles.findIndex((t) => normalizeText(t).includes(normCourse));
  }
  if (matchedCourseIdx === -1) {
    throw new Error(
      `Could not find course matching "${input.course}" (batch "${input.batch}"). Available courses: ${courseTitles.join(', ')}`
    );
  }

  console.log(`[STEP 3] Selecting course: "${courseTitles[matchedCourseIdx]}"`);
  await courseButtons.nth(matchedCourseIdx).click();

  // Wait for Class > Subject > Chapter tree to finish loading.
  // Note: LocationPickerModal's useEffect depends on loadTreeForCourse (which depends on activeCourseTitle),
  // so on the first click it resets activeCourseId back to '' right after /tree responds.
  // If the course list reappears, clicking the course a second time keeps the tree open.
  const classButtonsLocator = modal.locator('button', { hasText: /\(\d+\s+subjects?\)/i });
  const emptyTreeMsg = modal.getByText('No eligible classes selected on this course yet.');
  await Promise.race([
    classButtonsLocator.first().waitFor({ state: 'visible', timeout: 5_000 }),
    emptyTreeMsg.waitFor({ state: 'visible', timeout: 5_000 }),
  ]).catch(() => {});

  if ((await classButtonsLocator.count()) === 0 && (await courseButtons.nth(matchedCourseIdx).isVisible().catch(() => false))) {
    console.log('[STEP 3] Course picker reset after first click; clicking course once more...');
    await courseButtons.nth(matchedCourseIdx).click();
    await Promise.race([
      classButtonsLocator.first().waitFor({ state: 'visible', timeout: 15_000 }),
      emptyTreeMsg.waitFor({ state: 'visible', timeout: 15_000 }),
    ]).catch(() => {});
  }

  const classHeaderButtons = classButtonsLocator;
  const classCount = await classHeaderButtons.count();
  if (classCount === 0) {
    await page.screenshot({ path: path.join(DATA_DIR, 'debug-location-modal.png') }).catch(() => {});
    const modalText = await modal.innerText().catch(() => '');
    throw new Error(
      `No classes found under course "${courseTitles[matchedCourseIdx]}". Modal text:\n${modalText}`
    );
  }

  const classNames: string[] = [];
  for (let i = 0; i < classCount; i++) {
    classNames.push((await classHeaderButtons.nth(i).innerText()).trim());
  }

  // Find class matching batch (e.g. "Dropper") or fallback if batch was in course title and only 1 class exists
  let matchedClassIdx = classNames.findIndex((c) => normalizeText(c).includes(normBatch));
  if (matchedClassIdx === -1 && classCount === 1) {
    matchedClassIdx = 0;
  }
  if (matchedClassIdx === -1) {
    throw new Error(
      `Could not find batch/class matching "${input.batch}" in course "${courseTitles[matchedCourseIdx]}". Available classes: ${classNames.join(', ')}`
    );
  }

  const targetClassBtn = classHeaderButtons.nth(matchedClassIdx);
  const classCard = targetClassBtn.locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  console.log(`[STEP 3] Using class/batch: "${classNames[matchedClassIdx].replace(/\s+/g, ' ')}"`);

  // Expand the class if its subject list is not currently visible
  const hasSubjectBtn = (await classCard.getByRole('button', { name: 'Chapter' }).count()) > 0;
  if (!hasSubjectBtn) {
    await targetClassBtn.click();
    await classCard.getByRole('button', { name: 'Chapter' }).first().waitFor({ state: 'visible', timeout: 5_000 });
  }

  // Ensure all subjects in this class are expanded so chapters are visible
  const subjectCards = classCard.locator('div.ml-2');
  const subjectCount = await subjectCards.count();
  for (let s = 0; s < subjectCount; s++) {
    const subjCard = subjectCards.nth(s);
    const hasChaptersBody = (await subjCard.locator('div.grid.grid-cols-1.gap-1 button').count()) > 0;
    if (!hasChaptersBody) {
      await subjCard.locator('button').first().click();
    }
  }

  // Find chapter button inside this class matching input.chapter
  const chapterButtons = classCard.locator('div.grid.grid-cols-1.gap-1 button');
  const chapterCount = await chapterButtons.count();
  if (chapterCount === 0) {
    throw new Error(`No chapters found under class "${classNames[matchedClassIdx]}".`);
  }

  const chapterNames: string[] = [];
  for (let i = 0; i < chapterCount; i++) {
    chapterNames.push((await chapterButtons.nth(i).innerText()).trim());
  }

  const normChapter = normalizeText(input.chapter);
  let matchedChapterIdx = chapterNames.findIndex((ch) => normalizeText(ch) === normChapter);
  if (matchedChapterIdx === -1) {
    matchedChapterIdx = chapterNames.findIndex(
      (ch) => normalizeText(ch).includes(normChapter) || normChapter.includes(normalizeText(ch))
    );
  }
  if (matchedChapterIdx === -1) {
    // Create the missing chapter under Mathematics (or the sole subject in this class) via "+ Chapter"
    const mathSubj =
      subjectCards.filter({ hasText: /Mathematics/i }).first();
    const targetSubjCard = (await mathSubj.count()) > 0 ? mathSubj : subjectCards.first();
    if ((await targetSubjCard.count()) === 0) {
      throw new Error(`Could not find chapter "${input.chapter}" and no subject exists in "${classNames[matchedClassIdx]}".`);
    }
    console.log(`[STEP 4] Chapter "${input.chapter}" not found; creating via "+ Chapter"...`);
    await targetSubjCard.getByRole('button', { name: 'Chapter' }).click();
    const newChapInput = targetSubjCard.getByPlaceholder(/New chapter in/i);
    await newChapInput.waitFor({ state: 'visible', timeout: 5_000 });
    await newChapInput.fill(input.chapter.trim());
    await targetSubjCard.getByRole('button', { name: 'Add', exact: true }).click();
    const createdBtn = targetSubjCard.locator('div.grid.grid-cols-1.gap-1 button', { hasText: input.chapter.trim() }).first();
    await createdBtn.waitFor({ state: 'visible', timeout: 15_000 });
    await createdBtn.click();
  } else {
    console.log(`[STEP 4] Selecting chapter: "${chapterNames[matchedChapterIdx]}"`);
    await chapterButtons.nth(matchedChapterIdx).click();
  }

  const confirmBtn = modal.getByRole('button', { name: 'Confirm Location' });
  await confirmBtn.waitFor({ state: 'visible', timeout: 5_000 });
  if (await confirmBtn.isDisabled()) {
    throw new Error('Confirm Location button remained disabled after clicking chapter.');
  }
  await confirmBtn.click();
}

async function fillAndValidateQuestionForm(page: Page, input: QuestionInput): Promise<Locator> {
  const formHeading = page.getByRole('heading', { name: 'Create New Question' });
  await formHeading.waitFor({ state: 'visible', timeout: 10_000 });
  const modal = formHeading.locator('xpath=ancestor::div[contains(@class,"max-w-3xl")]');

  // 1. Question Type
  const qType = mapQuestionType(input.question_type);
  const typeButtonLabel =
    qType === 'SINGLE'
      ? 'Single'
      : qType === 'MULTIPLE'
      ? 'Multiple'
      : qType === 'NUMERICAL'
      ? 'Numerical'
      : qType === 'multi_part_numerical'
      ? 'Multi-Part'
      : 'Symbolic';
  await modal.getByRole('button', { name: typeButtonLabel, exact: true }).click();

  // 2. Difficulty Level
  const diffValue = mapDifficulty(input.difficulty);
  const difficultySelect = modal
    .locator('label', { hasText: 'Difficulty Level' })
    .locator('xpath=following-sibling::select[1]');
  await difficultySelect.selectOption(diffValue);

  // 3. Question Text (preserving LaTeX/math formatting verbatim)
  const questionTextarea = modal.getByPlaceholder(/Enter question problem statement/i);
  await questionTextarea.fill(input.question.trim());

  // 4. Answer Options (SINGLE / MULTIPLE) or Numerical Bound (NUMERICAL)
  if (qType === 'SINGLE' || qType === 'MULTIPLE') {
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      const optInput = modal.getByPlaceholder(new RegExp(`^Option ${letter} text`, 'i'));
      await optInput.waitFor({ state: 'visible', timeout: 5_000 });
      await optInput.fill(input.options![letter]!.trim());
    }

    // 5. Correct Answer selector button(s) ("A", "B", "C", "D")
    const correctList = Array.isArray(input.correct_answer)
      ? input.correct_answer
      : [input.correct_answer!];
    for (const letter of correctList) {
      const correctBtn = modal
        .locator('div.space-y-2\\.5 button', { hasText: new RegExp(`^${letter}$`) })
        .first();
      await correctBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await correctBtn.click();
    }
  } else if (qType === 'multi_part_numerical') {
    const mpObj = (input.answer ?? input.final_answer) as Record<string, number | string>;
    const entries = Object.entries(mpObj);
    const addPartBtn = modal.getByRole('button', { name: /Add Part/i });
    const labelInputs = modal.locator('input[placeholder^="part_"]');
    while ((await labelInputs.count()) < entries.length) {
      await addPartBtn.click();
    }
    const valueInputs = modal.locator('input[placeholder="Numeric value"]');
    for (let i = 0; i < entries.length; i++) {
      await labelInputs.nth(i).fill(entries[i][0]);
      await valueInputs.nth(i).fill(String(entries[i][1]));
    }
  } else if (qType === 'symbolic_numerical') {
    const symVal = String(input.answer ?? input.final_answer ?? '').trim();
    const symInput = modal.getByPlaceholder(/\\frac\{52!\}/i);
    await symInput.waitFor({ state: 'visible', timeout: 5_000 });
    await symInput.fill(symVal);
  } else {
    const numValue = String(input.correct_answer).trim();
    const lowerInput = modal
      .locator('label', { hasText: 'Lower Bound / Exact Answer' })
      .locator('xpath=following-sibling::input[1]');
    await lowerInput.waitFor({ state: 'visible', timeout: 5_000 });
    await lowerInput.fill(numValue);
  }

  // 6. Step-by-step Solution Text
  const solutionTextarea = modal.getByPlaceholder(/Detailed derivation or reasoning/i);
  await solutionTextarea.fill(input.solution.trim());

  // STEP 9: Validate all entered fields before saving
  const selectedLabelVisible = await modal
    .getByText(/Selected:/i)
    .isVisible()
    .catch(() => false);
  const academicSelects = modal.locator('select');
  const chapterSelectValue = await academicSelects.nth(3).inputValue().catch(() => '');

  if (!selectedLabelVisible && !chapterSelectValue) {
    throw new Error('Validation failed: Chapter is not selected in QuestionFormModal.');
  }

  const enteredQuestion = await questionTextarea.inputValue();
  if (enteredQuestion !== input.question.trim()) {
    throw new Error('Validation failed: Question text does not match JSON input.');
  }

  if (qType === 'SINGLE' || qType === 'MULTIPLE') {
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      const optInput = modal.getByPlaceholder(new RegExp(`^Option ${letter} text`, 'i'));
      const val = await optInput.inputValue();
      if (val !== input.options![letter]!.trim()) {
        throw new Error(`Validation failed: Option ${letter} does not match JSON input.`);
      }
    }

    const correctList = Array.isArray(input.correct_answer)
      ? input.correct_answer
      : [input.correct_answer];
    for (const letter of correctList) {
      const correctBtn = modal
        .locator('div.space-y-2\\.5 button', { hasText: new RegExp(`^${letter}$`) })
        .first();
      const cls = (await correctBtn.getAttribute('class')) || '';
      const isMarkedCorrect = cls.includes('bg-blue-600') || cls.includes('bg-purple-600');
      if (!isMarkedCorrect) {
        throw new Error(
          `Validation failed: Correct answer "${letter}" is not highlighted as selected.`
        );
      }
    }
  } else {
    const expectedNum = String(input.correct_answer).trim();
    const lowerInput = modal
      .locator('label', { hasText: 'Lower Bound / Exact Answer' })
      .locator('xpath=following-sibling::input[1]');
    const enteredNum = await lowerInput.inputValue();
    if (enteredNum !== expectedNum) {
      throw new Error(
        `Validation failed: Numerical answer "${enteredNum}" does not match "${expectedNum}".`
      );
    }
  }

  const enteredSolution = await solutionTextarea.inputValue();
  if (enteredSolution !== input.solution.trim()) {
    throw new Error('Validation failed: Solution text does not match JSON input.');
  }

  const enteredDifficulty = await difficultySelect.inputValue();
  if (enteredDifficulty !== diffValue) {
    throw new Error(`Validation failed: Difficulty is "${enteredDifficulty}", expected "${diffValue}".`);
  }

  // Validate KaTeX rendering in the "Preview Math & Images" tab before saving
  const previewBtn = modal.getByRole('button', { name: 'Preview Math & Images' });
  await previewBtn.click();
  await modal.getByText('Question Statement Preview').waitFor({ state: 'visible', timeout: 5_000 });

  const katexErrors = await modal.locator('.katex-error').count();
  if (katexErrors > 0) {
    throw new Error(`KaTeX preview validation failed: found ${katexErrors} .katex-error element(s).`);
  }

  if (inputUsesLatex(input)) {
    const katexCount = await modal.locator('.katex').count();
    if (katexCount === 0) {
      throw new Error('KaTeX preview validation failed: expected rendered .katex elements, found 0.');
    }
  }

  const previewText = await modal.innerText();
  const leaked = previewText.match(RAW_LATEX_LEAK_RE);
  if (leaked) {
    throw new Error(`KaTeX preview validation failed: raw LaTeX command "${leaked[0]}" visible in preview.`);
  }

  await modal.getByRole('button', { name: 'Edit', exact: true }).click();
  await questionTextarea.waitFor({ state: 'visible', timeout: 5_000 });

  console.log('[STEP 9] All form fields and KaTeX preview validated successfully.');
  return modal;
}

function extractPlainSearchSnippet(text: string): string {
  // Pick the longest plain-text segment (outside $...$ math) so it matches rendered DOM text
  const segments = text
    .split(/\$[^$]*\$/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  if (segments.length > 0) {
    segments.sort((a, b) => b.length - a.length);
    return segments[0].slice(0, 45);
  }
  return text.trim().slice(0, 45);
}

async function verifySavedQuestionCard(page: Page, input: QuestionInput, expectedId?: string): Promise<void> {
  // Wait for fetchQuestionsAndCounts() & fetchTree() to finish refreshing the list after save
  await page
    .getByText('Loading library tree...')
    .waitFor({ state: 'hidden', timeout: 15_000 })
    .catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});

  const cards = page.locator('div.space-y-3 > div.p-4.rounded-xl');
  let targetCard = cards.first();

  if (expectedId) {
    // Locate exact card by database ID via a fresh filtered or current list query
    const res = await page.evaluate(async (id) => {
      const r = await fetch(`/api/admin-panel/questions/${id}/`, { credentials: 'include' });
      return r.ok ? await r.json() : null;
    }, expectedId);
    if (!res || String(res.id) !== expectedId) {
      throw new Error(`Post-save verification failed: record ${expectedId} not found via API.`);
    }
    // Find the card matching the exact rendered text of the updated question
    const snippet = extractPlainSearchSnippet(input.question);
    if (snippet) {
      // Wait for at least one card with .katex (when input uses LaTeX) matching the snippet
      if (inputUsesLatex(input)) {
        targetCard = cards.filter({ hasText: snippet }).filter({ has: page.locator('.katex') }).first();
      } else {
        targetCard = cards.filter({ hasText: snippet }).first();
      }
    }
  } else {
    const snippet = extractPlainSearchSnippet(input.question);
    if (snippet) {
      targetCard = cards.filter({ hasText: snippet }).first();
    }
  }
  await targetCard.waitFor({ state: 'visible', timeout: 15_000 });

  const cardUsesLatex = /\$[^$\n]+\$|\$\$[\s\S]+?\$\$/.test(
    [input.question, ...Object.values(input.options ?? {})].join('\n')
  );
  if (cardUsesLatex) {
    await targetCard.locator('.katex').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  }

  const cardKatexErrors = await targetCard.locator('.katex-error').count();
  if (cardKatexErrors > 0) {
    throw new Error(`Post-save validation failed: ${cardKatexErrors} .katex-error element(s) on card.`);
  }

  if (cardUsesLatex) {
    const katexCount = await targetCard.locator('.katex').count();
    if (katexCount === 0) {
      throw new Error('Post-save validation failed: expected rendered .katex on saved question card.');
    }
  }

  const qType = mapQuestionType(input.question_type);
  if (qType === 'SINGLE' || qType === 'MULTIPLE') {
    const expectedCorrect = Array.isArray(input.correct_answer)
      ? input.correct_answer
      : [input.correct_answer];
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      const badge = targetCard.locator(`span.rounded-full:text-is("${letter}")`).first();
      await badge.waitFor({ state: 'visible', timeout: 5_000 });
      const cls = (await badge.getAttribute('class')) || '';
      const isHighlighted = cls.includes('bg-emerald-500');
      if (expectedCorrect.includes(letter) && !isHighlighted) {
        throw new Error(`Post-save validation failed: option ${letter} is not marked correct on card.`);
      }
    }
  }

  // Expand "View Solution & Explanation" and verify solution rendering
  const viewSolBtn = targetCard.getByRole('button', { name: /View Solution & Explanation/i });
  await viewSolBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await viewSolBtn.click();
  await targetCard.getByRole('button', { name: /Hide Solution/i }).waitFor({ state: 'visible', timeout: 5_000 });

  const solKatexErrors = await targetCard.locator('.katex-error').count();
  if (solKatexErrors > 0) {
    throw new Error(`Post-save solution validation failed: ${solKatexErrors} .katex-error element(s).`);
  }

  const cardText = await targetCard.innerText();
  const leaked = cardText.match(RAW_LATEX_LEAK_RE);
  if (leaked) {
    throw new Error(`Post-save validation failed: raw LaTeX "${leaked[0]}" visible on saved card.`);
  }

  // Check KaTeX CSS is active and no horizontal overflow on the card
  const layoutCheck = await targetCard.evaluate((el) => {
    const katexEl = el.querySelector('.katex');
    const hasCss = !katexEl || window.getComputedStyle(katexEl).fontSize !== '';
    const overflow = el.scrollWidth > el.clientWidth + 4;
    return { hasCss, overflow };
  });
  if (!layoutCheck.hasCss) {
    throw new Error('Post-save validation failed: KaTeX CSS styles appear missing.');
  }
  if (layoutCheck.overflow) {
    throw new Error('Post-save validation failed: horizontal overflow detected on question card.');
  }

  console.log('[STEP 11] Post-save KaTeX, options, correct answer & solution verified.');
}

async function processSingleQuestion(
  page: Page,
  input: QuestionInput,
  fingerprint: string,
  dryRun: boolean
): Promise<void> {
  if (!page.url().includes('/admin/questions')) {
    const qbLink = page.getByRole('link', { name: 'Question Bank' });
    if (await qbLink.isVisible().catch(() => false)) {
      await qbLink.click();
    } else {
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    }
    await page.getByRole('button', { name: 'Add Question' }).waitFor({ state: 'visible', timeout: 15_000 });
  }

  // Check if this exact question already exists on the server before opening the form
  const existingServerId = await findExistingQuestionOnServer(page, input.question);
  if (existingServerId) {
    saveSubmittedRecord({
      fingerprint,
      questionId: existingServerId,
      question_number: input.question_number,
      chapter: input.chapter,
      course: input.course,
      batch: input.batch,
      submittedAt: new Date().toISOString(),
    });
    console.log(
      `\n[SKIPPED - ALREADY EXISTS] Question "${input.question_number ?? ''}" is already in the database (ID: ${existingServerId}). Recorded in ledger.`
    );
    return;
  }

  // STEP 2: Click top-right Add Question button (wait for hydration/networkidle and retry if needed)
  console.log(`[STEP 2] Clicking Add Question button (${input.question_number ?? 'single'})...`);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  const addQuestionBtn = page.getByRole('button', { name: 'Add Question' });
  const locationModalHeading = page.getByRole('heading', {
    name: 'New Question: Pick Course > Class > Subject > Chapter',
  });
  await addQuestionBtn.waitFor({ state: 'visible', timeout: 15_000 });
  for (let attempt = 1; attempt <= 4; attempt++) {
    await addQuestionBtn.click();
    const opened = await locationModalHeading
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    if (opened) break;
    if (attempt < 4) {
      await page.waitForTimeout(2_000);
    }
  }

  // STEP 3 & 4: Select Course, Batch/Class, and Chapter in LocationPickerModal
  await selectLocationInModal(page, input);

  // STEP 5–9: Fill form fields and validate
  const modal = await fillAndValidateQuestionForm(page, input);

  if (dryRun) {
    const screenshotPath = path.join(DATA_DIR, 'last-dry-run.png');
    await page.screenshot({ path: screenshotPath });
    console.log('\n[DRY_RUN] Form filled and validated. Skipping Save Question.');
    console.log(`[DRY_RUN] Screenshot saved to: ${screenshotPath}`);
    if (process.env.HOLD_OPEN === 'true') {
      console.log('[DRY_RUN] Browser left open for manual inspection. Close the browser window when done.');
      await page.waitForEvent('close', { timeout: 600_000 }).catch(() => {});
    } else {
      console.log('[DRY_RUN] To actually save this question, run: DRY_RUN=false npm run enter-question');
    }
    return;
  }

  // STEP 10: Save the question and capture API response
  console.log('[STEP 10] Saving question...');
  const saveButton = modal.getByRole('button', { name: 'Save Question' });

  const [apiResponse] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/admin-panel/questions') &&
        res.request().method() === 'POST',
      { timeout: 30_000 }
    ),
    saveButton.click(),
  ]);

  if (!apiResponse.ok()) {
    const bodyText = await apiResponse.text().catch(() => '');
    throw new Error(
      `Save failed with HTTP ${apiResponse.status()} ${apiResponse.statusText()}: ${bodyText}`
    );
  }

  const createdData = (await apiResponse.json()) as { id?: string | number };
  const createdId = createdData?.id ? String(createdData.id) : 'unknown';

  // STEP 11: Verify UI confirmation, wait for list refresh, record ID immediately to prevent duplicates, then verify card
  const refreshPromise = page
    .waitForResponse(
      (res) =>
        res.url().includes('/admin-panel/questions') &&
        !res.url().includes('/counts') &&
        !res.url().includes('/tree') &&
        res.request().method() === 'GET' &&
        res.ok(),
      { timeout: 10_000 }
    )
    .catch(() => null);
  await page
    .getByText('Question created successfully.')
    .waitFor({ state: 'visible', timeout: 10_000 });
  await refreshPromise;
  await page.waitForTimeout(700);
  await page
    .getByRole('heading', { name: 'Create New Question' })
    .waitFor({ state: 'hidden', timeout: 5_000 })
    .catch(() => {});

  saveSubmittedRecord({
    fingerprint,
    questionId: createdId,
    question_number: input.question_number,
    chapter: input.chapter,
    course: input.course,
    batch: input.batch,
    submittedAt: new Date().toISOString(),
  });

  await verifySavedQuestionCard(page, input);

  console.log(`\n[SUCCESS] Question "${input.question_number ?? ''}" created and verified! ID: ${createdId}`);
}

function findLedgerMatch(ledger: SubmittedRecord[], input: QuestionInput, fingerprint: string): SubmittedRecord | undefined {
  return ledger.find(
    (r) =>
      r.fingerprint === fingerprint ||
      (Boolean(input.question_number) &&
        r.question_number === input.question_number &&
        normalizeText(r.chapter) === normalizeText(input.chapter) &&
        normalizeText(r.course) === normalizeText(input.course) &&
        normalizeText(r.batch) === normalizeText(input.batch))
  );
}

async function launchBrowserSession(): Promise<{ context: import('playwright').BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1440, height: 900 },
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page };
}

async function updateSingleQuestion(
  page: Page,
  input: QuestionInput,
  questionId: string,
  fingerprint: string,
  dryRun: boolean
): Promise<void> {
  if (!page.url().includes('/admin/questions')) {
    const qbLink = page.locator('a[href="/admin/questions"]:visible').first();
    if ((await qbLink.count()) > 0) {
      await qbLink.click();
    } else {
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    }
    await waitForQuestionsPageReady(page, 15_000);
  }

  // Snapshot & verify exact database record before opening Edit modal
  const beforeRecord = await fetchQuestionRecordById(page, questionId);
  if (String(beforeRecord.id) !== questionId) {
    throw new Error(`ID mismatch: expected ${questionId}, got ${beforeRecord.id}`);
  }
  if (beforeRecord.question_type !== mapQuestionType(input.question_type)) {
    throw new Error(
      `Type mismatch for ${questionId}: DB has ${beforeRecord.question_type}, JSON has ${input.question_type}`
    );
  }
  if (beforeRecord.difficulty !== mapDifficulty(input.difficulty)) {
    throw new Error(
      `Difficulty mismatch for ${questionId}: DB has ${beforeRecord.difficulty}, JSON has ${input.difficulty}`
    );
  }
  // Concurrent modification protection: if a snapshot exists, verify DB record has not diverged externally
  const snapPath = path.join(SNAPSHOTS_DIR, `${questionId}.json`);
  if (fs.existsSync(snapPath)) {
    const snap = JSON.parse(fs.readFileSync(snapPath, 'utf-8')) as {
      before?: { question_text?: string };
      intended?: { question_text?: string };
    };
    const dbQ = (beforeRecord.question_text || '').trim();
    const beforeQ = (snap.before?.question_text || '').trim();
    const intendedQ = (snap.intended?.question_text || '').trim();
    if (dbQ !== beforeQ && dbQ !== intendedQ) {
      throw new Error(
        `Concurrent modification conflict for ${questionId}: DB record changed externally since snapshot.`
      );
    }
  }
  saveSnapshotIfMissing(questionId, beforeRecord, input);

  // Search by plain-text snippet so the target card is on page 1
  const snippet = extractPlainSearchSnippet(beforeRecord.question_text || input.question);
  const searchInput = page.getByPlaceholder('Search problem text...');
  await searchInput.waitFor({ state: 'visible', timeout: 10_000 });

  const [searchRes] = await Promise.all([
    page
      .waitForResponse(
        (r) =>
          r.url().includes('/admin-panel/questions') &&
          r.url().includes('q=') &&
          !r.url().includes('counts') &&
          !r.url().includes('tree') &&
          r.request().method() === 'GET',
        { timeout: 15_000 }
      )
      .catch(() => null),
    searchInput.fill(snippet),
  ]);

  if (!searchRes || !searchRes.ok()) {
    throw new Error(`Failed to search for question ${input.question_number ?? questionId}`);
  }

  const searchJson = (await searchRes.json()) as
    | Array<{ id?: string | number }>
    | { results?: Array<{ id?: string | number }> };
  const rows = Array.isArray(searchJson) ? searchJson : searchJson.results ?? [];
  const cardIndex = rows.findIndex((r) => String(r.id) === questionId);
  if (cardIndex === -1) {
    throw new Error(
      `Verification failed: Question ID ${questionId} (${input.question_number ?? ''}) not found in search results for "${snippet}".`
    );
  }

  // Wait for the filtered list DOM to show the exact target snippet before opening the card menu
  const cards = page.locator('div.space-y-3 > div.p-4.rounded-xl');
  const targetCard = snippet
    ? cards.filter({ hasText: snippet }).first()
    : cards.nth(cardIndex);
  await targetCard.waitFor({ state: 'visible', timeout: 10_000 });

  // Open "..." menu -> Edit
  const actionsBtn = targetCard.getByRole('button', { name: 'Question actions' });
  const editMenuBtn = targetCard.getByRole('button', { name: 'Edit' });
  await actionsBtn.click();
  await editMenuBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await editMenuBtn.click();

  const editHeading = page.getByRole('heading', { name: 'Edit Question' });
  await editHeading.waitFor({ state: 'visible', timeout: 10_000 });
  const modal = editHeading.locator('xpath=ancestor::div[contains(@class,"max-w-3xl")]');

  // Verify Edit modal opened the exact record before overwriting fields
  const questionTextarea = modal.getByPlaceholder(/Enter question problem statement/i);
  const currentModalQuestion = (await questionTextarea.inputValue()).trim();
  if (currentModalQuestion !== (beforeRecord.question_text || '').trim()) {
    throw new Error(
      `Modal record mismatch for ${questionId}: modal text does not match fetched DB record.`
    );
  }

  // Update Question Text, Options (formatting only), and Solution Text — preserve type/difficulty/location/correct_answer
  await questionTextarea.fill(input.question.trim());

  const qType = mapQuestionType(input.question_type);
  if (qType === 'SINGLE' || qType === 'MULTIPLE') {
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      const optInput = modal.getByPlaceholder(new RegExp(`^Option ${letter} text`, 'i'));
      await optInput.waitFor({ state: 'visible', timeout: 5_000 });
      await optInput.fill(input.options![letter]!.trim());
    }
  }

  const solutionTextarea = modal.getByPlaceholder(/Detailed derivation or reasoning/i);
  await solutionTextarea.fill(input.solution.trim());

  // Validate KaTeX preview before clicking Update Question
  await modal.getByRole('button', { name: 'Preview Math & Images' }).click();
  await modal.getByText('Question Statement Preview').waitFor({ state: 'visible', timeout: 5_000 });

  const katexErrors = await modal.locator('.katex-error').count();
  if (katexErrors > 0) {
    throw new Error(`KaTeX preview failed for ${input.question_number ?? questionId}: ${katexErrors} error(s).`);
  }
  if (inputUsesLatex(input)) {
    const katexCount = await modal.locator('.katex').count();
    if (katexCount === 0) {
      throw new Error(`KaTeX preview failed for ${input.question_number ?? questionId}: 0 .katex elements.`);
    }
  }
  const previewText = await modal.innerText();
  const leaked = previewText.match(RAW_LATEX_LEAK_RE);
  if (leaked) {
    throw new Error(`KaTeX preview leaked raw LaTeX "${leaked[0]}" for ${input.question_number ?? questionId}.`);
  }

  await modal.getByRole('button', { name: 'Edit', exact: true }).click();
  await questionTextarea.waitFor({ state: 'visible', timeout: 5_000 });

  if (dryRun) {
    console.log(`[DRY_RUN] Edit form validated for ${input.question_number ?? questionId}. Skipping Update.`);
    return;
  }

  console.log(`[STEP 10] Updating question ${input.question_number ?? ''} (${questionId})...`);
  const updateBtn = modal.getByRole('button', { name: 'Update Question' });
  const [putRes] = await Promise.all([
    page
      .waitForResponse(
        (res) =>
          res.url().includes(`/admin-panel/questions/${questionId}`) &&
          res.request().method() === 'PUT',
        { timeout: 30_000 }
      )
      .catch(() => null),
    updateBtn.click(),
  ]);

  if (!putRes) {
    // Safe timeout handling: inspect server record before assuming failure or retrying
    const afterCheck = await fetchQuestionRecordById(page, questionId);
    if (afterCheck.question_text.trim() !== input.question.trim()) {
      throw new Error(`Update timed out for ${questionId} and server record was not updated.`);
    }
    console.warn(`[TIMEOUT RECOVERY] PUT response timed out, but DB record ${questionId} is updated.`);
  } else if (!putRes.ok()) {
    const body = await putRes.text().catch(() => '');
    throw new Error(`Update failed with HTTP ${putRes.status()}: ${body}`);
  } else {
    // API payload validation: verify PUT preserved protected fields
    const sentPayload = putRes.request().postDataJSON() as Record<string, unknown> | null;
    if (sentPayload) {
      if (sentPayload.question_type !== beforeRecord.question_type) {
        throw new Error(`Payload check failed: question_type changed from ${beforeRecord.question_type}`);
      }
      if (sentPayload.difficulty !== beforeRecord.difficulty) {
        throw new Error(`Payload check failed: difficulty changed from ${beforeRecord.difficulty}`);
      }
      if (sentPayload.chapter !== beforeRecord.chapter) {
        throw new Error(`Payload check failed: chapter changed from ${beforeRecord.chapter}`);
      }
    }
  }

  await page
    .getByText('Question updated successfully.')
    .waitFor({ state: 'visible', timeout: 10_000 });
  await editHeading.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});

  // Re-filter by the updated plain-text snippet so the refreshed list shows the updated card
  const newSnippet = extractPlainSearchSnippet(input.question);
  if (newSnippet !== snippet) {
    await searchInput.fill(newSnippet);
  }

  // Verify rendered card + expanded solution
  await verifySavedQuestionCard(page, input, questionId);

  if (input.question_number === 'A-1') {
    const shotPath = path.join(DATA_DIR, 'last-update-a1.png');
    await page.screenshot({ path: shotPath });
    console.log(`[SCREENSHOT] Saved ${shotPath}`);
  }

  // Clear search input for next item
  await searchInput.fill('');
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});

  saveUpdatedRecord({
    fingerprint,
    questionId,
    question_number: input.question_number,
    chapter: input.chapter,
    course: input.course,
    batch: input.batch,
    submittedAt: new Date().toISOString(),
  });

  console.log(`[SUCCESS] Updated and verified "${input.question_number ?? ''}" (ID: ${questionId})`);
}

async function main(): Promise<void> {
  loadLocalEnv();
  const args = process.argv.slice(2);
  let fileArg: string | undefined;
  let indexArg: number | undefined;
  let runAll = false;
  let updateMode = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--index' && args[i + 1] !== undefined) {
      indexArg = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === '--all') {
      runAll = true;
    } else if (args[i] === '--update') {
      updateMode = true;
    } else if (!args[i].startsWith('--') && !fileArg) {
      fileArg = args[i];
    }
  }

  const inputPath = fileArg ? path.resolve(fileArg) : DEFAULT_INPUT_PATH;
  const dryRun = isDryRun();

  console.log(
    `=== Adept Eduverse Question ${updateMode ? 'Update' : 'Entry'} (${dryRun ? 'DRY_RUN' : 'LIVE SAVE'}) ===`
  );
  console.log(
    `Reading question(s) from: ${inputPath}${updateMode ? ' [--update]' : ''}${runAll ? ' [--all]' : indexArg !== undefined ? ` [index ${indexArg}]` : ''}`
  );

  let queue: Array<{ idx: number; input: QuestionInput; fingerprint: string; existingId?: string }> = [];
  const submittedLedger = loadSubmittedLedger();
  const updatedLedger = loadUpdatedLedger();

  if (runAll) {
    const rawArr = JSON.parse(fs.readFileSync(inputPath, 'utf-8')) as unknown;
    if (!Array.isArray(rawArr)) {
      throw new Error(`--all requires a JSON array in ${inputPath}`);
    }
    for (let i = 0; i < rawArr.length; i++) {
      const input = readJsonInput(inputPath, i);
      const fingerprint = computeFingerprint(input);
      if (updateMode) {
        const alreadyUpdated = findLedgerMatch(updatedLedger, input, fingerprint);
        if (alreadyUpdated) {
          console.log(`[SKIP - ALREADY UPDATED] [${i}] ${input.question_number ?? ''} (ID: ${alreadyUpdated.questionId})`);
          continue;
        }
        const existing = findLedgerMatch(submittedLedger, input, fingerprint);
        if (!existing) {
          throw new Error(`Cannot update [${i}] ${input.question_number ?? ''}: no existing ID in submitted-questions.json`);
        }
        queue.push({ idx: i, input, fingerprint, existingId: existing.questionId });
      } else {
        const existing = findLedgerMatch(submittedLedger, input, fingerprint);
        if (existing) {
          console.log(
            `[SKIP - IN LEDGER] [${i}] ${input.question_number ?? ''} already saved (ID: ${existing.questionId})`
          );
          continue;
        }
        queue.push({ idx: i, input, fingerprint });
      }
    }
    if (queue.length === 0) {
      console.log(`All questions in this file have already been ${updateMode ? 'updated' : 'submitted'}.`);
      return;
    }
    console.log(`Queued ${queue.length} question(s) to process one at a time.`);
  } else {
    const input = readJsonInput(inputPath, indexArg);
    const fingerprint = computeFingerprint(input);
    if (updateMode) {
      const existing = findLedgerMatch(submittedLedger, input, fingerprint);
      if (!existing) {
        throw new Error(`Cannot update ${input.question_number ?? ''}: no existing ID in submitted-questions.json`);
      }
      queue = [{ idx: indexArg ?? 0, input, fingerprint, existingId: existing.questionId }];
    } else {
      const existing = findLedgerMatch(submittedLedger, input, fingerprint);
      if (existing) {
        throw new Error(
          `Duplicate submission blocked! This exact question was already saved on ${existing.submittedAt} (Question ID: ${existing.questionId}).`
        );
      }
      queue = [{ idx: indexArg ?? 0, input, fingerprint }];
    }
  }

async function runFinalDatabaseAudit(
  page: Page,
  items: Array<{ idx: number; input: QuestionInput; existingId: string }>
): Promise<void> {
  console.log(`\n[AUDIT] Auditing ${items.length} database records against intended KaTeX content...`);
  const auditResults: Array<{
    question_number?: string;
    questionId: string;
    idPreserved: boolean;
    typePreserved: boolean;
    difficultyPreserved: boolean;
    questionUpdated: boolean;
    solutionUpdated: boolean;
    correctOptionsCount: number;
  }> = [];

  for (const item of items) {
    const rec = await fetchQuestionRecordById(page, item.existingId);
    const qOk = rec.question_text.trim() === item.input.question.trim();
    const sOk = rec.solution_text.trim() === item.input.solution.trim();
    const tOk = rec.question_type === mapQuestionType(item.input.question_type);
    const dOk = rec.difficulty === mapDifficulty(item.input.difficulty);
    const correctCount = (rec.options ?? []).filter((o) => o.is_correct).length;

    if (!qOk || !sOk || !tOk || !dOk) {
      throw new Error(
        `[AUDIT FAILED] ${item.input.question_number ?? item.existingId}: qOk=${qOk}, sOk=${sOk}, tOk=${tOk}, dOk=${dOk}`
      );
    }

    auditResults.push({
      question_number: item.input.question_number,
      questionId: item.existingId,
      idPreserved: String(rec.id) === item.existingId,
      typePreserved: tOk,
      difficultyPreserved: dOk,
      questionUpdated: qOk,
      solutionUpdated: sOk,
      correctOptionsCount: correctCount,
    });
  }

  fs.writeFileSync(AUDIT_REPORT_PATH, JSON.stringify(auditResults, null, 2) + '\n', 'utf-8');
  console.log(`[AUDIT] All ${auditResults.length} records verified! Report saved to ${AUDIT_REPORT_PATH}`);
}

  if (updateMode) {
    validatePreUpdateBatch(
      queue.map((q) => ({ idx: q.idx, input: q.input, fingerprint: q.fingerprint, existingId: q.existingId ?? '' }))
    );
  }

  let { context, page } = await launchBrowserSession();

  try {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        console.log(`[NAV] ${frame.url()}`);
      }
    });

    // STEP 1: Open /admin/questions once (auto-login via env/.env or manual login)
    await ensureAuthenticated(page);
    const sessionDeadline = Date.now() + MAX_SESSION_MS;

    const completedIds: string[] = [];
    const failedIds: string[] = [];
    const pendingIds = queue.map((q) => q.existingId ?? q.input.question_number ?? String(q.idx));

    for (const item of queue) {
      const itemKey = item.existingId ?? item.input.question_number ?? String(item.idx);
      if (Date.now() >= sessionDeadline) {
        console.warn('\n[SESSION LIMIT] 1-hour session limit reached. Closing Chromium gracefully.');
        break;
      }
      // Safe crash recovery: if Chromium crashed/closed unexpectedly, relaunch without duplicating submitted questions
      const browserDisconnected = context.browser() && !context.browser()!.isConnected();
      if (browserDisconnected || page.isClosed()) {
        console.warn('\n[RECOVERY] Browser session disconnected. Relaunching persistent context...');
        await context.close().catch(() => {});
        ({ context, page } = await launchBrowserSession());
        await ensureAuthenticated(page);
      }

      // If auth expired mid-run, stop and report instead of repeatedly retrying login
      const currentUrl = page.url();
      if (currentUrl.includes('/login') || currentUrl.includes('/sign-in')) {
        throw new Error(`Authentication expired mid-run (redirected to ${currentUrl}). Stopping upload.`);
      }

      console.log(`\n--- Processing [${item.idx}] ${item.input.question_number ?? ''} (${item.input.question_type}) ---`);
      try {
        if (updateMode) {
          await updateSingleQuestion(page, item.input, item.existingId!, item.fingerprint, dryRun);
        } else {
          await processSingleQuestion(page, item.input, item.fingerprint, dryRun);
        }
        completedIds.push(itemKey);
        const pIdx = pendingIds.indexOf(itemKey);
        if (pIdx !== -1) pendingIds.splice(pIdx, 1);
        saveCheckpoint({
          completedIds: [...completedIds],
          pendingIds: [...pendingIds],
          failedIds: [...failedIds],
          lastSuccessfulUpdate: itemKey,
          currentBatch: 1,
          authStatus: 'authenticated',
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        failedIds.push(itemKey);
        saveCheckpoint({
          completedIds: [...completedIds],
          pendingIds: [...pendingIds],
          failedIds: [...failedIds],
          lastSuccessfulUpdate: completedIds[completedIds.length - 1] ?? null,
          currentBatch: 1,
          authStatus: page.url().includes('/login') ? 'expired' : 'authenticated',
          updatedAt: new Date().toISOString(),
        });
        const msg = err instanceof Error ? err.message : String(err);
        saveFailedRecord({
          index: item.idx,
          question_number: item.input.question_number,
          chapter: item.input.chapter,
          error: msg,
          failedAt: new Date().toISOString(),
        });
        throw err;
      }
    }
    if (updateMode && runAll && !dryRun) {
      const allRecords = JSON.parse(fs.readFileSync(inputPath, 'utf-8')) as unknown[];
      const auditItems = allRecords.map((_, idx) => {
        const inp = readJsonInput(inputPath, idx);
        const fp = computeFingerprint(inp);
        const match = findLedgerMatch(submittedLedger, inp, fp);
        if (!match) {
          throw new Error(`Audit error: missing ID for [${idx}] ${inp.question_number ?? ''}`);
        }
        return { idx, input: inp, existingId: match.questionId };
      });
      await runFinalDatabaseAudit(page, auditItems);
    }
  } catch (err) {
    const pages = context.pages();
    if (pages[0] && !pages[0].isClosed()) {
      await pages[0].screenshot({ path: path.join(DATA_DIR, 'last-error.png') }).catch(() => {});
      console.error(`[DEBUG] Error URL: ${pages[0].url()}`);
    }
    throw err;
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('\n[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});

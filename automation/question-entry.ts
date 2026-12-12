import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium, type Locator, type Page } from 'playwright';

interface QuestionInput {
  chapter: string;
  course: string;
  batch: string;
  question_number?: string;
  difficulty: string;
  question_type: string;
  question: string;
  options: Record<'A' | 'B' | 'C' | 'D', string>;
  correct_answer: 'A' | 'B' | 'C' | 'D';
  solution: string;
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

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DEFAULT_INPUT_PATH = path.join(DATA_DIR, 'current-question.json');
const SUBMITTED_LEDGER_PATH = path.join(DATA_DIR, 'submitted-questions.json');
const PROFILE_DIR = path.join(ROOT_DIR, '.playwright-profile');
const TARGET_URL = 'https://www.adepteduverse.com/admin/questions';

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

function mapQuestionType(raw: string): 'SINGLE' | 'MULTIPLE' | 'NUMERICAL' {
  const norm = normalizeText(raw);
  if (norm === 'single_correct' || norm === 'single') return 'SINGLE';
  if (norm === 'multiple_correct' || norm === 'multiple') return 'MULTIPLE';
  if (norm === 'numerical' || norm === 'integer') return 'NUMERICAL';
  throw new Error(
    `Unsupported question_type "${raw}". Expected single_correct, multiple_correct, or numerical.`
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
    correct_answer: q.correct_answer,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function readJsonInput(filePath: string): QuestionInput {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Question JSON file not found: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<QuestionInput>;

  const requiredStrings: Array<keyof QuestionInput> = [
    'chapter',
    'course',
    'batch',
    'difficulty',
    'question_type',
    'question',
    'correct_answer',
    'solution',
  ];
  for (const key of requiredStrings) {
    if (typeof parsed[key] !== 'string' || !String(parsed[key]).trim()) {
      throw new Error(`Missing or empty required field "${key}" in ${filePath}`);
    }
  }

  if (!parsed.options || typeof parsed.options !== 'object') {
    throw new Error(`Missing "options" object in ${filePath}`);
  }
  for (const letter of ['A', 'B', 'C', 'D'] as const) {
    if (typeof parsed.options[letter] !== 'string' || !parsed.options[letter].trim()) {
      throw new Error(`Missing or empty option "${letter}" in ${filePath}`);
    }
  }

  if (!['A', 'B', 'C', 'D'].includes(parsed.correct_answer!)) {
    throw new Error(
      `Invalid "correct_answer": "${parsed.correct_answer}". Must be one of A, B, C, D.`
    );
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

async function ensureAuthenticated(page: Page): Promise<void> {
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });

  const addBtn = page.getByRole('button', { name: 'Add Question' });
  const alreadyLoggedIn = await addBtn
    .waitFor({ state: 'visible', timeout: 8_000 })
    .then(() => true)
    .catch(() => false);

  if (alreadyLoggedIn) {
    console.log('[AUTH] Admin questions page ready.\n');
    return;
  }

  console.log('\n[AUTH REQUIRED] Please log in manually in the opened browser window.');
  console.log('Waiting up to 5 minutes for login to complete...');

  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const currentUrl = page.url();
    const isAuthPage =
      currentUrl.includes('/login') ||
      currentUrl.includes('/sign-in') ||
      currentUrl.includes('/forgot-password') ||
      currentUrl.includes('/reset-password');

    if (!isAuthPage) {
      if (!currentUrl.includes('/admin/questions')) {
        await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
      }
      const visible = await addBtn
        .waitFor({ state: 'visible', timeout: 3_000 })
        .then(() => true)
        .catch(() => false);
      if (visible) {
        console.log('[AUTH] Admin questions page ready.\n');
        return;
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
  await page.waitForFunction(
    () => {
      const inputEl = document.querySelector('input[placeholder="Search courses..."]');
      if (!inputEl) return false;
      const container = inputEl.closest('div')?.parentElement;
      return container ? container.querySelectorAll('button').length > 0 : false;
    },
    undefined,
    { timeout: 15_000 }
  );

  // Find all course buttons inside the course list grid
  const courseButtons = modal.locator('div.grid button');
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
    matchedChapterIdx = chapterNames.findIndex((ch) => normalizeText(ch).includes(normChapter));
  }
  if (matchedChapterIdx === -1) {
    throw new Error(
      `Could not find chapter "${input.chapter}". Available chapters: ${chapterNames.join(', ')}`
    );
  }

  console.log(`[STEP 4] Selecting chapter: "${chapterNames[matchedChapterIdx]}"`);
  await chapterButtons.nth(matchedChapterIdx).click();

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
    qType === 'SINGLE' ? 'Single' : qType === 'MULTIPLE' ? 'Multiple' : 'Numerical';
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

  // 4. Four Answer Options (for SINGLE / MULTIPLE)
  if (qType === 'SINGLE' || qType === 'MULTIPLE') {
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      const optInput = modal.getByPlaceholder(new RegExp(`^Option ${letter} text`, 'i'));
      await optInput.waitFor({ state: 'visible', timeout: 5_000 });
      await optInput.fill(input.options[letter].trim());
    }

    // 5. Correct Answer selector button ("A", "B", "C", "D")
    const correctBtn = modal
      .locator('div.space-y-2\\.5 button', { hasText: new RegExp(`^${input.correct_answer}$`) })
      .first();
    await correctBtn.waitFor({ state: 'visible', timeout: 5_000 });
    await correctBtn.click();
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
      if (val !== input.options[letter].trim()) {
        throw new Error(`Validation failed: Option ${letter} does not match JSON input.`);
      }
    }

    const correctBtn = modal
      .locator('div.space-y-2\\.5 button', { hasText: new RegExp(`^${input.correct_answer}$`) })
      .first();
    const cls = (await correctBtn.getAttribute('class')) || '';
    const isMarkedCorrect = cls.includes('bg-blue-600') || cls.includes('bg-purple-600');
    if (!isMarkedCorrect) {
      throw new Error(
        `Validation failed: Correct answer "${input.correct_answer}" is not highlighted as selected.`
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

  console.log('[STEP 9] All form fields validated successfully.');
  return modal;
}

async function main(): Promise<void> {
  const inputPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_INPUT_PATH;
  const dryRun = isDryRun();

  console.log(`=== Adept Eduverse Question Entry (${dryRun ? 'DRY_RUN' : 'LIVE SAVE'}) ===`);
  console.log(`Reading question from: ${inputPath}`);

  const input = readJsonInput(inputPath);
  const fingerprint = computeFingerprint(input);

  // Prevent duplicate submission
  const ledger = loadSubmittedLedger();
  const existing = ledger.find((r) => r.fingerprint === fingerprint);
  if (existing) {
    throw new Error(
      `Duplicate submission blocked! This exact question was already saved on ${existing.submittedAt} (Question ID: ${existing.questionId}).`
    );
  }

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1440, height: 900 },
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());

    // STEP 1: Open /admin/questions (with manual login pause if needed)
    await ensureAuthenticated(page);

    // STEP 2: Click top-right Add Question button (retry once if clicked before React hydration)
    console.log('[STEP 2] Clicking Add Question button...');
    const addQuestionBtn = page.getByRole('button', { name: 'Add Question' });
    const locationModalHeading = page.getByRole('heading', {
      name: 'New Question: Pick Course > Class > Subject > Chapter',
    });
    await addQuestionBtn.click();
    const opened = await locationModalHeading
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) {
      await page.waitForTimeout(1_000);
      await addQuestionBtn.click();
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
      console.log('[DRY_RUN] To actually save this question, run: DRY_RUN=false npm run enter-question');
      return;
    }

    // STEP 10: Save the question and capture API response
    console.log('[STEP 10] Saving question...');
    const saveButton = modal.getByRole('button', { name: 'Save Question' });

    const [apiResponse] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/admin-panel/questions/') &&
          res.request().method() === 'POST',
        { timeout: 20_000 }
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

    // STEP 11: Verify UI confirmation & record created ID
    await page
      .getByText('Question created successfully.')
      .waitFor({ state: 'visible', timeout: 10_000 });

    saveSubmittedRecord({
      fingerprint,
      questionId: createdId,
      question_number: input.question_number,
      chapter: input.chapter,
      course: input.course,
      batch: input.batch,
      submittedAt: new Date().toISOString(),
    });

    console.log(`\n[SUCCESS] Question created and verified! ID: ${createdId}`);
    console.log(`[LEDGER] Recorded in ${SUBMITTED_LEDGER_PATH}`);
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error('\n[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});

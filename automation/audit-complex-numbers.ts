import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const INPUT_PATH = path.join(DATA_DIR, 'complex-numbers.json');
const PREVIEW_PATH = path.join(DATA_DIR, 'complex-numbers-preview.json');
const PROFILE_DIR = path.join(ROOT_DIR, '.playwright-profile');
const LOGIN_URL = 'https://www.adepteduverse.com/admin/login';
const TARGET_URL = 'https://www.adepteduverse.com/admin/questions';

interface ComplexQuestion {
  id: string;
  chapter: string;
  course: string;
  batch: string;
  source_question_number?: string;
  question_number?: string;
  difficulty: string;
  question_type: string;
  question: string;
  options: Record<string, string>;
  correct_answer: string | string[];
  solution: string;
  solution_status?: string;
}

interface ServerQuestion {
  id: string;
  chapter?: string | null;
  chapter_name?: string | null;
  subject_name?: string | null;
  question_text: string;
  solution_text: string;
  question_type: string;
  difficulty: string;
  numerical_lower_bound?: string | number | null;
  numerical_upper_bound?: string | number | null;
  options?: Array<{ id?: string; option_text?: string; is_correct?: boolean }>;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function main(): Promise<void> {
  const items = JSON.parse(fs.readFileSync(INPUT_PATH, 'utf-8')) as ComplexQuestion[];
  console.log(`Loaded ${items.length} Complex Numbers records from ${INPUT_PATH}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1440, height: 900 },
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});

    const envEmail = process.env.ADMIN_EMAIL;
    const envPassword = process.env.ADMIN_PASSWORD;
    if (page.url().includes('/login') && envEmail && envPassword) {
      await page.waitForTimeout(500);
      await page.getByPlaceholder('admin@adepteduverse.com').fill(envEmail);
      await page.getByPlaceholder('Enter your password').fill(envPassword);
      const rememberBox = page.getByRole('checkbox');
      if ((await rememberBox.count()) > 0 && !(await rememberBox.isChecked())) {
        await rememberBox.check();
      }
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 25_000 }).catch(() => {});
    }

    // Handle /admin/login -> /admin redirect reliably before waiting for Add Question
    const addBtn = page.getByRole('button', { name: 'Add Question' });
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (page.url().endsWith('/admin') || page.url().endsWith('/admin/')) {
        const qbLink = page.locator('a[href="/admin/questions"]:visible').first();
        if ((await qbLink.count()) > 0) {
          await qbLink.click().catch(() => {});
          await page.waitForTimeout(800);
          continue;
        }
      }
      if (page.url().includes('/admin/questions') && (await addBtn.isVisible().catch(() => false))) {
        break;
      }
      await page.waitForTimeout(500);
    }

    await addBtn.waitFor({ state: 'visible', timeout: 10_000 });

    // Read-only fetch of existing questions and courses/tree
    const dbState = await page.evaluate(async () => {
      const qRes = await fetch('/api/admin-panel/questions/?page_size=100', { credentials: 'include' });
      const qData = qRes.ok ? await qRes.json() : null;
      const treeRes = await fetch('/api/admin-panel/questions/tree/', { credentials: 'include' });
      const treeData = treeRes.ok ? await treeRes.json() : null;
      const coursesRes = await fetch('/api/admin-panel/courses/?page_size=100', { credentials: 'include' });
      const coursesData = coursesRes.ok ? await coursesRes.json() : null;
      return { qData, treeData, coursesData };
    });

    const allServerQuestions: ServerQuestion[] = Array.isArray(dbState.qData)
      ? dbState.qData
      : dbState.qData?.results ?? [];

    const cnServerQuestions = allServerQuestions.filter(
      (q) => (q.chapter_name || '').toLowerCase().includes('complex')
    );

    // Check if "Complex Numbers" chapter exists in JEE Mains and Advanced - Dropper course tree
    const courses = Array.isArray(dbState.coursesData)
      ? dbState.coursesData
      : dbState.coursesData?.results ?? [];
    const dropperCourse = courses.find((c: { title?: string }) =>
      (c.title || '').toLowerCase().includes('dropper')
    );

    let dropperChapters: Array<{ id: string; name: string }> = [];
    if (dropperCourse?.id) {
      const courseTree = await page.evaluate(async (cid: string) => {
        const r = await fetch(`/api/admin-panel/courses/${cid}/tree/`, { credentials: 'include' });
        return r.ok ? await r.json() : null;
      }, dropperCourse.id);
      for (const cls of courseTree?.classes ?? []) {
        for (const subj of cls.subjects ?? []) {
          for (const ch of subj.chapters ?? []) {
            dropperChapters.push({ id: ch.id, name: ch.name });
          }
        }
      }
    }

    const cnChapter = dropperChapters.find((ch) => ch.name.toLowerCase() === 'complex numbers');

    const preview = items.map((item) => {
      const targetNorm = norm(item.question).slice(0, 30);
      const matched = cnServerQuestions.find((sq) => norm(sq.question_text).includes(targetNorm));
      return {
        id: item.id,
        question_number: item.source_question_number ?? item.question_number,
        action: matched ? 'UPDATE_EXISTING' : 'CREATE_NEW',
        matchedDatabaseId: matched?.id ?? null,
        beforeQuestionText: matched?.question_text ?? null,
        intendedQuestionText: item.question,
        intendedOptions: item.options,
        intendedCorrectAnswer: item.correct_answer,
        solutionStatus: item.solution_status ?? null,
      };
    });

    const report = {
      checkedAt: new Date().toISOString(),
      totalServerQuestions: allServerQuestions.length,
      existingComplexNumbersInDb: cnServerQuestions.length,
      dropperCourseTitle: dropperCourse?.title ?? null,
      complexNumbersChapterInCourseTree: cnChapter ?? null,
      preview,
    };

    fs.writeFileSync(PREVIEW_PATH, JSON.stringify(report, null, 2) + '\n', 'utf-8');
    console.log(`Read-only preview saved to ${PREVIEW_PATH}`);
    console.log(`Total DB questions: ${allServerQuestions.length}, Complex Numbers in DB: ${cnServerQuestions.length}`);
    console.log(`Complex Numbers chapter in Dropper course tree: ${cnChapter ? `${cnChapter.name} (${cnChapter.id})` : 'NOT FOUND'}`);
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});

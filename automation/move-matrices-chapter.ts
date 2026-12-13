import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const PROFILE_DIR = path.join(__dirname, '.playwright-profile');
const LEDGER_PATH = path.join(__dirname, 'data', 'submitted-questions.json');
const TARGET_CHAPTER = 'Matrices and Determinants';

interface SubmittedRecord {
  fingerprint: string;
  questionId: string;
  question_number?: string;
  chapter: string;
  course: string;
  batch: string;
  submittedAt: string;
}

async function main() {
  const ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8')) as SubmittedRecord[];
  const matdetRecords = ledger.filter((r) => r.question_number?.startsWith('MATDET_'));
  if (matdetRecords.length !== 20) {
    throw new Error(`Expected 20 MATDET records in ledger, found ${matdetRecords.length}`);
  }

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });

  try {
    const page = context.pages()[0] || (await context.newPage());
    await page.goto('https://www.adepteduverse.com/admin/questions', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});

    // Find the UUID of "Matrices and Determinants" under Dropper -> Mathematics
    const treeData = await page.evaluate(async () => {
      const res = await fetch('/api/admin-panel/questions/tree/');
      if (!res.ok) throw new Error(`Tree fetch failed: ${res.status}`);
      return res.json();
    });

    let targetChapterId: string | null = null;
    for (const cls of treeData) {
      if (String(cls.name).toLowerCase().includes('dropper')) {
        for (const subj of cls.subjects || []) {
          if (String(subj.name).toLowerCase().includes('math')) {
            for (const ch of subj.chapters || []) {
              if (String(ch.name).trim() === TARGET_CHAPTER) {
                targetChapterId = String(ch.id);
              }
            }
          }
        }
      }
    }

    if (!targetChapterId) {
      throw new Error(`Chapter "${TARGET_CHAPTER}" not found under Dropper -> Mathematics`);
    }
    console.log(`Found "${TARGET_CHAPTER}" ID: ${targetChapterId}`);

    let moved = 0;
    for (const rec of matdetRecords) {
      const result = await page.evaluate(
        async ({ id, chapterId }) => {
          const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
          const csrf = match ? decodeURIComponent(match[1]) : '';
          const res = await fetch(`/api/admin-panel/questions/${id}/`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              ...(csrf ? { 'X-CSRFToken': csrf } : {}),
            },
            body: JSON.stringify({ chapter: chapterId }),
          });
          if (!res.ok) {
            return { ok: false, status: res.status, body: await res.text() };
          }
          const data = await res.json();
          return { ok: true, chapter: data.chapter, chapter_name: data.chapter_name };
        },
        { id: rec.questionId, chapterId: targetChapterId }
      );

      if (!result.ok) {
        throw new Error(`Failed to move ${rec.question_number} (${rec.questionId}): ${result.status} ${result.body}`);
      }
      rec.chapter = TARGET_CHAPTER;
      moved++;
      console.log(`[MOVED ${moved}/20] ${rec.question_number} (${rec.questionId}) -> ${result.chapter_name}`);
    }

    fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf-8');
    console.log(`Updated ${LEDGER_PATH} and moved all ${moved} questions to "${TARGET_CHAPTER}".`);
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

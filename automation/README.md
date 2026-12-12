# Adept Eduverse – Single Question Entry Automation

Playwright + TypeScript automation to enter **one** mathematics question at a time from JSON into `https://www.adepteduverse.com/admin/questions`.

## Setup

```bash
cd automation
npm install
npx playwright install chromium
```

## Input Format (`data/current-question.json`)

```json
{
  "chapter": "Binomial Theorem",
  "course": "JEE Mains and Advanced",
  "batch": "Dropper",
  "question_number": "A-2",
  "difficulty": "Easy",
  "question_type": "single_correct",
  "question": "The total number of distinct terms in the expansion of $(x+a)^{100} + (x-a)^{100}$ after simplification is:",
  "options": {
    "A": "50",
    "B": "202",
    "C": "51",
    "D": "None of these"
  },
  "correct_answer": "C",
  "solution": "Detailed mathematical solution goes here."
}
```

### Math Formatting
Adept Eduverse renders math with **KaTeX** (`$...$` for inline math and `$$...$$` for block math). All LaTeX expressions (fractions, exponents, roots, integrals, matrices, equations) are preserved verbatim.

## Usage

### 1. Dry Run (Default – Safe)
Fills the form, validates all fields, and saves a screenshot (`data/last-dry-run.png`) **without** clicking Save:

```bash
npm run enter-question
```

Or pass a custom JSON file:

```bash
npm run enter-question -- ./data/my-question.json
```

### 2. Live Save (Explicitly Enabled)
Saves the question, verifies the `POST /admin-panel/questions/` response and UI confirmation, and records the created question ID in `data/submitted-questions.json` to prevent duplicate submissions:

```bash
npm run enter-question:live
```

## Authentication & Safety
- Uses a persistent Chromium profile in `.playwright-profile/` (gitignored).
- Never hardcodes passwords or tokens. If you are not logged in, the script pauses so you can log in manually in the browser window.
- Duplicate submissions of the same question are blocked via `data/submitted-questions.json`.

# QuizArena integrated deployment

This package contains the Admin Dashboard, Operator Panel, Audience Display, and the updated Node.js/Firebase backend.

## GitHub Pages deployment

Upload the contents of this package to the root of the existing `Quiz-Arena` repository, preserving the `admin/` and `client/` folders. The root `index.html` provides a simple project landing page. Enable GitHub Pages from the `main` branch and `/ (root)`.

- Admin: `https://minex1976.github.io/Quiz-Arena/admin/index.html`
- Operator: `https://minex1976.github.io/Quiz-Arena/client/operator.html` (the Admin app opens it with the correct competition ID)
- Audience: `https://minex1976.github.io/Quiz-Arena/client/audience.html` (the Admin app opens it with the correct competition ID)

## AletCloud backend deployment

Deploy the contents of the `server/` folder as the Node.js service source (so `server.js` and `package.json` are at the service root). Keep the existing environment variables and values unchanged:

- `FIREBASE_DATABASE_URL`
- `FIREBASE_SERVICE_ACCOUNT_JSON`
- `JWT_SECRET`
- `ADMIN_PASSWORD`
- `ADMIN_USERNAME` (optional)

Do not upload `.env`, service-account JSON, or credentials to GitHub. No Firebase rules or database migration is required for these changes. Existing competition records remain in place.

## Competition workflow

1. Create a competition. The Admin app moves to Contestants.
2. Add contestants and press **Submit contestants & continue**.
3. Add subjects, import or enter questions, review them, and publish the questions.
4. Press **Complete setup & continue** after every subject has published questions.
5. The Results tab opens. **Start competition** opens the Operator Panel and Audience Display with the exact competition ID and API URL already supplied.

The setup stage is saved in Firebase and is restored when the Admin page is refreshed.

## Competition management

The Overview list supports editing competition details, pausing, resuming, finishing, restarting, and deleting. Pause preserves the remaining time on an active question. Finish preserves the competition records. Deleting is permanent and requires confirmation.

Restart is available for finished competitions. Before a new run begins, the previous contestants, scores, attempts, question-attempted states, and rankings are archived under that competition's `history` record. The current run is then reset while contestants, subjects, questions, and settings remain available. The archived run summaries are visible in the Results tab.

## Audience display layout

The Audience Display uses a fixed 40-card question board (10 columns × 4 rows on desktop/projectors). The board remains in place while the selected question and its answer choices appear in a centered floating panel above it. Contestants remain in a separate horizontal strip below the board. Smaller screens automatically switch to an 8 × 5 board and a compact contestant strip; the page itself is locked to the available viewport to avoid vertical page scrolling. The Audience Display is read-only; the Operator Panel selects the question and the audience screen updates live.

## Contestant turn order

Contestant registration order is saved explicitly in `contestantOrder`. The Operator Panel only enables the next contestant in that order. The backend validates the requested contestant inside a Firebase transaction, prevents concurrent requests from skipping turns, and applies a short anti-double-click interval. Existing competitions without this field automatically receive a compatible order from their existing contestant records; their scores and attempts are not reset.

## DOCX question import

The parser accepts numbered questions such as `1.`, `1)`, `Question 1:`, and standalone question numbers. Alternatives accept `a)`, `A)`, `a.`, `A.`, and `(A)` formats, including wrapped text. Answer lines can use `Answer: B`, `Correct Answer: B`, `Answer Key: B`, `Ans: B`, or numbered answer-key lines such as `1. B`. Imported questions are previewed and must be reviewed before publishing. The Admin Dashboard displays upload progress and extraction stages. After parsing, the server sends an authenticated Socket.IO completion or failure notification to connected Admin sessions, while the upload response also returns the extracted questions and validation summary.

## Verification

JavaScript syntax checks passed for the Admin, Operator, Audience, and server files. Local HTML asset paths were checked. The DOCX parser was tested with the listed alternative and answer-key layouts. A live Firebase/AletCloud end-to-end test was not possible from this environment, so deploy the backend and frontend together and verify with a test competition before a live event.

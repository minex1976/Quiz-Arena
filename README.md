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
5. The Results tab opens. **Start competition** opens the appropriate screens for the selected mode. Admin-controlled and contestant-driven competitions open the authenticated Operator Console plus Audience Display. Individual quizzes open the student portal through the Audience Display route; no Operator Console is required.

The setup stage is saved in Firebase and is restored when the Admin page is refreshed.

## Competition management

The Overview list supports editing competition details, pausing, resuming, finishing, restarting, and deleting. Pause preserves the remaining time on an active question. Finish preserves the competition records. Deleting is permanent and requires confirmation.

Restart is available for finished competitions. Before a new run begins, the previous contestants, scores, attempts, question-attempted states, and rankings are archived under that competition's `history` record. The current run is then reset while contestants, subjects, questions, and settings remain available. The archived run summaries are visible in the Results tab.

## Audience display layout

The Audience Display preserves the desktop/projector presentation and uses a dedicated portrait layout on phones. The question board and contestant standings adapt to the available width. For an individual competition, the Audience Display automatically routes to the Student Portal, where students can sign in or create an account and take the assigned quiz. The Student Portal is linked to the competition ID and backend API.

## Contestant turn order

Contestant registration order is saved explicitly in `contestantOrder`. The Operator Panel only enables the next contestant in that order. The backend validates the requested contestant inside a Firebase transaction, prevents concurrent requests from skipping turns, and applies a short anti-double-click interval. Existing competitions without this field automatically receive a compatible order from their existing contestant records; their scores and attempts are not reset.

## DOCX question import

The parser accepts numbered questions such as `1.`, `1)`, `Question 1:`, and standalone question numbers. Alternatives accept `a)`, `A)`, `a.`, `A.`, and `(A)` formats, including wrapped text. Answer lines can use `Answer: B`, `Correct Answer: B`, `Answer Key: B`, `Ans: B`, or numbered answer-key lines such as `1. B`. Imported questions are previewed and must be reviewed before publishing. The Admin Dashboard displays upload progress and extraction stages. After parsing, the server sends an authenticated Socket.IO completion or failure notification to connected Admin sessions, while the upload response also returns the extracted questions and validation summary.

## Verification

JavaScript syntax checks passed for the Admin, Operator, Audience, and server files. Local HTML asset paths were checked. The DOCX parser was tested with the listed alternative and answer-key layouts. A live Firebase/AletCloud end-to-end test was not possible from this environment, so deploy the backend and frontend together and verify with a test competition before a live event.


## Competition modes and student accounts

The platform supports admin-controlled competitions, contestant-driven competitions with six-digit PIN access, and independent student quizzes with separate attempt sessions. Individual students may return to unfinished attempts or start additional attempts; earlier attempts are retained. See the detailed access and deployment notes below.

## Competition modes and student/contestant access

The project supports three competition types:

- `admin_controlled`: the existing Operator Panel workflow remains in place. The administrator selects the contestant, opens the question, and submits the answer.
- `contestant_driven`: register contestants in the Admin app. Each contestant receives a six-digit PIN once when their record is created. PINs are stored as bcrypt hashes. If a PIN is lost, use **Reset PIN** in the contestant list to issue a new one. The administrator still selects whose turn it is in the Operator Panel. The selected contestant signs in on `client/contestant.html`, chooses an available question card, and submits A-D from their own device. Other contestants see a waiting state and cannot select a question.
- `individual`: create student accounts in **Student accounts & progress**. Students sign in at `client/student.html` with their username and password, start a quiz attempt, and answer question cards in any order. Each new attempt gets a separate session; previous and unfinished attempts remain saved. The Admin app displays each student's attempt history and answer-level results. Contestant registration can be skipped for this mode.

### Student and contestant pages

- Student login: `client/student.html`
- Contestant PIN login: `client/contestant.html?id=COMPETITION_ID&api=YOUR_API_URL`

The Admin Results view includes an **Open Contestant Login** link for contestant-driven competitions. Share the contestant page link and the individual PIN with each contestant. Keep the PIN private.

### Important deployment note

Deploy the updated `server/server.js` to the existing AletCloud service and publish the updated `admin/` and `client/` folders to the existing GitHub Pages project. No new database, Firebase project, service account, or environment variables are required. The existing `bcryptjs` dependency is used for password and PIN hashing. Existing admin-controlled competition records default to that mode and are not migrated or reset.


## Individual student access

When an administrator creates an **Individual student quiz**, contestant registration is skipped. After setup is completed and the competition is started, the Audience Display link automatically opens the Student Portal. Students can sign up with a unique Student ID, full name, and password, or log in with an existing account. Passwords are stored as bcrypt hashes. Students can resume unfinished attempts and start new attempts; earlier attempts remain in their history. Administrators can disable accounts and review student progress from **Student accounts & progress**.

Student self-registration is open to anyone who can access the portal. Administrators can disable accounts from the Student accounts & progress tab. If registration needs to be restricted to enrolled students only, add a school-issued registration code before public deployment.

## Operator Console access

When the Admin Dashboard starts an admin-controlled or contestant-driven competition, it requests a short-lived, competition-scoped Operator token and passes it to the Operator Console through the URL fragment. The fragment is removed from the address bar immediately after the console receives it. Directly opening the Operator Console without an Admin-issued token still displays its administrator sign-in form. Individual quizzes do not launch the Operator Console.

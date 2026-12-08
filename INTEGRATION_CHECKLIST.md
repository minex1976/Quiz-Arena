# QuizArena integration checklist

Use a test competition before running a live event. Keep the existing Firebase database and environment variables.

## 1. Deploy

1. Replace the GitHub Pages project files with the contents of this package, preserving `admin/`, `client/`, `server/`, and the root `index.html`.
2. Deploy the contents of `server/` to the existing AletCloud Node service.
3. Keep the existing `FIREBASE_DATABASE_URL`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `JWT_SECRET`, `ADMIN_PASSWORD`, and optional `ADMIN_USERNAME`.
4. Do not change Firebase rules or clear existing database records.

## 2. Admin-controlled competition

1. Create an Admin-controlled competition.
2. Register contestants, add subjects, publish questions, and complete setup.
3. Start the competition.
4. Confirm the Operator Console opens without asking for a second login when launched from Admin.
5. Confirm the Audience Display shows the projector layout and updates when the operator opens a question.
6. Submit an answer and confirm the result, score, and contestant standings update.

## 3. Contestant-driven competition

1. Create a Contestant-driven competition and register contestants.
2. Give each contestant the PIN shown once after registration. Use Reset PIN if a PIN is lost.
3. Complete setup and start the competition.
4. Open the Contestant Login link on a contestant's phone and sign in with the competition ID and PIN.
5. In Operator Console, select a contestant. Confirm only that contestant can select a question and answer on their device.
6. Confirm the Audience Display shows the question and result.

## 4. Individual student quiz

1. Create an Individual student quiz. Skip contestant registration, then add subjects and publish questions.
2. Complete setup and start the quiz.
3. Open the Audience Display link. It should route automatically to the Student Portal for that competition.
4. Sign up with a Student ID, full name, and password, or log in with an existing account.
5. Answer every question, then start a new attempt. Confirm the earlier attempt remains in history.
6. Sign out and sign back in with the same Student ID. Confirm history is still available.
7. In Admin, open Student accounts & progress and confirm the student's attempts are visible.

## Important notes

- Public student self-registration is enabled. Anyone with access to the portal can create an account. Admins can disable accounts from Student accounts & progress.
- Student passwords are stored as bcrypt hashes. They are not returned by account or progress endpoints.
- Individual quizzes do not use the Operator Console.
- The Operator token issued by Admin is scoped to one competition and expires after eight hours.
- These are deployment checks to perform in the live environment. Static checks do not replace testing against the existing AletCloud and Firebase services.

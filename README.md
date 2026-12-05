# QuizArena – Stage 1 Foundation

This package is the first development milestone: Node.js + Express + Socket.IO + Firebase Realtime Database backend, a basic audience display, and a starter admin panel.

## Important scope note

This is a foundation build, not the finished competition product. The core server routes and real-time event flow are present. The admin interface is deliberately minimal. A dedicated polished operator panel, visual DOCX review/import workflow, automatic subject exhaustion/transition handling, image upload, audit-log UI, and full test suite are planned for subsequent milestones.

## Requirements

- Node.js 20+
- Firebase project with Realtime Database enabled
- Firebase service account credentials

## Setup

1. Create a Firebase project and enable Realtime Database.
2. In `server/`, copy `.env.example` to `.env`.
3. The project is preconfigured with `FIREBASE_DATABASE_URL=https://quizarena-85a3f-default-rtdb.firebaseio.com`.
4. Provide service account credentials using either:
   - `FIREBASE_SERVICE_ACCOUNT_JSON` as one-line JSON, or
   - `GOOGLE_APPLICATION_CREDENTIALS` pointing to a service-account JSON file.
5. Set a strong `ADMIN_PASSWORD` and a random `JWT_SECRET` (at least 32 characters).
6. Run:

   ```bash
   npm install
   npm start
   ```

7. The server listens on `PORT` (default 3000). Check `/api/health`.

## Deployment

Deploy the `server` directory as a Node web service (for example, Render). Add all environment variables in the hosting dashboard. Do not upload `.env` or service-account files to GitHub.

Host `client/` and `admin/` as static sites. Set the audience page URL with `?id=COMPETITION_ID&api=https://YOUR-SERVER-URL`.

The starter admin page currently assumes it is served from the same origin as the API. For separate hosting, configure the API base URL in `admin/admin.js`.

## DOCX question format

Use one question per block:

Question 1: What is the capital of Ethiopia?
A. Hawassa
B. Addis Ababa
C. Mekelle
D. Dire Dawa
Answer: B

Question 2: Which word is a noun?
A. Quickly
B. Beautiful
C. Teacher
D. Running
Correct Answer: C

The import endpoint returns a parsed preview. It does not publish automatically. After reviewing the returned JSON, publish the questions using `POST /api/competitions/:id/subjects/:subjectId/questions` with `{ "questions": [...] }`.

## Main API routes

- `POST /api/auth/login`
- `POST /api/competitions`
- `GET /api/competitions`
- `GET /api/competitions/:id`
- `POST /api/competitions/:id/contestants`
- `POST /api/competitions/:id/subjects`
- `POST /api/competitions/:id/subjects/:subjectId/import-docx` (multipart field: `document`)
- `POST /api/competitions/:id/subjects/:subjectId/questions`
- `POST /api/competitions/:id/start`
- `POST /api/competitions/:id/next-contestant`
- `POST /api/competitions/:id/open-question`
- `POST /api/competitions/:id/submit-answer`
- `POST /api/competitions/:id/pause`
- `POST /api/competitions/:id/resume`
- `POST /api/competitions/:id/next-subject`
- `POST /api/competitions/:id/finish`
- `GET /api/competitions/:id/results`
- `GET /api/public/competitions/:id/state`

All admin routes require `Authorization: Bearer <token>`.

## Socket.IO

Connect to the server and emit `competition:join` with `{ competitionId }`. The server emits `competition:state` and live updates such as `question:opened`, `answer:result`, `turn:changed`, `subject:changed`, and `competition:finished`.

## Security note

The first milestone uses a single administrator account configured through environment variables. Before a live school event, deploy over HTTPS, restrict CORS to the actual app origins, use strong secrets, secure Firebase rules so clients cannot write directly, and add a separate operator role/token. Never expose Firebase service-account credentials in browser code.


## Supplied Firebase project configuration

The browser configuration supplied for Firebase project `quizarena-85a3f` is stored in `client/firebase-config.js`, including the Realtime Database URL and Analytics measurement ID. Analytics initialization is optional. Current competition data operations are intentionally mediated by the Node.js server using Firebase Admin SDK credentials.

Set this environment variable on the server host:
`FIREBASE_DATABASE_URL=https://quizarena-85a3f-default-rtdb.firebaseio.com`

**Important:** The Firebase web configuration/API key is not an Admin SDK credential. The backend still requires a private Firebase service-account JSON via `FIREBASE_SERVICE_ACCOUNT_JSON` or `GOOGLE_APPLICATION_CREDENTIALS`. Never put the service-account private key in client files or commit it to GitHub.

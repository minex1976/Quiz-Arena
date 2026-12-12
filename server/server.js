require("dotenv").config();
const express = require("express");
const http = require("http");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const mammoth = require("mammoth");
const { Server } = require("socket.io");
const admin = require("firebase-admin");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN || "*", methods: ["GET", "POST", "PATCH", "DELETE"] }
});
app.use(cors({ origin: process.env.CLIENT_ORIGIN || "*" }));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("JWT_SECRET must be set to a random value of at least 32 characters.");
  process.exit(1);
}
if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD === "change-this-password") {
  console.error("Set a strong ADMIN_PASSWORD in the environment.");
  process.exit(1);
}

let db;
try {
  if (!process.env.FIREBASE_DATABASE_URL) {
    throw new Error("FIREBASE_DATABASE_URL is missing. Set it to your Firebase Realtime Database URL.");
  }
  if (!admin.apps.length) {
    const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
      ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
      : null;
    admin.initializeApp({
      credential: serviceAccount
        ? admin.credential.cert(serviceAccount)
        : admin.credential.applicationDefault(),
      databaseURL: process.env.FIREBASE_DATABASE_URL
    });
  }
  db = admin.database();
} catch (e) {
  console.error("Firebase initialization failed:", e.message);
  process.exit(1);
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = file.originalname.toLowerCase().endsWith(".docx");
    cb(ok ? null : new Error("Only .docx files are supported."), ok);
  }
});

const ref = (path) => db.ref(path);
const now = () => Date.now();
const id = () => crypto.randomUUID();
const timeoutHandles = new Map();
const resultClearHandles = new Map();
async function get(path) {
  const snap = await ref(path).get();
  return snap.exists() ? snap.val() : null;
}
async function put(path, value) { await ref(path).set(value); return value; }
async function patch(path, value) { await ref(path).update(value); }
async function requireStudent(req, res, next) {
  try { const token=(req.headers.authorization||"").replace(/^Bearer\s+/i,""); const payload=jwt.verify(token,JWT_SECRET); if(payload.role!=="student") throw new Error("Invalid role"); req.student=payload; next(); } catch { res.status(401).json({error:"Student login required."}); }
}
async function requireContestant(req, res, next) {
  try {
    const token=(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
    const payload=jwt.verify(token,JWT_SECRET);
    if(payload.role!=="contestant") throw new Error("Invalid role");
    const c=await loadCompetition(payload.competitionId);
    const contestant=c.contestants?.[payload.contestantId];
    if(!contestant||Number(contestant.pinUpdatedAt||0)!==Number(payload.pinUpdatedAt||0)) throw new Error("Contestant access has been revoked. Sign in again with the current PIN.");
    req.contestant=payload; next();
  } catch { res.status(401).json({error:"Contestant PIN login required or PIN has been reset."}); }
}
async function requireAdmin(req, res, next) {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const payload = jwt.verify(token, JWT_SECRET);
    const operatorPaths = new Set([
      "POST /select-contestant", "POST /open-question", "POST /submit-answer",
      "POST /close-question", "POST /pause", "POST /resume",
      "POST /next-subject", "POST /finish", "POST /publish-results"
    ]);
    const isScopedOperator = payload.role === "operator" &&
      String(payload.competitionId || "") === String(req.params.id || "") &&
      (req.method === "GET" && req.path === `/api/competitions/${req.params.id}` ||
       operatorPaths.has(`${req.method} ${req.path.replace(new RegExp(`^/api/competitions/${req.params.id}`), "")}`));
    if (payload.role !== "admin" && !isScopedOperator) throw new Error("Invalid role");
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: "Admin authentication required." });
  }
}
function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

// Backward-compatible defaults for competitions created by earlier versions.
// Firebase omits undefined/null fields, so older records may not contain
// subjectOrder, settings, contestants, subjects, questions, or attempts.
function normalizeCompetition(raw) {
  const c = { ...(raw || {}) };

  c.settings = {
    columns: 10,
    rows: 4,
    correctPoints: 10,
    incorrectPoints: 0,
    transitionSeconds: 10,
    resetTurnEachSubject: false,
    ...asObject(c.settings)
  };

  c.contestants = asObject(c.contestants);
  const savedContestantOrder = Array.isArray(c.contestantOrder) ? c.contestantOrder : [];
  c.contestantOrder = [...savedContestantOrder.filter(pid => c.contestants[pid]), ...Object.keys(c.contestants).filter(pid => !savedContestantOrder.includes(pid))];
  c.subjects = asObject(c.subjects);
  c.questions = asObject(c.questions);
  c.attempts = asObject(c.attempts);
  if (!c.setupStage) {
    c.setupStage = c.status !== "draft" ? "results" : (Object.keys(c.contestants).length ? "subjects" : "contestants");
  }
  c.history = asObject(c.history);

  // Prefer the saved order. If it is missing or malformed, reconstruct it
  // from the subject records without discarding any existing subjects.
  const savedOrder = Array.isArray(c.subjectOrder) ? c.subjectOrder : [];
  const existingIds = Object.keys(c.subjects);
  const validSavedOrder = savedOrder.filter(subjectId => c.subjects[subjectId]);
  const missingIds = existingIds
    .filter(subjectId => !validSavedOrder.includes(subjectId))
    .sort((a, b) => Number(c.subjects[a]?.order ?? 0) - Number(c.subjects[b]?.order ?? 0));
  c.subjectOrder = [...validSavedOrder, ...missingIds];

  if (!Number.isFinite(Number(c.turnIndex))) c.turnIndex = 0;
  if (c.currentSubjectId && !c.subjects[c.currentSubjectId]) c.currentSubjectId = null;
  if (c.currentContestantId && !c.contestants[c.currentContestantId]) c.currentContestantId = null;
  if (c.activeQuestionId && !c.questions[c.activeQuestionId]) {
    c.activeQuestionId = null;
    c.questionDeadline = null;
  }

  return c;
}

function safeCompetition(raw) {
  if (!raw) return null;
  const c = normalizeCompetition(raw);
  const { questions, history, ...publicData } = c;
  publicData.contestants = Object.fromEntries(Object.entries(c.contestants||{}).map(([key,p])=>{const {pinHash,...safe}=p||{};return [key,safe];}));
  return publicData;
}
function emitCompetition(competitionId, event, data) {
  io.to(`competition:${competitionId}`).emit(event, data);
}
async function loadCompetition(competitionId) {
  const raw = await get(`competitions/${competitionId}`);
  if (!raw) throw Object.assign(new Error("Competition not found."), { status: 404 });

  // Result overlays are temporary. Enforce expiry on reads as well as with a
  // timer so they still disappear correctly after a server restart.
  if (raw.lastResult) {
    const submittedAt = Number(raw.lastResult.submittedAt || 0);
    const expiresAt = Number(raw.lastResultExpiresAt || (submittedAt ? submittedAt + 5000 : 0));
    if (expiresAt && expiresAt <= now()) {
      raw.lastResult = null;
      raw.lastResultExpiresAt = null;
      await patch(`competitions/${competitionId}`, { lastResult: null, lastResultExpiresAt: null });
    } else if (expiresAt && !raw.lastResultExpiresAt) {
      raw.lastResultExpiresAt = expiresAt;
      await patch(`competitions/${competitionId}`, { lastResultExpiresAt: expiresAt });
    }
  }

  const normalized = normalizeCompetition(raw);
  // Persist the existing registration order once for legacy records that predate contestantOrder.
  if (JSON.stringify(raw.contestantOrder || []) !== JSON.stringify(normalized.contestantOrder)) {
    await patch(`competitions/${competitionId}`, { contestantOrder: normalized.contestantOrder });
  }
  return normalized;
}
function assertEditable(c) {
  if (["running", "paused", "finished"].includes(c.status)) {
    throw Object.assign(new Error("This competition can no longer be edited in its current state."), { status: 409 });
  }
}
function normalizeQuestion(q, index) {
  const options = q.options || {};
  const answer = String(q.answer || "").trim().toUpperCase();
  const text = String(q.text || "").trim();
  if (!text || !["A","B","C","D"].every(k => String(options[k] || "").trim()) || !["A","B","C","D"].includes(answer)) {
    throw new Error(`Question ${index + 1} is incomplete. Each question needs text, A-D alternatives and an answer key.`);
  }
  return { id: q.id || id(), number: index + 1, text, options, answer, points: Number(q.points || 10), imageUrl: q.imageUrl || null };
}

// Authentication
app.post("/api/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  const validUser = username === (process.env.ADMIN_USERNAME || "admin");
  const expected = Buffer.from(String(process.env.ADMIN_PASSWORD));
  const supplied = Buffer.from(String(password || ""));
  const passwordOK = expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
  if (!validUser || !passwordOK) return res.status(401).json({ error: "Incorrect username or password." });
  const token = jwt.sign({ role: "admin", username }, JWT_SECRET, { expiresIn: "12h" });
  res.json({ token, role: "admin", expiresIn: 43200 });
});
app.get("/api/health", (req, res) => res.json({ ok: true, service: "QuizArena", time: now() }));

// Student accounts and persistent individual quiz attempts.
// Public student registration for individual quizzes. Usernames are unique and
// passwords are stored only as bcrypt hashes; administrators can disable accounts.
app.post("/api/students/register", async(req,res)=>{
  try{
    const username=String(req.body.username||"").trim().toLowerCase();
    const name=String(req.body.name||"").trim();
    const password=String(req.body.password||"");
    if(!/^[a-z0-9_-]{3,40}$/.test(username)||!name||password.length<8)
      return res.status(400).json({error:"Use a 3-40 character Student ID, full name, and password of at least 8 characters."});
    const path=`students/${encodeURIComponent(username)}`;
    if(await get(path)) return res.status(409).json({error:"That Student ID is already registered. Please sign in instead."});
    const record={id:username,name,passwordHash:await bcrypt.hash(password,12),createdAt:now(),disabled:false};
    await put(path,record);
    const token=jwt.sign({role:"student",studentId:username,name},JWT_SECRET,{expiresIn:"30d"});
    res.status(201).json({token,student:{id:username,name}});
  }catch(e){res.status(500).json({error:e.message});}
});

app.post("/api/students/login", async (req,res) => {
  try {
    const username=String(req.body.username||"").trim().toLowerCase();
    const password=String(req.body.password||"");
    if(!username||!password) return res.status(400).json({error:"Username and password are required."});
    const record=await get(`students/${encodeURIComponent(username)}`);
    if(!record||record.disabled||!await bcrypt.compare(password,record.passwordHash||"")) return res.status(401).json({error:"Incorrect username or password."});
    const token=jwt.sign({role:"student",studentId:username,name:record.name},JWT_SECRET,{expiresIn:"30d"});
    res.json({token,student:{id:username,name:record.name}});
  } catch(e){res.status(500).json({error:e.message});}
});
app.post("/api/students", requireAdmin, async(req,res)=>{
  try{
    const username=String(req.body.username||"").trim().toLowerCase(); const name=String(req.body.name||"").trim(); const password=String(req.body.password||"");
    if(!/^[a-z0-9_-]{3,40}$/.test(username)||!name||password.length<8) return res.status(400).json({error:"Use a 3-40 character username, full name, and password of at least 8 characters."});
    const path=`students/${encodeURIComponent(username)}`; if(await get(path)) return res.status(409).json({error:"That username already exists."});
    await put(path,{id:username,name,passwordHash:await bcrypt.hash(password,12),createdAt:now(),disabled:false}); res.status(201).json({student:{id:username,name,createdAt:now(),disabled:false}});
  }catch(e){res.status(500).json({error:e.message});}
});
app.get("/api/students", requireAdmin, async(req,res)=>{const all=asObject(await get("students"));res.json({students:Object.values(all).map(x=>({id:x.id,name:x.name,createdAt:x.createdAt,disabled:!!x.disabled}))});});
app.patch("/api/students/:id", requireAdmin, async(req,res)=>{const key=decodeURIComponent(req.params.id);const old=await get(`students/${key}`);if(!old)return res.status(404).json({error:"Student not found."});const updates={};if(typeof req.body.disabled==="boolean")updates.disabled=req.body.disabled;if(req.body.name)updates.name=String(req.body.name).trim();if(req.body.password){if(String(req.body.password).length<8)return res.status(400).json({error:"Password must contain at least 8 characters."});updates.passwordHash=await bcrypt.hash(String(req.body.password),12);}await patch(`students/${key}`,updates);res.json({ok:true});});
app.get("/api/student/quizzes", requireStudent, async(req,res)=>{const all=asObject(await get("competitions"));const quizzes=Object.values(all).filter(c=>c&&["running","paused"].includes(c.status)&&c.competitionType==="individual").map(c=>({id:c.id,name:c.name,school:c.school,status:c.status,subjects:c.subjects||{},questions:Object.values(c.questions||{}).map(q=>({id:q.id,number:q.number,text:q.text,options:q.options,subjectId:q.subjectId}))}));res.json({quizzes});});
app.get("/api/student/history", requireStudent, async(req,res)=>{const data=asObject(await get(`studentProgress/${req.student.studentId}`));const sessions=Object.values(asObject(data.sessions)).map(session=>{const answers=asObject(session.answers);return {...session,answers,answerList:Object.values(answers).sort((a,b)=>(a.submittedAt||0)-(b.submittedAt||0))};}).sort((a,b)=>(b.startedAt||0)-(a.startedAt||0));res.json({history:sessions});});
app.post("/api/student/attempt-sessions", requireStudent, async(req,res)=>{try{const competitionId=String(req.body.competitionId||"");const c=await loadCompetition(competitionId);if(c.competitionType!=="individual"||c.status!=="running")return res.status(403).json({error:"This individual quiz is not currently accepting new attempts."});const sessionId=id();const session={id:sessionId,competitionId,competitionName:c.name,startedAt:now(),status:"in_progress",totalQuestions:Object.keys(c.questions||{}).length,answers:{}};await put(`studentProgress/${req.student.studentId}/sessions/${sessionId}`,session);res.status(201).json({session});}catch(e){res.status(e.status||400).json({error:e.message});}});
app.post("/api/student/attempt", requireStudent, async(req,res)=>{try{const competitionId=String(req.body.competitionId||"");const questionId=String(req.body.questionId||"");const sessionId=String(req.body.sessionId||"");const answer=String(req.body.answer||"").toUpperCase();if(!sessionId)return res.status(400).json({error:"Start a quiz attempt first."});if(!["A","B","C","D"].includes(answer))return res.status(400).json({error:"Choose A, B, C or D."});const c=await loadCompetition(competitionId);if(c.competitionType!=="individual"||c.status!=="running")return res.status(403).json({error:"This individual quiz is not currently accepting answers."});const q=c.questions[questionId];if(!q)return res.status(404).json({error:"Question not found."});const base=`studentProgress/${req.student.studentId}/sessions/${sessionId}`;const session=await get(base);if(!session||session.competitionId!==competitionId)return res.status(404).json({error:"Quiz attempt not found."});if(session.status!=="in_progress")return res.status(409).json({error:"This quiz attempt is already completed."});if(asObject(session.answers)[questionId])return res.status(409).json({error:"You have already answered this question in this attempt."});const correct=answer===q.answer;const attempt={id:id(),questionId,questionNumber:q.number,subjectId:q.subjectId,answer,correct,correctAnswer:q.answer,submittedAt:now()};const answers={...asObject(session.answers),[questionId]:attempt};const completed=Object.keys(answers).length>=Number(session.totalQuestions||Object.keys(c.questions||{}).length);const updated={...session,answers,status:completed?"completed":"in_progress",completedAt:completed?now():null,correctCount:Object.values(answers).filter(x=>x.correct).length,answeredCount:Object.keys(answers).length};await put(base,updated);res.json({result:{correct,correctAnswer:q.answer,questionId,sessionId,completed,answeredCount:updated.answeredCount,totalQuestions:updated.totalQuestions}});}catch(e){res.status(e.status||400).json({error:e.message});}});
app.get("/api/admin/student-progress", requireAdmin, async(req,res)=>{const all=asObject(await get("studentProgress"));const students=asObject(await get("students"));const result=Object.entries(all).map(([studentId,data])=>({studentId,name:students[studentId]?.name||studentId,sessions:Object.values(asObject(data.sessions)).map(x=>({...x,answers:Object.values(asObject(x.answers))})).sort((a,b)=>(b.startedAt||0)-(a.startedAt||0))}));res.json({students:result});});

// Contestant-driven competition: personal PIN access and turn-gated question answering.
app.post("/api/contestants/login", async(req,res)=>{try{const competitionId=String(req.body.competitionId||"");const pin=String(req.body.pin||"").trim();if(!/^\d{6}$/.test(pin))return res.status(400).json({error:"Enter your six-digit contestant PIN."});const c=await loadCompetition(competitionId);if(c.competitionType!=="contestant_driven")return res.status(400).json({error:"This competition does not use contestant PIN login."});let found=null;for(const [contestantId,p] of Object.entries(c.contestants||{})){if(p.pinHash&&await bcrypt.compare(pin,p.pinHash)){found={id:contestantId,name:p.name};break;}}if(!found)return res.status(401).json({error:"Invalid contestant PIN."});const token=jwt.sign({role:"contestant",competitionId,contestantId:found.id,name:found.name,pinUpdatedAt:Number(c.contestants[found.id].pinUpdatedAt||0)},JWT_SECRET,{expiresIn:"24h"});res.json({token,contestant:found,competition:{id:c.id,name:c.name}});}catch(e){res.status(e.status||400).json({error:e.message});}});
app.post("/api/competitions/:id/contestants/:contestantId/reset-pin",requireAdmin,async(req,res)=>{try{const c=await loadCompetition(req.params.id);if(c.competitionType!=="contestant_driven")return res.status(400).json({error:"PINs are only used in contestant-driven competitions."});const p=c.contestants[req.params.contestantId];if(!p)return res.status(404).json({error:"Contestant not found."});const pin=String(crypto.randomInt(100000,1000000));await patch(`competitions/${req.params.id}/contestants/${req.params.contestantId}`,{pinHash:await bcrypt.hash(pin,12),pinUpdatedAt:now()});res.json({pin,contestant:{id:req.params.contestantId,name:p.name}});}catch(e){res.status(e.status||400).json({error:e.message});}});
app.get("/api/contestant/state",requireContestant,async(req,res)=>{try{const c=await loadCompetition(req.contestant.competitionId);if(c.competitionType!=="contestant_driven")return res.status(403).json({error:"Wrong competition mode."});const contestant=c.contestants[req.contestant.contestantId];if(!contestant)return res.status(404).json({error:"Contestant is no longer registered."});const myTurn=c.currentContestantId===req.contestant.contestantId;const questions=Object.values(c.questions||{}).filter(q=>q.subjectId===c.currentSubjectId&&!q.attempted).map(q=>({id:q.id,number:Number(q.number)||0,text:q.text})).sort((a,b)=>a.number-b.number);const active=c.activeQuestionId?c.questions[c.activeQuestionId]:null;res.json({competition:{id:c.id,name:c.name,status:c.status,currentSubject:c.subjects[c.currentSubjectId]||null},contestant:{id:req.contestant.contestantId,name:contestant.name,score:contestant.score||0},myTurn,questions:myTurn?questions:[],activeQuestion:myTurn&&active?{id:active.id,number:active.number,text:active.text,options:active.options,deadline:c.questionDeadline}:null,activeQuestionOwner:c.currentContestantId||null});}catch(e){res.status(e.status||400).json({error:e.message});}});
app.post("/api/contestant/select-question",requireContestant,async(req,res)=>{try{const competitionId=req.contestant.competitionId;const c=await loadCompetition(competitionId);if(c.competitionType!=="contestant_driven"||c.status!=="running")return res.status(409).json({error:"Competition is not running."});if(c.currentContestantId!==req.contestant.contestantId)return res.status(403).json({error:"It is not your turn."});if(c.activeQuestionId)return res.status(409).json({error:"A question is already open."});const q=c.questions[String(req.body.questionId||"")];if(!q||q.subjectId!==c.currentSubjectId||q.attempted)return res.status(404).json({error:"That question is not available."});const deadline=now()+Number(c.subjects[c.currentSubjectId].timerSeconds)*1000;await patch(`competitions/${competitionId}`,{activeQuestionId:q.id,questionDeadline:deadline,activeQuestionOpenedAt:now()});scheduleTimeout(competitionId,deadline);const question={id:q.id,number:q.number,text:q.text,options:q.options,imageUrl:q.imageUrl,deadline,timerSeconds:c.subjects[c.currentSubjectId].timerSeconds,contestantId:req.contestant.contestantId,contestantName:req.contestant.name};emitCompetition(competitionId,"question:opened",question);res.json({question});}catch(e){res.status(e.status||400).json({error:e.message});}});
app.post("/api/contestant/submit-answer",requireContestant,async(req,res)=>{try{const answer=String(req.body.answer||"").toUpperCase();if(!["A","B","C","D"].includes(answer))return res.status(400).json({error:"Choose A, B, C or D."});const c=await loadCompetition(req.contestant.competitionId);if(c.currentContestantId!==req.contestant.contestantId||!c.activeQuestionId)return res.status(403).json({error:"You do not own the active question."});const result=await submitAttempt(req.contestant.competitionId,answer,false);res.json({result});}catch(e){res.status(e.status||400).json({error:e.message});}});

// Competition management
app.post("/api/competitions", requireAdmin, async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const school = String(req.body.school || "").trim();
    if (!name) return res.status(400).json({ error: "Competition name is required." });
    const competitionId = id();
    const c = {
      id: competitionId, name, school, competitionType: ["admin_controlled","contestant_driven","individual"].includes(req.body.competitionType) ? req.body.competitionType : "admin_controlled", status: "draft", setupStage: "contestants", createdAt: now(),
      settings: {
        columns: Math.max(1, Math.min(20, Number(req.body.columns || 10))),
        rows: Math.max(1, Math.min(20, Number(req.body.rows || 4))),
        correctPoints: Number(req.body.correctPoints ?? 10),
        incorrectPoints: Number(req.body.incorrectPoints ?? 0),
        transitionSeconds: Number(req.body.transitionSeconds ?? 10),
        resetTurnEachSubject: Boolean(req.body.resetTurnEachSubject ?? false)
      },
      subjectOrder: [], currentSubjectId: null, currentContestantId: null,
      turnIndex: 0, lastTurnChangeAt: 0, activeQuestionId: null, questionDeadline: null,
      contestants: {}, contestantOrder: [], subjects: {}, questions: {}, attempts: {}, createdBy: req.user.username
    };
    await put(`competitions/${competitionId}`, c);
    res.status(201).json({ competition: safeCompetition(c) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/competitions", requireAdmin, async (req, res) => {
  const all = await get("competitions") || {};
  res.json({ competitions: Object.values(asObject(all)).map(safeCompetition).filter(Boolean) });
});
app.get("/api/competitions/:id", requireAdmin, async (req, res) => {
  try { const c = await loadCompetition(req.params.id); res.json({ competition: c }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
// Issue a short-lived, competition-scoped token for the Operator Console.
app.post("/api/competitions/:id/operator-token", requireAdmin, async(req,res)=>{
  try{
    const c=await loadCompetition(req.params.id);
    if(c.competitionType==="individual")return res.status(409).json({error:"Individual quizzes do not use the Operator Console."});
    const token=jwt.sign({role:"operator",competitionId:req.params.id,username:req.user.username},JWT_SECRET,{expiresIn:"8h"});
    res.json({token,expiresIn:28800});
  }catch(e){res.status(e.status||400).json({error:e.message});}
});
// Competition overview management: edit metadata and explicitly delete a record.
app.patch("/api/competitions/:id/details", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    const name = req.body.name === undefined ? c.name : String(req.body.name || "").trim();
    const school = req.body.school === undefined ? c.school : String(req.body.school || "").trim();
    if (!name) return res.status(400).json({ error: "Competition name is required." });
    await patch(`competitions/${req.params.id}`, { name, school });
    emitCompetition(req.params.id, "competition:details", { name, school });
    res.json({ ok: true, name, school });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.delete("/api/competitions/:id", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.status === "running") return res.status(409).json({ error: "Pause or finish the running competition before deleting it." });
    clearTimeout(timeoutHandles.get(req.params.id));
    timeoutHandles.delete(req.params.id);
    emitCompetition(req.params.id, "competition:deleted", { id: req.params.id });
    await ref(`competitions/${req.params.id}`).remove();
    res.json({ ok: true, deletedId: req.params.id });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

app.patch("/api/competitions/:id/settings", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    const body = req.body || {};
    const allowed = ["columns","rows","correctPoints","incorrectPoints","transitionSeconds","resetTurnEachSubject"];
    const settings = { ...c.settings };
    for (const key of allowed) if (body[key] !== undefined) settings[key] = body[key];
    settings.columns = Math.max(1, Math.min(20, Number(settings.columns)));
    settings.rows = Math.max(1, Math.min(20, Number(settings.rows)));
    settings.correctPoints = Number(settings.correctPoints);
    settings.incorrectPoints = Number(settings.incorrectPoints);
    settings.transitionSeconds = Math.max(0, Number(settings.transitionSeconds));
    await patch(`competitions/${req.params.id}`, { settings });
    emitCompetition(req.params.id, "competition:settings", settings);
    res.json({ settings });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Contestants
app.post("/api/competitions/:id/contestants", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Contestant name is required." });
    const contestantId = id();
    const pin = c.competitionType === "contestant_driven" ? String(crypto.randomInt(100000,1000000)) : null;
    const photoRaw = String(req.body.profilePicture || "").trim();
    let profilePicture = "";
    if (photoRaw.startsWith("data:image/")) {
      if (photoRaw.length > 900000 || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photoRaw)) return res.status(400).json({error:"The photo could not be processed. Choose another image."});
      profilePicture = photoRaw;
    } else if (photoRaw) { try { const u = new URL(photoRaw); if (["http:","https:"].includes(u.protocol)) profilePicture = u.href; } catch {} }
    const contestant = { id: contestantId, name, school: String(req.body.school || ""), profilePicture, score: 0, correct: 0, missed: 0, attempts: 0, joinedAt: now(), ...(pin ? { pinHash: await bcrypt.hash(pin,12), pinUpdatedAt: now() } : {}) };
    await put(`competitions/${req.params.id}/contestants/${contestantId}`, contestant);
    await ref(`competitions/${req.params.id}/contestantOrder`).transaction(order => [...(Array.isArray(order) ? order : Object.keys(c.contestants || {})).filter(pid => pid !== contestantId), contestantId]);
    await patch(`competitions/${req.params.id}`, { setupStage: "contestants" });
    emitCompetition(req.params.id, "contestant:added", contestant);
    const { pinHash, ...safeContestant } = contestant;
    res.status(201).json({ contestant: { ...safeContestant, pin: pin || undefined } });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/setup/submit-contestants", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    if (c.competitionType !== "individual" && !Object.keys(c.contestants || {}).length) return res.status(400).json({ error: "Register at least one contestant before continuing." });
    await patch(`competitions/${req.params.id}`, { setupStage: "subjects", contestantsSubmittedAt: now() });
    res.json({ ok: true, setupStage: "subjects" });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

app.delete("/api/competitions/:id/contestants/:contestantId", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    await ref(`competitions/${req.params.id}/contestants/${req.params.contestantId}`).remove();
    await ref(`competitions/${req.params.id}/contestantOrder`).transaction(order => (Array.isArray(order) ? order : Object.keys(c.contestants || {})).filter(pid => pid !== req.params.contestantId));
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Subjects and question banks
app.post("/api/competitions/:id/subjects", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Subject name is required." });
    const subjectId = id();
    const subject = {
      id: subjectId,
      name,
      order: Number(req.body.order ?? c.subjectOrder.length),
      timerSeconds: Math.max(5, Number(req.body.timerSeconds || 30)),
      questionIds: [],
      published: false
    };
    await put(`competitions/${req.params.id}/subjects/${subjectId}`, subject);
    const order = [...(c.subjectOrder || []), subjectId];
    await patch(`competitions/${req.params.id}`, { subjectOrder: order, setupStage: "subjects" });
    emitCompetition(req.params.id, "subject:added", subject);
    res.status(201).json({ subject });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.patch("/api/competitions/:id/subjects/order", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    const order = req.body.order;
    if (!Array.isArray(order) || order.length !== Object.keys(c.subjects || {}).length || order.some(x => !c.subjects[x])) {
      return res.status(400).json({ error: "Order must contain every subject exactly once." });
    }
    await patch(`competitions/${req.params.id}`, { subjectOrder: order, setupStage: "subjects" });
    res.json({ subjectOrder: order });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.patch("/api/competitions/:id/subjects/:subjectId", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    const subject = c.subjects?.[req.params.subjectId];
    if (!subject) return res.status(404).json({ error: "Subject not found." });
    const update = {};
    if (req.body.name !== undefined) update.name = String(req.body.name).trim();
    if (req.body.timerSeconds !== undefined) update.timerSeconds = Math.max(5, Number(req.body.timerSeconds));
    await patch(`competitions/${req.params.id}/subjects/${req.params.subjectId}`, update);
    res.json({ subject: { ...subject, ...update } });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/subjects/:subjectId/questions", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    const subject = c.subjects?.[req.params.subjectId];
    if (!subject) return res.status(404).json({ error: "Subject not found." });
    if (!Array.isArray(req.body.questions) || !req.body.questions.length) return res.status(400).json({ error: "Provide at least one question." });
    const questions = req.body.questions.map(normalizeQuestion);
    const questionMap = { ...(c.questions || {}) };
    questions.forEach(q => { questionMap[q.id] = { ...q, subjectId: req.params.subjectId, attempted: false }; });
    const questionIds = [...(subject.questionIds || []), ...questions.map(q => q.id)];
    await patch(`competitions/${req.params.id}`, { questions: questionMap });
    await patch(`competitions/${req.params.id}/subjects/${req.params.subjectId}`, { questionIds, published: true });
    emitCompetition(req.params.id, "questions:updated", { subjectId: req.params.subjectId, count: questionIds.length });
    res.status(201).json({ imported: questions.length, questions: questions.map(({answer, ...q}) => q) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post("/api/competitions/:id/setup/complete", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    if (c.competitionType !== "individual" && !Object.keys(c.contestants || {}).length) return res.status(400).json({ error: "Register at least one contestant." });
    if (!(c.subjectOrder || []).length) return res.status(400).json({ error: "Add at least one subject." });
    for (const sid of c.subjectOrder) {
      const subject = c.subjects[sid];
      if (!subject || !subject.published || !(subject.questionIds || []).length) return res.status(400).json({ error: `Publish questions for ${subject?.name || "every subject"} before completing setup.` });
      if (subject.questionIds.some(qid => !c.questions?.[qid])) return res.status(400).json({ error: `Subject ${subject.name} contains a missing question.` });
    }
    await patch(`competitions/${req.params.id}`, { setupStage: "results", setupCompletedAt: now() });
    res.json({ ok: true, setupStage: "results" });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// DOCX import: format expects Question 1, A-D lines and Answer: B
function parseDocxText(text) {
  const source = String(text || "").replace(/\u00a0/g, " ").replace(/\r/g, "\n").replace(/\t+/g, "\n");
  const lines = source.split("\n").map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const questions = [];
  let current = null;
  let activeOption = null;
  const questionStart = /^(?:question\s*)?(\d{1,3})\s*[.)\-:]\s*(.*)$/i;
  const questionWord = /^question\s+(\d+)\s*[:.)\-]?\s*(.*)$/i;
  const optionStart = /^\(?([a-d])\)?(?:\s*[.)\-:]|\s+)\s*(.+)$/i;
  const optionLabelOnly = /^\(?([a-d])\)?[.)\-:]?$/i;
  const answerLine = /^(?:(?:correct\s+)?(?:answer|option)|(?:answer|ans)\s*key|ans|key)\s*[:=\-]?\s*\(?([a-d])\)?\s*$/i;
  const numberedAnswer = /^(?:answer\s*)?(\d{1,3})\s*[:.)\-]\s*([a-d])\s*$/i;

  function begin(number, body) {
    current = { number: Number(number), text: String(body || "").trim(), options: {}, answer: "" };
    questions.push(current); activeOption = null;
  }
  for (const line of lines) {
    if (/^(?:answer\s*key|answers?)$/i.test(line)) { activeOption = null; continue; }
    let m = line.match(questionWord);
    if (m) { begin(m[1], m[2]); continue; }

    // A numbered answer-key line is only treated as an answer after the question body has its alternatives.
    const answerKey = line.match(numberedAnswer);
    if (answerKey && current && Object.keys(current.options).length >= 2) {
      const target = questions.find(q => q.number === Number(answerKey[1]));
      if (target) target.answer = answerKey[2].toUpperCase();
      continue;
    }

    const labelOnly = line.match(optionLabelOnly);
    if (labelOnly && current) { activeOption = labelOnly[1].toUpperCase(); current.options[activeOption] = current.options[activeOption] || ""; continue; }

    const opt = line.match(optionStart);
    if (opt && current) {
      const key = opt[1].toUpperCase();
      current.options[key] = opt[2].trim(); activeOption = key; continue;
    }
    const ans = line.match(answerLine);
    if (ans && current) { current.answer = ans[1].toUpperCase(); activeOption = null; continue; }

    // Standalone question numbers are also common in Word layouts (number on its own line).
    const bareNumber = line.match(/^(\d{1,3})[.)]?$/);
    if (bareNumber && (!current || Number(bareNumber[1]) > current.number)) { begin(bareNumber[1], ""); continue; }

    // Numeric question headings: 1. / 1) / 1: and optional "Question 1" prefix.
    const q = line.match(questionStart);
    if (q && !/^[a-d]\s*[.)\-:]/i.test(line)) {
      const nextNumber = Number(q[1]);
      const isSequential = !current || nextNumber > current.number;
      if (isSequential) { begin(q[1], q[2]); continue; }
    }

    if (!current) continue;
    if (activeOption) current.options[activeOption] += (current.options[activeOption] ? " " : "") + line;
    else current.text += (current.text ? " " : "") + line;
  }
  return questions.filter(q => q.text || Object.keys(q.options).length);
}

app.post("/api/competitions/:id/subjects/:subjectId/import-docx", requireAdmin, upload.single("document"), async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id); assertEditable(c);
    if (!c.subjects?.[req.params.subjectId]) return res.status(404).json({ error: "Subject not found." });
    if (!req.file) return res.status(400).json({ error: "Upload a .docx file using the document field." });
    const extractionId = id();
    const notify = (stage, extra = {}) => io.to("quizarena:admins").emit("docx:extraction", { extractionId, competitionId:req.params.id, subjectId:req.params.subjectId, stage, ...extra });
    notify("started", { fileName:req.file.originalname, size:req.file.size });
    const result = await mammoth.extractRawText({ buffer: req.file.buffer });
    notify("parsing");
    const questions = parseDocxText(result.value);
    if (!questions.length) {
      const message = "No questions detected. Use numbered questions, A-D alternatives and an answer key.";
      notify("failed", { error:message });
      return res.status(422).json({ error: message });
    }
    const invalid = questions.map((q,i)=>({q,i})).filter(x => !x.q.text || !["A","B","C","D"].every(k=>x.q.options[k]) || !x.q.answer);
    const payload = { detected: questions.length, valid: questions.length-invalid.length, invalid: invalid.map(x=>({question:x.i+1, reason:"Missing question text, one or more A-D alternatives, or answer key."})), questions };
    notify("completed", { detected:payload.detected, valid:payload.valid, invalid:payload.invalid.length });
    res.json(payload);
  } catch (e) {
    io.to("quizarena:admins").emit("docx:extraction", { competitionId:req.params.id, subjectId:req.params.subjectId, stage:"failed", error:e.message });
    res.status(400).json({ error: e.message });
  }
});

// Publish/start and live control
app.post("/api/competitions/:id/start", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.status !== "draft") return res.status(409).json({ error: "Only a draft competition can be started here. Use Restart for a finished competition." });
    if (c.competitionType !== "individual" && !Object.keys(c.contestants || {}).length) return res.status(400).json({ error: "Register at least one contestant." });
    if (!(c.subjectOrder || []).length) return res.status(400).json({ error: "Add at least one subject." });
    for (const sid of c.subjectOrder) {
      const s = c.subjects[sid];
      if (!s?.questionIds?.length) return res.status(400).json({ error: `Subject ${s?.name || sid} has no questions.` });
      if (s.questionIds.some(qid => !c.questions?.[qid])) return res.status(400).json({ error: `Subject ${s.name} has missing questions.` });
    }
    const firstSubjectId = c.subjectOrder[0];
    await patch(`competitions/${req.params.id}`, { status: "running", setupStage: "results", currentSubjectId: firstSubjectId, turnIndex: 0, currentContestantId: null, startedAt: now() });
    const updated = await loadCompetition(req.params.id);
    emitCompetition(req.params.id, "competition:started", publicState(updated));
    res.json({ ok: true, state: publicState(updated) });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/restart", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.status !== "finished") return res.status(409).json({ error: "Only a finished competition can be restarted as a new run." });
    if (!(c.subjectOrder || []).length || (c.competitionType !== "individual" && !Object.keys(c.contestants || {}).length)) return res.status(409).json({ error: "Competition setup is incomplete." });
    const firstSubjectId = c.subjectOrder[0];
    const runId = id();
    const snapshot = {
      runId, startedAt: c.startedAt || null, finishedAt: c.finishedAt || now(), archivedAt: now(),
      contestants: c.contestants || {}, attempts: c.attempts || {}, questions: c.questions || {},
      lastResult: c.lastResult || null, currentSubjectId: c.currentSubjectId || null,
      publishedResults: c.publishedResults || null, rankings: rankings(c)
    };
    await put(`competitions/${req.params.id}/history/${runId}`, snapshot);
    const updates = {
      status: "running", setupStage: "results", currentSubjectId: firstSubjectId, currentContestantId: null,
      turnIndex: 0, lastTurnChangeAt: 0, activeQuestionId: null, questionDeadline: null, pausedAt: null, pausedRemainingMs: null,
      startedAt: now(), finishedAt: null, lastResult: null, publishedResults: { published:false, results:[] }, attempts: {}
    };
    for (const [qid, question] of Object.entries(c.questions || {})) updates[`questions/${qid}/attempted`] = false;
    for (const [pid] of Object.entries(c.contestants || {})) {
      updates[`contestants/${pid}/score`] = 0; updates[`contestants/${pid}/correct`] = 0;
      updates[`contestants/${pid}/missed`] = 0; updates[`contestants/${pid}/attempts`] = 0;
    }
    await ref(`competitions/${req.params.id}`).update(updates);
    clearTimeout(timeoutHandles.get(req.params.id)); timeoutHandles.delete(req.params.id);
    const updated = await loadCompetition(req.params.id);
    emitCompetition(req.params.id, "competition:started", publicState(updated));
    res.json({ ok: true, archivedRunId: runId, state: publicState(updated) });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

app.post("/api/competitions/:id/pause", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.status !== "running") return res.status(409).json({ error: "Competition is not running." });
    const remainingMs = c.questionDeadline ? Math.max(0, c.questionDeadline-now()) : null;
    await patch(`competitions/${req.params.id}`, { status: "paused", pausedAt: now(), pausedRemainingMs: remainingMs });
    clearTimeoutHandle(req.params.id);
    emitCompetition(req.params.id, "competition:paused", { remainingMs });
    res.json({ ok: true, remainingMs });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/resume", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.status !== "paused") return res.status(409).json({ error: "Competition is not paused." });
    const deadline = c.activeQuestionId ? now() + Number(c.pausedRemainingMs || 0) : null;
    await patch(`competitions/${req.params.id}`, { status: "running", questionDeadline: deadline, resumedAt: now(), pausedAt: null, pausedRemainingMs: null });
    if (deadline) scheduleTimeout(req.params.id, deadline);
    emitCompetition(req.params.id, "competition:resumed", { deadline });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
async function selectContestantManually(competitionId, requestedId) {
  const requested = String(requestedId || "").trim();
  if (!requested) throw Object.assign(new Error("Choose a contestant first."), { status:400 });

  const c = await loadCompetition(competitionId);
  if (!c || !["running", "paused"].includes(c.status)) {
    throw Object.assign(new Error("Competition is not active."), { status:409 });
  }
  if (c.activeQuestionId) {
    throw Object.assign(new Error("The current question is still open. Finish it before selecting another contestant."), { status:409 });
  }

  // Accept either the Firebase record key (preferred) or the legacy embedded
  // contestant.id. Persist the Firebase key as currentContestantId because all
  // score and attempt writes address contestants by that key.
  const contestantRecords = asObject(c.contestants);
  const contestantId = Object.prototype.hasOwnProperty.call(contestantRecords, requested)
    ? requested
    : Object.keys(contestantRecords).find(key => String(contestantRecords[key]?.id || "") === requested);
  if (!contestantId || !contestantRecords[contestantId]) {
    throw Object.assign(new Error("The selected contestant is not registered in this competition. Refresh the Operator Console and try again."), { status:404 });
  }

  const contestant = contestantRecords[contestantId];
  const nextTurnIndex = Math.max(0, Number(c.turnIndex) || 0) + 1;
  await patch(`competitions/${competitionId}`, {
    currentContestantId: contestantId,
    turnIndex: nextTurnIndex,
    lastTurnChangeAt: now()
    // Do not clear lastResult here. Its own five-second expiry is independent
    // of when the admin chooses the next contestant.
  });

  return { ...contestant, id: contestantId, turnIndex: nextTurnIndex };
}
app.post("/api/competitions/:id/select-contestant", requireAdmin, async (req, res) => {
  try {
    const selected = await selectContestantManually(req.params.id, req.body.contestantId);
    emitCompetition(req.params.id, "turn:changed", {
      contestantId:selected.id,
      contestantName:selected.name,
      turnIndex:selected.turnIndex,
      adminSelected:true
    });
    res.json({ contestant:selected, turnIndex:selected.turnIndex, adminSelected:true });
  } catch (e) { res.status(e.status || 400).json({ error:e.message }); }
});
app.post("/api/competitions/:id/open-question", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.competitionType === "contestant_driven") return res.status(403).json({ error: "Contestants must select questions from their own devices in this mode." });
    if (c.status !== "running") return res.status(409).json({ error: "Competition must be running." });
    if (c.activeQuestionId) return res.status(409).json({ error: "Another question is already open." });
    if (!c.currentContestantId) return res.status(409).json({ error: "Select the contestant whose turn it is." });
    const q = c.questions?.[req.body.questionId];
    if (!q || q.subjectId !== c.currentSubjectId) return res.status(404).json({ error: "Question not found in the current subject." });
    if (q.attempted) return res.status(409).json({ error: "This question has already been attempted." });
    const subject = c.subjects[c.currentSubjectId];
    const deadline = now() + Number(subject.timerSeconds)*1000;
    await patch(`competitions/${req.params.id}`, { activeQuestionId: q.id, questionDeadline: deadline, activeQuestionOpenedAt: now() });
    scheduleTimeout(req.params.id, deadline);
    const publicQuestion = { id:q.id, number:q.number, text:q.text, options:q.options, imageUrl:q.imageUrl, deadline, timerSeconds:subject.timerSeconds, contestantId:c.currentContestantId, contestantName:c.contestants[c.currentContestantId].name };
    emitCompetition(req.params.id, "question:opened", publicQuestion);
    res.json({ question: publicQuestion });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
function scheduleResultClear(competitionId, resultId, expiresAt) {
  const previous = resultClearHandles.get(competitionId);
  if (previous) clearTimeout(previous);
  const delay = Math.max(0, Number(expiresAt) - now());
  const handle = setTimeout(async () => {
    try {
      const current = await get(`competitions/${competitionId}/lastResult`);
      // Never clear a newer result if a later attempt has already completed.
      if (current && String(current.id) === String(resultId)) {
        await patch(`competitions/${competitionId}`, { lastResult: null, lastResultExpiresAt: null });
        emitCompetition(competitionId, "result:cleared", { resultId });
      }
    } catch (error) {
      console.error("Could not clear expired question result:", error.message);
    } finally {
      if (resultClearHandles.get(competitionId) === handle) resultClearHandles.delete(competitionId);
    }
  }, delay);
  if (typeof handle.unref === "function") handle.unref();
  resultClearHandles.set(competitionId, handle);
}

async function submitAttempt(competitionId, answer, timedOut=false) {
  const c = await loadCompetition(competitionId);
  if (!c.activeQuestionId) throw Object.assign(new Error("There is no active question."), { status:409 });
  if (c.status !== "running") throw Object.assign(new Error("Competition is paused."), { status:409 });
  const q = c.questions[c.activeQuestionId];
  if (!q || q.attempted) throw Object.assign(new Error("Question is already closed."), { status:409 });
  if (!timedOut && now() > Number(c.questionDeadline || 0)) {
    return submitAttempt(competitionId, "", true);
  }
  const correct = !timedOut && String(answer).toUpperCase() === q.answer;
  const contestantId = c.currentContestantId;
  const contestant = c.contestants[contestantId];
  const points = correct ? Number(c.settings.correctPoints) : Number(c.settings.incorrectPoints);
  const attemptId = id();
  const attempt = { id:attemptId, questionId:q.id, questionNumber:q.number, subjectId:q.subjectId, contestantId, contestantName:contestant.name, answer:timedOut ? null : String(answer).toUpperCase(), correct, timedOut, correctAnswer:q.answer, points, submittedAt:now() };
  const updates = {};
  updates[`competitions/${competitionId}/questions/${q.id}/attempted`] = true;
  updates[`competitions/${competitionId}/attempts/${attemptId}`] = attempt;
  updates[`competitions/${competitionId}/contestants/${contestantId}/score`] = Number(contestant.score || 0)+points;
  updates[`competitions/${competitionId}/contestants/${contestantId}/attempts`] = Number(contestant.attempts || 0)+1;
  updates[`competitions/${competitionId}/contestants/${contestantId}/${correct ? "correct" : "missed"}`] = Number(contestant[correct ? "correct" : "missed"] || 0)+1;
  updates[`competitions/${competitionId}/activeQuestionId`] = null;
  updates[`competitions/${competitionId}/questionDeadline`] = null;
  // In contestant-driven mode, close the turn after the result. The operator must explicitly assign the next contestant.
  if (c.competitionType === "contestant_driven") updates[`competitions/${competitionId}/currentContestantId`] = null;
  updates[`competitions/${competitionId}/lastResult`] = attempt;
  const resultExpiresAt = now() + 5000;
  updates[`competitions/${competitionId}/lastResultExpiresAt`] = resultExpiresAt;
  await ref().update(updates);
  clearTimeout(timeoutHandles.get(competitionId));
  scheduleResultClear(competitionId, attemptId, resultExpiresAt);
  emitCompetition(competitionId, "answer:result", { ...attempt, questionText:q.text, options:q.options, contestantScore:Number(contestant.score || 0)+points, resultExpiresAt });
  return attempt;
}
app.post("/api/competitions/:id/submit-answer", requireAdmin, async (req, res) => {
  try {
    const current = await loadCompetition(req.params.id);
    if (current.competitionType === "contestant_driven") return res.status(403).json({ error: "Contestants must submit answers from their own devices in this mode." });
    const answer = String(req.body.answer || "").toUpperCase();
    if (!["A","B","C","D"].includes(answer)) return res.status(400).json({ error: "Answer must be A, B, C or D." });
    const result = await submitAttempt(req.params.id, answer, false);
    res.json({ result });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/close-question", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (!c.activeQuestionId) return res.status(409).json({ error: "No active question." });
    const q = c.questions[c.activeQuestionId];
    const attempt = await submitAttempt(req.params.id, "", true);
    res.json({ result: attempt, correctAnswer: q.answer });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/next-subject", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.activeQuestionId) return res.status(409).json({ error: "Close the active question first." });
    const index = c.subjectOrder.indexOf(c.currentSubjectId);
    const nextId = c.subjectOrder[index+1];
    if (!nextId) return res.status(409).json({ error: "There are no more subjects. Finish the competition." });
    const updates = { currentSubjectId:nextId };
    if (c.settings.resetTurnEachSubject) { updates.turnIndex=0; updates.currentContestantId=null; updates.lastTurnChangeAt=0; }
    await patch(`competitions/${req.params.id}`, updates);
    emitCompetition(req.params.id, "subject:changed", { subject:c.subjects[nextId], transitionSeconds:c.settings.transitionSeconds });
    res.json({ subject:c.subjects[nextId] });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/finish", requireAdmin, async (req, res) => {
  try {
    let c = await loadCompetition(req.params.id);
    if (!["running", "paused"].includes(c.status)) return res.status(409).json({ error: "Only a running or paused competition can be finished." });
    if (c.activeQuestionId) {
      // Finishing during an open question closes it as a timeout so the answer and score are recorded consistently.
      if (c.status === "paused") {
        await patch(`competitions/${req.params.id}`, { status: "running", questionDeadline: now(), pausedRemainingMs: null });
      }
      await submitAttempt(req.params.id, "", true);
      c = await loadCompetition(req.params.id);
    }
    await patch(`competitions/${req.params.id}`, { status:"finished", finishedAt:now(), pausedAt:null, pausedRemainingMs:null });
    clearTimeoutHandle(req.params.id);
    const updated = await loadCompetition(req.params.id);
    const results = rankings(updated);
    emitCompetition(req.params.id, "competition:finished", { results });
    res.json({ results });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/publish-results", requireAdmin, async (req, res) => {
  try {
    const c = await loadCompetition(req.params.id);
    if (c.status !== "finished") return res.status(409).json({ error: "Finish the competition before publishing its results." });
    const results = rankings(c);
    let previousRank = 0, previousScore = null;
    const rankedResults = results.map((person, index) => {
      const score = Number(person.score || 0);
      const rank = previousScore !== null && score === previousScore ? previousRank : index + 1;
      previousRank = rank; previousScore = score;
      return { ...person, rank };
    });
    const publishedResults = { published: true, publishedAt: now(), results: rankedResults };
    await patch(`competitions/${req.params.id}`, { publishedResults });
    emitCompetition(req.params.id, "results:published", publishedResults);
    res.json({ publishedResults });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/competitions/:id/unpublish-results", requireAdmin, async (req, res) => {
  try {
    await patch(`competitions/${req.params.id}`, { "publishedResults/published": false, "publishedResults/unpublishedAt": now() });
    emitCompetition(req.params.id, "results:unpublished", { published: false });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.get("/api/competitions/:id/results", requireAdmin, async (req, res) => {
  try { const c = await loadCompetition(req.params.id); res.json({ results:rankings(c) }); }
  catch (e) { res.status(e.status || 500).json({ error:e.message }); }
});
function rankings(c) {
  return Object.values(c.contestants || {}).map(x => ({ id:x.id, name:x.name, school:x.school, profilePicture:x.profilePicture||"", score:x.score||0, correct:x.correct||0, missed:x.missed||0, attempts:x.attempts||0 }))
    .sort((a,b)=>b.score-a.score || b.correct-a.correct || a.missed-b.missed);
}
function publicState(c) {
  const subject = c.subjects?.[c.currentSubjectId] || null;
  const contestantIds = Array.isArray(c.contestantOrder) ? c.contestantOrder : Object.keys(c.contestants || {});
  const contestants = contestantIds.map(pid => {const p=c.contestants[pid];if(!p)return null;const {pinHash,...safe}=p;return safe;}).filter(Boolean);
  const questions = subject ? (subject.questionIds || []).map(qid => {
    const q=c.questions[qid]; return q ? {id:q.id,number:q.number,attempted:!!q.attempted}:null;
  }).filter(Boolean) : [];
  const active = c.activeQuestionId ? c.questions[c.activeQuestionId] : null;
  return {
    id:c.id,name:c.name,school:c.school,status:c.status,competitionType:c.competitionType||"admin_controlled",settings:c.settings,pausedRemainingMs:c.pausedRemainingMs || null,
    subject:subject ? {id:subject.id,name:subject.name,timerSeconds:subject.timerSeconds}:null,
    contestants, currentContestantId:c.currentContestantId,
    currentContestant: (()=>{const p=c.contestants?.[c.currentContestantId];if(!p)return null;const {pinHash,...safe}=p;return safe;})(),
    questions, activeQuestion:active ? {id:active.id,number:active.number,text:active.text,options:active.options,imageUrl:active.imageUrl,deadline:c.questionDeadline}:null,
    lastResult:c.lastResult || null, rankings:rankings(c), publishedResults:c.publishedResults || { published:false, results:[] }
  };
}
app.get("/api/public/competitions/:id/state", async (req,res)=>{
  try { const c=await loadCompetition(req.params.id); res.json({state:publicState(c)}); }
  catch(e){res.status(e.status||500).json({error:e.message});}
});

// Socket connections: audience/operator screens join by competition ID.
io.on("connection", socket => {
  socket.on("admin:join", token => {
    try {
      const payload = jwt.verify(String(token || ""), JWT_SECRET);
      if (payload.role === "admin") socket.join("quizarena:admins");
    } catch { socket.emit("admin:error", { error: "Admin notification authentication failed." }); }
  });
  socket.on("competition:join", async ({competitionId}={}) => {
    if (!competitionId) return;
    try {
      const c=await loadCompetition(competitionId);
      socket.join(`competition:${competitionId}`);
      socket.emit("competition:state", publicState(c));
    } catch { socket.emit("competition:error",{error:"Competition not found."}); }
  });
});

function clearTimeoutHandle(competitionId) {
  const handle=timeoutHandles.get(competitionId);
  if(handle) clearTimeout(handle);
  timeoutHandles.delete(competitionId);
}
function scheduleTimeout(competitionId, deadline) {
  clearTimeoutHandle(competitionId);
  const delay=Math.max(0,deadline-now());
  const handle=setTimeout(async()=>{
    try {
      const c=await loadCompetition(competitionId);
      if(c.status==="running" && c.activeQuestionId && Number(c.questionDeadline)===Number(deadline)) {
        await submitAttempt(competitionId,"",true);
      }
    } catch(e) { console.error("Question timeout processing failed:",e.message); }
  },delay);
  timeoutHandles.set(competitionId,handle);
}
app.use((err, req, res, next) => {
  console.error("Request failed:", err);
  if (res.headersSent) return next(err);
  const status = err.status || (err instanceof SyntaxError && "body" in err ? 400 : 500);
  res.status(status).json({ error: err.message || "Request failed." });
});
async function recoverPersistedCompetitionTimers() {
  try {
    const all = asObject(await get("competitions"));
    for (const [competitionId, raw] of Object.entries(all)) {
      if (!raw) continue;
      const c = await loadCompetition(competitionId);
      // Firebase is the source of truth. Re-arm timers for live questions after process restart.
      if (c.status === "running" && c.activeQuestionId && Number(c.questionDeadline) > 0) {
        scheduleTimeout(competitionId, Number(c.questionDeadline));
      }
      // Restore result-overlay cleanup if the process stopped during the five-second display.
      if (c.lastResult && Number(c.lastResultExpiresAt) > 0) {
        scheduleResultClear(competitionId, c.lastResult.id, Number(c.lastResultExpiresAt));
      }
    }
    console.log("QuizArena recovery scan completed.");
  } catch (e) {
    console.error("QuizArena recovery scan failed:", e.message);
  }
}
server.listen(PORT, async()=>{
  console.log(`QuizArena server listening on ${PORT}`);
  await recoverPersistedCompetitionTimers();
});

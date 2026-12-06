const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const zlib = require("zlib");

// Load .env locally without requiring external dotenv packages
(function loadLocalEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env) || process.env[key] === "") {
        process.env[key] = val;
      }
    }
  } catch (_) {}
})();

const PORT = Number(process.env.PORT) || 3000;
const ENV_FACULTY_CODE = (process.env.FACULTY_CODE || "").trim();
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const DB_PATH = path.join(DATA_DIR, "db.json");

const MAX_BODY_BYTES = 16 * 1024;
const MAX_UPLOAD_BODY_BYTES = 7 * 1024 * 1024; // ~5MB file after base64 overhead
const POST_COOLDOWN_MS = 3500;
const HEARTBEAT_MS = 20000;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8"
};

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function randomRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return code;
}

function defaultFacultyCode() {
  return ENV_FACULTY_CODE || String(crypto.randomInt(1000, 10000));
}

function hashPassword(password, salt) {
  const useSalt = salt || crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), useSalt, 64).toString("hex");
  return { salt: useSalt, hash: derived };
}

function verifyPassword(password, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHash, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function getLocalUrls(port) {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (addr.address.startsWith("169.254.")) continue;
      let score = 0;
      const lname = name.toLowerCase();
      if (addr.address.startsWith("192.168.137.")) score += 50;
      else if (addr.address.startsWith("172.20.10.")) score += 45;
      else if (addr.address.startsWith("192.168.")) score += 35;
      else if (addr.address.startsWith("10.")) score += 25;
      if (lname.includes("wi-fi") || lname.includes("wifi") || lname.includes("wlan")) score += 20;
      if (lname.includes("vethernet") || lname.includes("docker") || lname.includes("vmware") || lname.includes("virtual")) score -= 40;
      candidates.push({ name, address: addr.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((c) => `http://${c.address}:${port}`);
}

function isLocalRequest(req) {
  if (req.headers["x-forwarded-for"] || req.headers["forwarded"]) return false;
  const remote = req.socket.remoteAddress || "";
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

function getRequestOrigin(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`).split(",")[0].trim();
  const isLoopbackHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  if (isLocalRequest(req) && isLoopbackHost) {
    const lan = getLocalUrls(PORT);
    if (lan.length > 0) return lan[0];
  }
  return `${proto}://${host}`;
}

function normalizeRollNo(raw) {
  return String(raw || "").trim().toUpperCase();
}

function isValidRollNo(rollNo) {
  return /^[A-Z0-9][A-Z0-9\-/]{0,18}[A-Z0-9]$/.test(rollNo);
}

function sanitizeFileName(name) {
  const base = path.basename(String(name || "file")).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.slice(0, 80) || "attachment";
}

// Persistent JSON Store for Admin, Classes, Faculties, Students, Sessions & Live Rooms
function loadDb() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
      return {
        admins: Array.isArray(parsed.admins) ? parsed.admins : [],
        faculties: Array.isArray(parsed.faculties) ? parsed.faculties : [],
        students: Array.isArray(parsed.students) ? parsed.students : [],
        classes: Array.isArray(parsed.classes) ? parsed.classes : [],
        defaultRoomCode: typeof parsed.defaultRoomCode === "string" ? parsed.defaultRoomCode : "",
        adminSessions: Array.isArray(parsed.adminSessions) ? parsed.adminSessions : [],
        roomsState: parsed.roomsState && typeof parsed.roomsState === "object" ? parsed.roomsState : {}
      };
    }
  } catch (_) {}
  return { admins: [], faculties: [], students: [], classes: [], defaultRoomCode: "", adminSessions: [], roomsState: {} };
}

const db = loadDb();
const adminTokens = new Map(); // token -> { adminId, username, name, role, collegeName, createdAt }
const rooms = new Map();
let saveTimer = null;

function serializeQuizForDisk(quiz) {
  if (!quiz) return null;
  return {
    id: quiz.id,
    title: quiz.title,
    difficulty: quiz.difficulty,
    questionModel: quiz.questionModel,
    generator: quiz.generator,
    sourceLabel: quiz.sourceLabel,
    launched: Boolean(quiz.launched),
    timePerQuestion: quiz.timePerQuestion || 20,
    minStudents: quiz.minStudents || null,
    phase: quiz.phase || "draft",
    currentIndex: quiz.currentIndex || 0,
    questionStartedAt: quiz.questionStartedAt || null,
    questionEndsAt: quiz.questionEndsAt || null,
    createdAt: quiz.createdAt,
    questions: Array.isArray(quiz.questions) ? quiz.questions : [],
    questionAnswers: Array.from((quiz.questionAnswers || new Map()).entries()).map(([qId, qMap]) => [
      qId,
      Array.from(qMap.entries())
    ]),
    scoredQuestions: Array.from(quiz.scoredQuestions || []),
    leaderboard: Array.from((quiz.leaderboard || new Map()).entries()),
    submissions: Array.from((quiz.submissions || new Map()).entries())
  };
}

function hydrateQuizFromDisk(raw) {
  if (!raw || typeof raw !== "object") return null;
  const qAnswers = new Map();
  if (Array.isArray(raw.questionAnswers)) {
    for (const [qId, entries] of raw.questionAnswers) {
      qAnswers.set(qId, new Map(Array.isArray(entries) ? entries : []));
    }
  }
  return {
    ...raw,
    questionAnswers: qAnswers,
    scoredQuestions: new Set(Array.isArray(raw.scoredQuestions) ? raw.scoredQuestions : []),
    leaderboard: new Map(Array.isArray(raw.leaderboard) ? raw.leaderboard : []),
    submissions: new Map(Array.isArray(raw.submissions) ? raw.submissions : [])
  };
}

function serializeRoomForDisk(room) {
  return {
    roomCode: room.roomCode,
    className: room.className,
    facultyName: room.facultyName || "",
    facultyPin: room.facultyPin,
    facultyTokens: Array.from(room.facultyTokens).slice(-40),
    blockedRolls: Array.from(room.blockedRolls),
    pausedMistakes: Boolean(room.pausedMistakes),
    pausedDoubts: Boolean(room.pausedDoubts),
    reviewOpen: Boolean(room.reviewOpen),
    classEnded: Boolean(room.classEnded),
    classEndedAt: room.classEndedAt || null,
    closed: Boolean(room.closed),
    reviews: Array.from(room.reviews.entries()),
    aiDoubtStatus: room.aiDoubtStatus && room.aiDoubtStatus.state === "running" ? null : (room.aiDoubtStatus || null),
    quiz: serializeQuizForDisk(room.quiz),
    items: room.items.map((it) => ({ ...it, votes: Array.from(it.votes || []) })),
    resources: room.resources,
    lastActiveAt: room.lastActiveAt || Date.now()
  };
}

function createRoomState(code, pin, className, facultyName, saved = null) {
  const room = {
    roomCode: code,
    className: (saved && saved.className) || className || `Class ${code}`,
    facultyName: (saved && saved.facultyName) || facultyName || "",
    facultyPin: pin || (saved && saved.facultyPin) || defaultFacultyCode(),
    facultyTokens: new Set(Array.isArray(saved?.facultyTokens) ? saved.facultyTokens : []),
    blockedRolls: new Set(Array.isArray(saved?.blockedRolls) ? saved.blockedRolls : []),
    pausedMistakes: Boolean(saved?.pausedMistakes),
    pausedDoubts: Boolean(saved?.pausedDoubts),
    reviewOpen: Boolean(saved?.reviewOpen),
    classEnded: Boolean(saved?.classEnded),
    classEndedAt: saved?.classEndedAt || null,
    closed: Boolean(saved?.closed),
    reviews: new Map(Array.isArray(saved?.reviews) ? saved.reviews : []), // rollNo -> { rating, tags, comment, createdAt }
    aiDoubtStatus: saved?.aiDoubtStatus || null,
    quiz: hydrateQuizFromDisk(saved?.quiz),
    items: Array.isArray(saved?.items)
      ? saved.items.map((it) => ({ ...it, votes: new Set(Array.isArray(it.votes) ? it.votes : []) }))
      : [],
    resources: Array.isArray(saved?.resources) ? saved.resources : [],
    clients: new Map(), // res -> { clientId, isFaculty, rollNo, inQuiz }
    pollPresence: new Map(), // clientId -> { isFaculty, rollNo, inQuiz, lastSeenAt }
    lastPostAt: new Map(),
    lastActiveAt: saved?.lastActiveAt || Date.now()
  };
  return room;
}

function saveDb() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const now = Date.now();
    const maxAgeMs = 7 * 24 * 60 * 60 * 1000;
    const validAdminSessions = Array.from(adminTokens.entries())
      .filter(([, meta]) => !meta.createdAt || now - meta.createdAt <= maxAgeMs)
      .slice(-80);
    const roomsState = {};
    for (const [code, room] of rooms.entries()) {
      roomsState[code] = serializeRoomForDisk(room);
    }
    const payload = {
      admins: db.admins,
      faculties: db.faculties,
      students: db.students,
      classes: db.classes,
      defaultRoomCode,
      adminSessions: validAdminSessions,
      roomsState
    };
    const tmpPath = `${DB_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    try {
      fs.renameSync(tmpPath, DB_PATH);
    } catch (_) {
      fs.writeFileSync(DB_PATH, JSON.stringify(payload, null, 2), "utf8");
      try { fs.unlinkSync(tmpPath); } catch (_e) {}
    }
  } catch (_) {}
}

function scheduleSaveDb() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveDb();
  }, 120);
  if (saveTimer.unref) saveTimer.unref();
}

for (const [token, meta] of db.adminSessions) {
  if (token && meta) adminTokens.set(token, meta);
}

// Hydrate Admin-created classes + any persisted live room state on boot
for (const cls of db.classes) {
  if (cls.roomCode) {
    const saved = db.roomsState[cls.roomCode] || null;
    const room = createRoomState(cls.roomCode, cls.facultyCode, cls.name, cls.facultyName, saved);
    if (cls.active === false) room.closed = true;
    rooms.set(cls.roomCode, room);
  }
}
for (const [code, saved] of Object.entries(db.roomsState || {})) {
  if (!rooms.has(code) && saved && saved.roomCode) {
    rooms.set(code, createRoomState(code, saved.facultyPin, saved.className, saved.facultyName, saved));
  }
}

let defaultRoomCode =
  (db.defaultRoomCode && rooms.has(db.defaultRoomCode) && db.defaultRoomCode) ||
  db.classes.find((c) => c.active !== false)?.roomCode ||
  Array.from(rooms.keys())[0] ||
  randomRoomCode();
if (!rooms.has(defaultRoomCode)) {
  const pin = defaultFacultyCode();
  rooms.set(defaultRoomCode, createRoomState(defaultRoomCode, pin, "Live Lecture"));
}

function getRoom(code) {
  const key = String(code || "").trim().toUpperCase();
  if (!key) return null;
  const r = rooms.get(key);
  if (r) r.lastActiveAt = Date.now();
  return r || null;
}

function serializeItem(item, clientId, isFaculty, rollNo, revealPostClass = false) {
  const isOwner = Boolean((clientId && item.clientId === clientId) || (rollNo && item.rollNo === rollNo));
  return {
    id: item.id,
    type: item.type,
    text: item.text,
    rollNo: isFaculty ? item.rollNo : undefined,
    author: isFaculty ? item.rollNo : (isOwner ? `You (${item.rollNo})` : "Classmate"),
    isOwner,
    status: item.status,
    createdAt: item.createdAt,
    votes: item.votes.size,
    voted: clientId ? item.votes.has(clientId) : false,
    // Strictly private to the asking student once class ends (and visible to faculty)
    aiAnswer: item.aiAnswer && (isOwner || isFaculty) && (isFaculty || revealPostClass) ? item.aiAnswer : undefined,
    facultyAnswer: item.facultyAnswer || undefined
  };
}

function serializeResource(r) {
  return {
    id: r.id,
    title: r.title,
    noteText: r.noteText,
    fileName: r.fileName || null,
    fileSize: r.fileSize || 0,
    downloadUrl: r.storedName ? `/api/resources/${encodeURIComponent(r.roomCode)}/${encodeURIComponent(r.id)}/download` : null,
    createdAt: r.createdAt
  };
}

function getUniqueStudentCount(room) {
  const now = Date.now();
  const ids = new Set();
  for (const meta of room.clients.values()) {
    if (!meta.isFaculty && (meta.clientId || meta.rollNo)) {
      ids.add(meta.clientId || meta.rollNo);
    }
  }
  if (room.pollPresence) {
    for (const [cid, p] of room.pollPresence.entries()) {
      if (now - p.lastSeenAt > 12000) {
        room.pollPresence.delete(cid);
        continue;
      }
      if (!p.isFaculty) ids.add(cid);
    }
  }
  return ids.size;
}

function getQuizLiveStudents(room) {
  const now = Date.now();
  const byKey = new Map();
  for (const meta of room.clients.values()) {
    if (!meta.isFaculty && meta.inQuiz) {
      const key = meta.rollNo || meta.clientId;
      if (key) byKey.set(key, meta.rollNo || key);
    }
  }
  if (room.pollPresence) {
    for (const [cid, p] of room.pollPresence.entries()) {
      if (now - p.lastSeenAt > 12000) {
        room.pollPresence.delete(cid);
        continue;
      }
      if (!p.isFaculty && p.inQuiz) {
        const key = p.rollNo || cid;
        if (key) byKey.set(key, p.rollNo || key);
      }
    }
  }
  const rolls = Array.from(byKey.values()).sort((a, b) => a.localeCompare(b));
  return { count: byKey.size, rolls };
}

function buildPresencePayload(room, isFaculty) {
  const quizLive = getQuizLiveStudents(room);
  return {
    connectedCount: getUniqueStudentCount(room),
    quizLiveCount: quizLive.count,
    quizLiveRolls: isFaculty ? quizLive.rolls : undefined,
    students: isFaculty ? getRoomStudentsList(room) : undefined
  };
}

function getRoomStudentsList(room) {
  const now = Date.now();
  const onlineRolls = new Set();
  for (const meta of room.clients.values()) {
    if (!meta.isFaculty && meta.rollNo) onlineRolls.add(meta.rollNo);
  }
  if (room.pollPresence) {
    for (const [cid, p] of room.pollPresence.entries()) {
      if (now - p.lastSeenAt <= 12000 && !p.isFaculty && p.rollNo) {
        onlineRolls.add(p.rollNo);
      }
    }
  }
  const rosterByRoll = new Map();
  for (const s of db.students) {
    if (s.roomCode === room.roomCode) rosterByRoll.set(s.rollNo, s.name);
  }
  const allRolls = new Set([...onlineRolls, ...rosterByRoll.keys()]);
  return Array.from(allRolls)
    .map((rollNo) => ({
      rollNo,
      name: rosterByRoll.get(rollNo) || "Joined Live",
      online: onlineRolls.has(rollNo)
    }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.rollNo.localeCompare(b.rollNo));
}

function buildReviewSummary(room, rollNo, isFaculty) {
  const all = Array.from(room.reviews.values());
  const totalReviews = all.length;
  const sum = all.reduce((acc, r) => acc + r.rating, 0);
  const avgRating = totalReviews ? Number((sum / totalReviews).toFixed(1)) : 0;

  if (!isFaculty) {
    return {
      open: room.reviewOpen,
      classEnded: Boolean(room.classEnded),
      endedAt: room.classEndedAt || null,
      totalReviews,
      avgRating,
      myReview: rollNo && room.reviews.has(rollNo) ? room.reviews.get(rollNo) : null
    };
  }

  const tagCounts = {};
  const ratingCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const comments = [];
  for (const r of all) {
    ratingCounts[r.rating] = (ratingCounts[r.rating] || 0) + 1;
    for (const t of r.tags) {
      tagCounts[t] = (tagCounts[t] || 0) + 1;
    }
    if (r.comment) {
      comments.push({ rating: r.rating, tags: r.tags, comment: r.comment, createdAt: r.createdAt });
    }
  }
  comments.sort((a, b) => b.createdAt - a.createdAt);

  return {
    open: room.reviewOpen,
    classEnded: Boolean(room.classEnded),
    endedAt: room.classEndedAt || null,
    totalReviews,
    avgRating,
    tagCounts,
    ratingCounts,
    comments,
    aiDoubtStatus: room.aiDoubtStatus || null
  };
}

function finalizeQuestionScores(quiz, qIdx) {
  if (!quiz || !Array.isArray(quiz.questions)) return false;
  if (qIdx < 0 || qIdx >= quiz.questions.length) return false;
  if (!quiz.scoredQuestions) quiz.scoredQuestions = new Set();
  if (quiz.scoredQuestions.has(qIdx)) return false;
  quiz.scoredQuestions.add(qIdx);

  const q = quiz.questions[qIdx];
  const qMap = quiz.questionAnswers ? quiz.questionAnswers.get(q.id) : null;
  if (!qMap) return true;

  const totalMs = (quiz.timePerQuestion || 20) * 1000;
  const endsAt = quiz.questionEndsAt || Date.now();

  for (const ans of qMap.values()) {
    const picked = ans.selectedIndices || [];
    const isCorrect =
      picked.length === q.correctIndices.length &&
      picked.every((v, idx) => v === q.correctIndices[idx]);

    let points = 0;
    if (isCorrect) {
      const remainingMs = Math.max(0, endsAt - (ans.answeredAt || endsAt));
      const speedBonus = Math.round(500 * Math.min(1, remainingMs / Math.max(1000, totalMs)));
      points = 1000 + speedBonus;
    }

    ans.isCorrect = isCorrect;
    ans.points = points;
    ans.decided = true;

    if (!quiz.leaderboard) quiz.leaderboard = new Map();
    const prevBoard = quiz.leaderboard.get(ans.rollNo) || {
      rollNo: ans.rollNo,
      points: 0,
      correctCount: 0,
      answeredCount: 0
    };
    prevBoard.points += points;
    if (isCorrect) prevBoard.correctCount += 1;
    prevBoard.answeredCount += 1;
    quiz.leaderboard.set(ans.rollNo, prevBoard);
  }
  return true;
}

function clearQuizTimer(room) {
  if (room && room._quizTimer) {
    clearTimeout(room._quizTimer);
    room._quizTimer = null;
  }
}

function scheduleQuizTimer(room) {
  clearQuizTimer(room);
  const qz = room && room.quiz;
  if (!qz || !qz.launched || qz.phase !== "question" || !qz.questionEndsAt) return;
  const delay = Math.max(20, qz.questionEndsAt - Date.now());
  room._quizTimer = setTimeout(() => {
    room._quizTimer = null;
    if (!room.quiz || !room.quiz.launched || room.quiz.phase !== "question") return;
    if (Date.now() >= (room.quiz.questionEndsAt || 0)) {
      finalizeQuestionScores(room.quiz, room.quiz.currentIndex);
      room.quiz.phase = "reveal";
      broadcastSnapshot(room, true);
    }
  }, delay);
  if (room._quizTimer.unref) room._quizTimer.unref();
}

for (const restoredRoom of rooms.values()) {
  if (restoredRoom.quiz && restoredRoom.quiz.launched && restoredRoom.quiz.phase === "question") {
    scheduleQuizTimer(restoredRoom);
  }
}

function buildQuizForSnapshot(room, rollNo, isFaculty) {
  const quiz = room.quiz;
  if (!quiz) return null;
  if (!isFaculty && !quiz.launched) return null;

  // Decide & reveal automatically if the timer has elapsed
  if (quiz.launched && quiz.phase === "question" && quiz.questionEndsAt && Date.now() >= quiz.questionEndsAt) {
    finalizeQuestionScores(quiz, quiz.currentIndex);
    quiz.phase = "reveal";
    clearQuizTimer(room);
  }

  const submission = rollNo ? quiz.submissions.get(rollNo) || null : null;
  const submissionsList = Array.from(quiz.submissions.values());
  const totalSubmissions = submissionsList.length;
  const totalQuestions = quiz.questions.length;
  const avgScore =
    totalSubmissions > 0
      ? Number((submissionsList.reduce((acc, s) => acc + s.score, 0) / totalSubmissions).toFixed(1))
      : 0;

  const qAnswersMap = quiz.questionAnswers || new Map();
  const currentQ = quiz.questions[quiz.currentIndex] || null;
  const curMap = currentQ ? qAnswersMap.get(currentQ.id) || new Map() : new Map();
  const myQuestionAnswer = rollNo && currentQ ? curMap.get(rollNo) || null : null;

  const optionCounts = currentQ ? currentQ.options.map(() => 0) : [];
  for (const ans of curMap.values()) {
    for (const idx of ans.selectedIndices || []) {
      if (idx >= 0 && idx < optionCounts.length) optionCounts[idx]++;
    }
  }

  const leaderboard = Array.from((quiz.leaderboard || new Map()).values())
    .slice()
    .sort((a, b) => b.points - a.points || b.correctCount - a.correctCount || a.rollNo.localeCompare(b.rollNo));
  const sessionOnlineCount = getUniqueStudentCount(room);
  const quizLive = getQuizLiveStudents(room);

  return {
    id: quiz.id,
    title: quiz.title,
    difficulty: quiz.difficulty,
    questionModel: quiz.questionModel,
    generator: quiz.generator,
    sourceLabel: quiz.sourceLabel,
    launched: quiz.launched,
    phase: quiz.phase || (quiz.launched ? "question" : "draft"),
    timePerQuestion: quiz.timePerQuestion || 20,
    minStudents: quiz.minStudents || null,
    sessionOnlineCount,
    quizLiveCount: quizLive.count,
    quizLiveRolls: isFaculty ? quizLive.rolls : undefined,
    currentIndex: quiz.currentIndex || 0,
    questionStartedAt: quiz.questionStartedAt || null,
    questionEndsAt: quiz.questionEndsAt || null,
    currentAnsweredCount: curMap.size,
    currentOptionCounts: (isFaculty || quiz.phase === "reveal" || quiz.phase === "finished") ? optionCounts : undefined,
    myQuestionAnswer,
    leaderboard: (isFaculty || quiz.phase === "reveal" || quiz.phase === "finished") ? leaderboard.slice(0, 15) : undefined,
    myRank: rollNo ? (leaderboard.findIndex((r) => r.rollNo === rollNo) + 1 || null) : null,
    myPoints: rollNo && quiz.leaderboard?.has(rollNo) ? quiz.leaderboard.get(rollNo).points : 0,
    createdAt: quiz.createdAt,
    questionCount: totalQuestions,
    questions: quiz.questions.map((q, idx) => {
      const canSeeAnswer =
        isFaculty ||
        Boolean(submission) ||
        quiz.phase === "finished" ||
        (quiz.phase === "reveal" && idx <= quiz.currentIndex) ||
        idx < quiz.currentIndex;
      return {
        id: q.id,
        prompt: q.prompt,
        type: q.type,
        options: q.options,
        correctIndices: canSeeAnswer ? q.correctIndices : undefined,
        explanation: canSeeAnswer ? q.explanation : undefined
      };
    }),
    mySubmission: submission,
    totalSubmissions,
    avgScore,
    results: isFaculty
      ? submissionsList
          .slice()
          .sort((a, b) => b.score - a.score || a.submittedAt - b.submittedAt)
          .map((s) => ({
            rollNo: s.rollNo,
            score: s.score,
            total: s.total,
            submittedAt: s.submittedAt
          }))
      : undefined
  };
}

function normalizeQuizQuestions(rawList, requestedModel, count) {
  const allowedModels = ["single", "multiple", "truefalse"];
  const normalized = [];

  for (let i = 0; i < (Array.isArray(rawList) ? rawList.length : 0); i++) {
    if (normalized.length >= count) break;
    const item = rawList[i];
    if (!item || typeof item !== "object") continue;

    let qType = String(item.type || "").toLowerCase().trim();
    if (!allowedModels.includes(qType)) {
      qType = requestedModel === "mixed" ? allowedModels[i % allowedModels.length] : requestedModel;
    }
    if (requestedModel !== "mixed") qType = requestedModel;

    const prompt = String(item.prompt || item.question || "").trim().slice(0, 320);
    if (!prompt) continue;

    let options = Array.isArray(item.options)
      ? item.options.map((o) => String(o || "").trim().slice(0, 180)).filter(Boolean)
      : [];

    if (qType === "truefalse") {
      options = ["True", "False"];
    } else if (options.length < 3) {
      continue;
    } else {
      options = options.slice(0, 5);
    }

    let correctIndices = Array.isArray(item.correctIndices)
      ? item.correctIndices.map(Number).filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < options.length)
      : [];
    correctIndices = Array.from(new Set(correctIndices)).sort((a, b) => a - b);

    if (qType === "single" || qType === "truefalse") {
      correctIndices = correctIndices.length > 0 ? [correctIndices[0]] : [0];
    } else if (qType === "multiple") {
      if (correctIndices.length < 2 && options.length >= 2) {
        correctIndices = correctIndices.length === 1 ? [correctIndices[0], (correctIndices[0] + 1) % options.length].sort((a, b) => a - b) : [0, 1];
      }
    }

    const explanation = String(item.explanation || "").trim().slice(0, 260) || "Review the highlighted concept from the lecture material.";

    normalized.push({
      id: `q_${crypto.randomUUID().slice(0, 8)}`,
      prompt,
      type: qType,
      options,
      correctIndices,
      explanation
    });
  }

  return normalized;
}

async function generateQuizWithGemini({ apiKey, pdfBase64, topicText, title, difficulty, count, questionModel }) {
  const modelInstructions = {
    single: "All questions MUST have type 'single' with 4 options and exactly 1 index in correctIndices.",
    multiple: "All questions MUST have type 'multiple' with 4 options and at least 2 indices in correctIndices (multi-select).",
    truefalse: "All questions MUST have type 'truefalse' with options ['True', 'False'] and 1 index in correctIndices (0 for True, 1 for False).",
    mixed: "Mix question types across 'single' (4 options, 1 correct), 'multiple' (4 options, 2-3 correct), and 'truefalse' (['True', 'False'], 1 correct)."
  }[questionModel];

  const difficultyGuide = {
    easy: "Easy difficulty: clear core definitions, direct recall, and foundational checks.",
    medium: "Medium difficulty: conceptual understanding, comparing mechanisms, and applied classroom examples.",
    hard: "Hard difficulty: tricky edge cases, multi-step reasoning, subtle distinctions, and deep synthesis."
  }[difficulty];

  const promptText = [
    `You are an expert university teaching assistant creating an in-class quiz titled "${title}".`,
    `Create EXACTLY ${count} questions based on the provided PDF and/or topic instructions.`,
    difficultyGuide,
    modelInstructions,
    "Return valid JSON only matching this schema:",
    `{"title":"string","questions":[{"prompt":"string","type":"single|multiple|truefalse","options":["string"],"correctIndices":[0],"explanation":"short 1-sentence explanation"}]}`,
    topicText ? `\nFaculty topic / notes:\n${topicText.slice(0, 14000)}` : ""
  ].join("\n");

  const parts = [];
  if (pdfBase64 && pdfBase64.length <= 6800000) {
    parts.push({
      inline_data: {
        mime_type: "application/pdf",
        data: pdfBase64
      }
    });
  }
  parts.push({ text: promptText });

  const parsed = await callGeminiJson({ apiKey, parts, temperature: 0.4 });
  const questions = normalizeQuizQuestions(parsed.questions, questionModel, count);
  if (!questions.length) {
    throw new Error("Gemini returned no valid quiz questions.");
  }
  return {
    title: String(parsed.title || title).trim().slice(0, 80) || title,
    questions
  };
}

async function callGeminiJson({ apiKey, parts, temperature = 0.4 }) {
  const configured = (process.env.GEMINI_MODEL || "gemini-3.1-flash-lite").trim();
  const candidates = configured === "gemini-3.1-flash-lite"
    ? ["gemini-3.1-flash-lite", "gemini-3.1-flash-lite-preview"]
    : [configured];

  let lastStatus = 0;
  let lastErr = "";

  for (let i = 0; i < candidates.length; i++) {
    const modelId = candidates[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature,
          responseMimeType: "application/json"
        }
      })
    });

    if (resp.ok) {
      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      return JSON.parse(cleaned);
    }

    lastStatus = resp.status;
    lastErr = (await resp.text().catch(() => "")).slice(0, 180);
    if (resp.status !== 404 || i === candidates.length - 1) {
      throw new Error(`Gemini API returned ${lastStatus}: ${lastErr}`);
    }
  }

  throw new Error(`Gemini API returned ${lastStatus}: ${lastErr}`);
}

function visibleItemsFor(room, clientId, isFaculty, rollNo) {
  if (isFaculty) return room.items;
  return room.items.filter(
    (it) => it.type === "doubt" || (clientId && it.clientId === clientId) || (rollNo && it.rollNo === rollNo)
  );
}

function buildSnapshot(room, clientId, isFaculty, rollNo) {
  const revealPostClass = Boolean(room.classEnded || room.reviewOpen);
  return {
    roomCode: room.roomCode,
    className: room.className,
    facultyName: room.facultyName || "",
    pausedMistakes: room.pausedMistakes,
    pausedDoubts: room.pausedDoubts,
    classEnded: Boolean(room.classEnded),
    closed: Boolean(room.closed),
    connectedCount: getUniqueStudentCount(room),
    students: isFaculty ? getRoomStudentsList(room) : undefined,
    blockedRolls: isFaculty ? Array.from(room.blockedRolls) : undefined,
    items: visibleItemsFor(room, clientId, isFaculty, rollNo).map((it) => serializeItem(it, clientId, isFaculty, rollNo, revealPostClass)),
    resources: room.resources.map(serializeResource),
    review: buildReviewSummary(room, rollNo, isFaculty),
    quiz: buildQuizForSnapshot(room, rollNo, isFaculty)
  };
}

async function answerUnresolvedDoubtsWithGemini(room, targetItemId = null) {
  const unresolved = room.items.filter(
    (it) =>
      it.type === "doubt" &&
      it.status !== "resolved" &&
      !it.aiAnswer &&
      (!targetItemId || it.id === targetItemId)
  );
  if (unresolved.length === 0) return { answeredCount: 0 };

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    room.aiDoubtStatus = {
      state: "no_key",
      answeredCount: 0,
      message: `${unresolved.length} unanswered doubt(s) need GEMINI_API_KEY in .env to auto-answer privately.`
    };
    broadcastSnapshot(room, true);
    return;
  }

  if (room._aiDoubtsRunning) return;
  room._aiDoubtsRunning = true;
  room.aiDoubtStatus = {
    state: "running",
    answeredCount: 0,
    message: `Gemini AI is preparing private answers for ${unresolved.length} missed doubt(s)...`
  };
  broadcastSnapshot(room, true);

  try {
    const contextNotes = (room.resources || [])
      .slice(0, 8)
      .map((r) => `- ${r.title}${r.noteText ? `: ${r.noteText.slice(0, 220)}` : ""}`)
      .join("\n");

    const questionsPayload = unresolved.map((d) => ({ id: d.id, question: d.text }));
    const promptText = [
      `You are an expert university teaching assistant for "${room.className}"${room.facultyName ? ` (Faculty: ${room.facultyName})` : ""}.`,
      "The live class just ended, and the following student doubts went unanswered during lecture.",
      "Provide a clear, accurate, concise 2-4 sentence answer for EACH student question below.",
      contextNotes ? `Class materials shared today:\n${contextNotes}\n` : "",
      `Questions JSON:\n${JSON.stringify(questionsPayload)}`,
      `Return valid JSON only: {"answers":[{"id":"exact_item_id","answer":"your clear explanation"}]}`
    ].filter(Boolean).join("\n");

    const parsed = await callGeminiJson({
      apiKey,
      parts: [{ text: promptText }],
      temperature: 0.35
    });
    const list = Array.isArray(parsed.answers) ? parsed.answers : [];

    const byId = new Map(unresolved.map((u) => [u.id, u]));
    let answeredCount = 0;
    for (const entry of list) {
      const target = entry && byId.get(String(entry.id || ""));
      const ans = String(entry?.answer || "").trim().slice(0, 1200);
      if (target && ans) {
        target.aiAnswer = { text: ans, answeredAt: Date.now() };
        answeredCount++;
      }
    }

    room.aiDoubtStatus = {
      state: "done",
      answeredCount,
      message: answeredCount > 0
        ? `Gemini AI privately answered ${answeredCount} unanswered doubt${answeredCount === 1 ? "" : "s"}.`
        : "No unanswered doubts needed AI responses."
    };
    return { answeredCount };
  } catch (err) {
    room.aiDoubtStatus = {
      state: "error",
      answeredCount: 0,
      message: `AI doubt answering failed: ${err.message}`
    };
    throw err;
  } finally {
    room._aiDoubtsRunning = false;
    broadcastSnapshot(room, true);
  }
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(room, event, payloadBuilder) {
  for (const [res, meta] of room.clients.entries()) {
    try {
      const data = typeof payloadBuilder === "function"
        ? payloadBuilder(meta.clientId, meta.isFaculty, meta.rollNo)
        : payloadBuilder;
      sendSse(res, event, data);
    } catch (_) {
      room.clients.delete(res);
    }
  }
}

function broadcastSnapshot(room, immediate = false) {
  if (!room) return;
  scheduleSaveDb();
  if (immediate) {
    if (room._broadcastTimer) {
      clearTimeout(room._broadcastTimer);
      room._broadcastTimer = null;
    }
    broadcast(room, "snapshot", (clientId, isFaculty, rollNo) => buildSnapshot(room, clientId, isFaculty, rollNo));
    return;
  }
  if (room._broadcastTimer) return;
  room._broadcastTimer = setTimeout(() => {
    room._broadcastTimer = null;
    broadcast(room, "snapshot", (clientId, isFaculty, rollNo) => buildSnapshot(room, clientId, isFaculty, rollNo));
  }, 50);
  if (room._broadcastTimer.unref) room._broadcastTimer.unref();
}

const authAttempts = new Map(); // `${bucket}:${ip}` -> { count, resetAt }

function getClientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.socket.remoteAddress || "unknown";
}

function checkAuthRateLimit(req, bucket, limit = 15, windowMs = 60000) {
  const key = `${bucket}:${getClientIp(req)}`;
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || now >= entry.resetAt) {
    if (authAttempts.size > 2000) {
      for (const [k, v] of authAttempts.entries()) {
        if (now >= v.resetAt) authAttempts.delete(k);
      }
    }
    return { allowed: true, key };
  }
  return { allowed: entry.count < limit, key };
}

function recordAuthFailure(key, windowMs = 60000) {
  const now = Date.now();
  const prev = authAttempts.get(key);
  if (!prev || now >= prev.resetAt) {
    authAttempts.set(key, { count: 1, resetAt: now + windowMs });
  } else {
    prev.count += 1;
  }
}

function clearAuthFailures(key) {
  authAttempts.delete(key);
}

function resolveRoomRequestContext(reqUrl) {
  const reqCode = (reqUrl.searchParams.get("room") || defaultRoomCode).trim().toUpperCase();
  const clientId = (reqUrl.searchParams.get("clientId") || "").slice(0, 64);
  const rollNo = normalizeRollNo(reqUrl.searchParams.get("rollNo"));
  const facultyToken = (reqUrl.searchParams.get("facultyToken") || "").trim();
  const inQuiz = reqUrl.searchParams.get("inQuiz") === "1";
  const room = getRoom(reqCode);
  if (!room) return { errorStatus: 404, error: "Room code not found. Check the code on the board." };
  const isFaculty = Boolean(facultyToken && room.facultyTokens.has(facultyToken));
  if (!isFaculty && room.closed) {
    return { errorStatus: 410, error: "This class session has been closed by faculty." };
  }
  if (!isFaculty && rollNo && room.blockedRolls.has(rollNo)) {
    return { errorStatus: 403, error: `Roll No ${rollNo} was removed from this session.` };
  }
  return { room, clientId, rollNo, isFaculty, inQuiz };
}

function closeRoomForStudents(room, reason = "This class session has been closed by faculty.") {
  if (!room) return;
  for (const [clientRes, meta] of room.clients.entries()) {
    if (!meta.isFaculty) {
      try {
        sendSse(clientRes, "session_closed", { roomCode: room.roomCode, reason });
        clientRes.end();
      } catch (_) {}
      room.clients.delete(clientRes);
    }
  }
  if (room.pollPresence) {
    for (const [cid, p] of room.pollPresence.entries()) {
      if (!p.isFaculty) room.pollPresence.delete(cid);
    }
  }
}

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

function parseJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function verifyFaculty(req, room, bodyToken) {
  const token = bodyToken || req.headers["x-faculty-token"];
  return Boolean(token && room.facultyTokens.has(token));
}

function resolveAdminRole(adminObj, index) {
  if (!adminObj) return "session_admin";
  if (adminObj.role === "creator" || adminObj.role === "session_admin") return adminObj.role;
  return adminObj.assignedBy === "Sign-up" || index === 0 ? "creator" : "session_admin";
}

function verifyAdmin(req, bodyToken) {
  const token = bodyToken || req.headers["x-admin-token"];
  return token ? adminTokens.get(token) || null : null;
}

function requireSessionAdmin(req, res, bodyToken) {
  const admin = verifyAdmin(req, bodyToken);
  if (!admin) {
    json(res, 403, { error: "Session Admin login required." });
    return null;
  }
  if (admin.role !== "session_admin") {
    json(res, 403, { error: "App Creator only assigns Session Admins. Sign in as a College Session Admin to manage sessions, faculties, and students." });
    return null;
  }
  return admin;
}

function buildAdminDashboardPayload() {
  return {
    admins: db.admins.map((a, idx) => ({
      id: a.id,
      name: a.name,
      username: a.username,
      collegeName: a.collegeName || "College Campus",
      role: resolveAdminRole(a, idx),
      assignedBy: a.assignedBy || "Self-registered",
      createdAt: a.createdAt
    })),
    faculties: db.faculties,
    students: db.students,
    classes: db.classes.map((c) => {
      const live = rooms.get(c.roomCode);
      return {
        ...c,
        connectedCount: live ? getUniqueStudentCount(live) : 0,
        studentCount: db.students.filter((s) => s.roomCode === c.roomCode).length
      };
    })
  };
}

function serveStatic(req, reqPath, res) {
  const cleanPath = reqPath === "/" ? "/index.html" : (reqPath === "/quiz" ? "/quiz.html" : reqPath);
  const resolved = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(resolved);
    const etag = `"${crypto.createHash("sha1").update(content).digest("hex").slice(0, 16)}"`;
    const headers = {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300, must-revalidate",
      "ETag": etag,
      "Vary": "Accept-Encoding"
    };

    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const acceptEnc = String(req.headers["accept-encoding"] || "");
    if (content.length >= 1024 && /\bgzip\b/i.test(acceptEnc)) {
      zlib.gzip(content, (gzErr, compressed) => {
        if (!gzErr) {
          res.writeHead(200, { ...headers, "Content-Encoding": "gzip" });
          res.end(compressed);
          return;
        }
        res.writeHead(200, headers);
        res.end(content);
      });
      return;
    }

    res.writeHead(200, headers);
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = reqUrl.pathname;

  if (req.method === "GET" && pathname === "/health") {
    json(res, 200, { ok: true, rooms: rooms.size });
    return;
  }

  // Public room join metadata
  if (req.method === "GET" && pathname === "/api/info") {
    const reqRoomCode = (reqUrl.searchParams.get("room") || "").trim().toUpperCase();
    const room = reqRoomCode ? getRoom(reqRoomCode) : getRoom(defaultRoomCode);
    if (!room) {
      json(res, 404, { error: "Room not found." });
      return;
    }
    const origin = getRequestOrigin(req);
    json(res, 200, {
      roomCode: room.roomCode,
      className: room.className,
      defaultRoomCode,
      port: PORT,
      primaryUrl: `${origin}/?room=${room.roomCode}`,
      setupKeyRequired: Boolean((process.env.ADMIN_SETUP_KEY || "").trim()),
      classes: db.classes.filter((c) => c.active !== false).map((c) => ({
        roomCode: c.roomCode,
        name: c.name
      }))
    });
    return;
  }

  // HTTP Polling fallback snapshot endpoint (matches SSE snapshot schema)
  if (req.method === "GET" && pathname === "/api/snapshot") {
    const ctx = resolveRoomRequestContext(reqUrl);
    if (ctx.errorStatus) {
      json(res, ctx.errorStatus, { error: ctx.error });
      return;
    }
    if (!ctx.isFaculty && (ctx.clientId || ctx.rollNo)) {
      const pKey = ctx.clientId || ctx.rollNo;
      const prev = ctx.room.pollPresence.get(pKey);
      ctx.room.pollPresence.set(pKey, {
        isFaculty: false,
        rollNo: ctx.rollNo,
        inQuiz: ctx.inQuiz,
        lastSeenAt: Date.now()
      });
      if (!prev || prev.inQuiz !== ctx.inQuiz) {
        broadcast(ctx.room, "presence", (_cid, fac) => buildPresencePayload(ctx.room, fac));
      }
    }
    json(res, 200, buildSnapshot(ctx.room, ctx.clientId, ctx.isFaculty, ctx.rollNo));
    return;
  }

  // Real-time event stream
  if (req.method === "GET" && pathname === "/api/stream") {
    const ctx = resolveRoomRequestContext(reqUrl);
    if (ctx.errorStatus) {
      json(res, ctx.errorStatus, { error: ctx.error });
      return;
    }
    const { room, clientId, rollNo, isFaculty, inQuiz } = ctx;

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.write(": connected\n\n");

    if (!isFaculty && (clientId || rollNo)) {
      room.pollPresence.delete(clientId || rollNo);
    }
    room.clients.set(res, { clientId, isFaculty, rollNo, inQuiz });
    sendSse(res, "snapshot", buildSnapshot(room, clientId, isFaculty, rollNo));
    broadcast(room, "presence", (_cid, fac) => buildPresencePayload(room, fac));

    req.on("close", () => {
      room.clients.delete(res);
      broadcast(room, "presence", (_cid, fac) => buildPresencePayload(room, fac));
    });
    return;
  }

  // ==================== ADMIN AUTH & MANAGEMENT ====================
  if (req.method === "POST" && pathname === "/api/admin/signup") {
    try {
      const rate = checkAuthRateLimit(req, "admin_signup");
      if (!rate.allowed) {
        json(res, 429, { error: "Too many signup attempts. Please wait a minute." });
        return;
      }
      const body = await parseJsonBody(req);
      // Lock public admin signup if ADMIN_SETUP_KEY is configured, or once an initial admin exists
      const setupKey = (process.env.ADMIN_SETUP_KEY || "").trim();
      const suppliedKey = String(body.setupKey || "").trim();
      if (setupKey) {
        if (suppliedKey !== setupKey) {
          recordAuthFailure(rate.key);
          json(res, 403, {
            error: db.admins.length > 0
              ? "Admin portal already initialized. Valid Setup Key required."
              : "Valid Admin Setup Key is required to initialize App Creator."
          });
          return;
        }
      } else if (db.admins.length > 0) {
        recordAuthFailure(rate.key);
        json(res, 403, { error: "Admin portal already initialized. Ask an existing Admin to assign your account." });
        return;
      }
      const name = String(body.name || "").trim().slice(0, 60);
      const username = String(body.username || "").trim().toLowerCase().slice(0, 60);
      const password = String(body.password || "");
      if (!name || !username || password.trim().length < 4) {
        json(res, 400, { error: "Name, username/email, and non-blank password (4+ chars) are required." });
        return;
      }
      if (db.admins.some((a) => a.username === username)) {
        json(res, 409, { error: "An admin with that username/email already exists." });
        return;
      }
      clearAuthFailures(rate.key);
      const { salt, hash } = hashPassword(password);
      const admin = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        username,
        role: "creator",
        collegeName: "App Creator",
        salt,
        hash,
        assignedBy: "Sign-up",
        createdAt: Date.now()
      };
      db.admins.push(admin);

      const token = crypto.randomBytes(20).toString("hex");
      adminTokens.set(token, {
        adminId: admin.id,
        username: admin.username,
        name: admin.name,
        role: "creator",
        collegeName: admin.collegeName,
        createdAt: Date.now()
      });
      saveDb();
      json(res, 201, {
        ok: true,
        token,
        admin: { id: admin.id, name: admin.name, username: admin.username, role: "creator", collegeName: admin.collegeName }
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/login") {
    try {
      const rate = checkAuthRateLimit(req, "admin_login");
      if (!rate.allowed) {
        json(res, 429, { error: "Too many login attempts. Please wait a minute." });
        return;
      }
      const body = await parseJsonBody(req);
      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");
      const idx = db.admins.findIndex((a) => a.username === username);
      const admin = idx >= 0 ? db.admins[idx] : null;
      if (!admin || !verifyPassword(password, admin.salt, admin.hash)) {
        recordAuthFailure(rate.key);
        json(res, 401, { error: "Invalid username/email or password." });
        return;
      }
      clearAuthFailures(rate.key);
      const role = resolveAdminRole(admin, idx);
      const collegeName = admin.collegeName || (role === "creator" ? "App Creator" : "College Campus");
      const token = crypto.randomBytes(20).toString("hex");
      adminTokens.set(token, { adminId: admin.id, username: admin.username, name: admin.name, role, collegeName, createdAt: Date.now() });
      saveDb();
      json(res, 200, {
        ok: true,
        token,
        admin: { id: admin.id, name: admin.name, username: admin.username, role, collegeName }
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/admin/dashboard") {
    const admin = verifyAdmin(req);
    if (!admin) {
      json(res, 403, { error: "Admin login required." });
      return;
    }
    json(res, 200, buildAdminDashboardPayload());
    return;
  }

  // App Creator assigns a College Session Admin
  if (req.method === "POST" && pathname === "/api/admin/assign-admin") {
    try {
      const body = await parseJsonBody(req);
      const currentAdmin = verifyAdmin(req, body.adminToken);
      if (!currentAdmin) {
        json(res, 403, { error: "Admin login required." });
        return;
      }
      if (currentAdmin.role !== "creator") {
        json(res, 403, { error: "Only the App Creator can assign College Session Admins." });
        return;
      }
      const name = String(body.name || "").trim().slice(0, 60);
      const collegeName = String(body.collegeName || "").trim().slice(0, 70) || "College Campus";
      const username = String(body.username || "").trim().toLowerCase().slice(0, 60);
      const password = String(body.password || "");
      if (!name || !username || password.trim().length < 4) {
        json(res, 400, { error: "Name, username/email, and non-blank password (4+ chars) required." });
        return;
      }
      if (db.admins.some((a) => a.username === username)) {
        json(res, 409, { error: "Session Admin with this username already exists." });
        return;
      }
      const { salt, hash } = hashPassword(password);
      const newSessionAdmin = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        collegeName,
        username,
        role: "session_admin",
        salt,
        hash,
        assignedBy: currentAdmin.name,
        createdAt: Date.now()
      };
      db.admins.push(newSessionAdmin);
      saveDb();
      json(res, 201, {
        ok: true,
        sessionAdmin: { id: newSessionAdmin.id, name, username, collegeName, role: "session_admin" },
        dashboard: buildAdminDashboardPayload()
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // App Creator removes a College Session Admin
  const delAdminMatch = pathname.match(/^\/api\/admin\/admins\/([a-f0-9]+)$/);
  if (req.method === "DELETE" && delAdminMatch) {
    const currentAdmin = verifyAdmin(req);
    if (!currentAdmin || currentAdmin.role !== "creator") {
      json(res, 403, { error: "Only the App Creator can remove a Session Admin." });
      return;
    }
    const target = db.admins.find((a) => a.id === delAdminMatch[1]);
    if (!target || resolveAdminRole(target, db.admins.indexOf(target)) === "creator") {
      json(res, 400, { error: "Cannot delete App Creator account." });
      return;
    }
    db.admins = db.admins.filter((a) => a.id !== delAdminMatch[1]);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Session Admin manages Faculties
  if (req.method === "POST" && pathname === "/api/admin/faculties") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireSessionAdmin(req, res, body.adminToken);
      if (!admin) return;
      const name = String(body.name || "").trim().slice(0, 60);
      const department = String(body.department || "").trim().slice(0, 50) || "General";
      const rawCode = String(body.code || "").trim();
      if (rawCode && !/^[A-Za-z0-9]{4,10}$/.test(rawCode)) {
        json(res, 400, { error: "Faculty Code must be 4–10 letters or numbers." });
        return;
      }
      const code = rawCode || String(crypto.randomInt(1000, 10000));
      if (!name) {
        json(res, 400, { error: "Faculty name is required." });
        return;
      }
      const fac = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        department,
        code,
        createdAt: Date.now()
      };
      db.faculties.push(fac);
      saveDb();
      json(res, 201, { ok: true, faculty: fac, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const delFacMatch = pathname.match(/^\/api\/admin\/faculties\/([a-f0-9]+)$/);
  if (req.method === "DELETE" && delFacMatch) {
    const admin = requireSessionAdmin(req, res);
    if (!admin) return;
    db.faculties = db.faculties.filter((f) => f.id !== delFacMatch[1]);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Session Admin creates a Session (creates live Room + links Faculty & Students)
  if (req.method === "POST" && pathname === "/api/admin/classes") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireSessionAdmin(req, res, body.adminToken);
      if (!admin) return;
      const name = String(body.name || "").trim().slice(0, 70);
      if (!name) {
        json(res, 400, { error: "Session name is required (e.g. CSD-301 DBMS)." });
        return;
      }
      let roomCode = String(body.roomCode || "").trim().toUpperCase();
      if (!roomCode) {
        roomCode = randomRoomCode();
        while (rooms.has(roomCode)) roomCode = randomRoomCode();
      } else if (!/^[A-Z0-9]{3,6}$/.test(roomCode)) {
        json(res, 400, { error: "Room code must be 3–6 letters/numbers." });
        return;
      } else if (rooms.has(roomCode) && db.classes.some((c) => c.roomCode === roomCode)) {
        json(res, 409, { error: `Room ${roomCode} already exists.` });
        return;
      }

      const facultyId = String(body.facultyId || "").trim();
      const matchedFac = db.faculties.find((f) => f.id === facultyId);
      const rawFacCode = String(body.facultyCode || "").trim();
      if (rawFacCode && !/^[A-Za-z0-9]{4,10}$/.test(rawFacCode)) {
        json(res, 400, { error: "Custom Faculty Code must be 4–10 letters or numbers." });
        return;
      }
      const facultyCode = rawFacCode || (matchedFac ? matchedFac.code : defaultFacultyCode());
      const facultyName = matchedFac ? matchedFac.name : (String(body.facultyName || "").trim() || "Assigned Faculty");

      const cls = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        roomCode,
        facultyId: matchedFac ? matchedFac.id : null,
        facultyName,
        facultyCode,
        active: true,
        createdBy: admin.name,
        createdAt: Date.now()
      };
      db.classes.unshift(cls);
      saveDb();

      rooms.set(roomCode, createRoomState(roomCode, facultyCode, name, facultyName));
      defaultRoomCode = roomCode;

      json(res, 201, { ok: true, classSession: cls, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const delClassMatch = pathname.match(/^\/api\/admin\/classes\/([A-Z0-9]+)$/);
  if (req.method === "DELETE" && delClassMatch) {
    const admin = requireSessionAdmin(req, res);
    if (!admin) return;
    const code = delClassMatch[1];
    const doomed = rooms.get(code);
    if (doomed) {
      closeRoomForStudents(doomed, "This session was closed by the Session Admin.");
    }
    db.classes = db.classes.filter((c) => c.roomCode !== code);
    rooms.delete(code);
    if (defaultRoomCode === code) {
      defaultRoomCode = db.classes[0]?.roomCode || randomRoomCode();
      if (!rooms.has(defaultRoomCode)) {
        rooms.set(defaultRoomCode, createRoomState(defaultRoomCode, defaultFacultyCode(), "Live Lecture"));
      }
    }
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Session Admin manages Students
  if (req.method === "POST" && pathname === "/api/admin/students") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireSessionAdmin(req, res, body.adminToken);
      if (!admin) return;
      const rollNo = normalizeRollNo(body.rollNo);
      const name = String(body.name || "").trim().slice(0, 60) || "Student";
      const roomCode = String(body.roomCode || defaultRoomCode).trim().toUpperCase();
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Enter a valid Roll No (e.g. 23CSD041)." });
        return;
      }
      if (!db.students.some((s) => s.rollNo === rollNo && s.roomCode === roomCode)) {
        db.students.push({
          id: crypto.randomBytes(6).toString("hex"),
          rollNo,
          name,
          roomCode,
          createdAt: Date.now()
        });
        saveDb();
      }
      json(res, 201, { ok: true, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const delStuMatch = pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)$/);
  if (req.method === "DELETE" && delStuMatch) {
    const admin = requireSessionAdmin(req, res);
    if (!admin) return;
    db.students = db.students.filter((s) => s.id !== delStuMatch[1]);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // ==================== STUDENT & FACULTY CLASSROOM API ====================
  if (req.method === "POST" && pathname === "/api/student/enter") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found. Check the code shared by faculty." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Enter a valid Roll No (2–20 letters/numbers, e.g. 23CSD041)." });
        return;
      }
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: `Roll No ${rollNo} has been restricted by faculty for this session.` });
        return;
      }
      // Record active student into roster if not already tracked for this room
      if (!db.students.some((s) => s.rollNo === rollNo && s.roomCode === room.roomCode)) {
        db.students.push({
          id: crypto.randomBytes(6).toString("hex"),
          rollNo,
          name: "Joined Live",
          roomCode: room.roomCode,
          createdAt: Date.now()
        });
        saveDb();
      }
      json(res, 200, { ok: true, roomCode: room.roomCode, className: room.className, rollNo });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/faculty/auth") {
    try {
      const rate = checkAuthRateLimit(req, "faculty_auth", 20, 60000);
      if (!rate.allowed) {
        json(res, 429, { error: "Too many Faculty Code attempts. Please wait a minute." });
        return;
      }
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found." });
        return;
      }
      const pin = String(body.pin || "").trim();
      const matchedFaculty = db.faculties.find((f) => f.code === pin);
      if (!pin || (pin !== room.facultyPin && !matchedFaculty)) {
        recordAuthFailure(rate.key);
        json(res, 403, { error: "Incorrect Faculty Code." });
        return;
      }
      clearAuthFailures(rate.key);
      const typedName = String(body.facultyName || "").trim().slice(0, 60);
      const resolvedName = (matchedFaculty && matchedFaculty.name) || room.facultyName || typedName || "";
      if (resolvedName && !room.facultyName) {
        room.facultyName = resolvedName;
      }
      const token = crypto.randomBytes(16).toString("hex");
      room.facultyTokens.add(token);
      saveDb();
      json(res, 200, {
        ok: true,
        token,
        roomCode: room.roomCode,
        className: room.className,
        facultyName: resolvedName
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty Shares Notes / Text / Files with Students
  if (req.method === "POST" && pathname === "/api/resources") {
    try {
      const body = await parseJsonBody(req, MAX_UPLOAD_BODY_BYTES);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (!verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }

      const title = String(body.title || "").trim().slice(0, 90);
      const noteText = String(body.noteText || "").trim().slice(0, 2000);
      const rawFileName = body.fileName ? sanitizeFileName(body.fileName) : "";
      const dataBase64 = body.dataBase64 ? String(body.dataBase64) : "";

      if (!title && !noteText && !dataBase64) {
        json(res, 400, { error: "Add a note, text, or file to share." });
        return;
      }

      const id = crypto.randomBytes(6).toString("hex");
      let storedName = null;
      let fileSize = 0;

      if (dataBase64 && rawFileName) {
        const cleanB64 = dataBase64.includes(",") ? dataBase64.split(",")[1] : dataBase64;
        const buf = Buffer.from(cleanB64, "base64");
        if (buf.length === 0) {
          json(res, 400, { error: "Attached file is empty or invalid." });
          return;
        }
        if (buf.length > 5 * 1024 * 1024) {
          json(res, 413, { error: "File must be 5 MB or smaller." });
          return;
        }
        storedName = `${room.roomCode}_${id}_${rawFileName}`;
        fs.writeFileSync(path.join(UPLOADS_DIR, storedName), buf);
        fileSize = buf.length;
      }

      const resource = {
        id,
        roomCode: room.roomCode,
        title: title || rawFileName || "Class Note",
        noteText,
        fileName: rawFileName || null,
        fileSize,
        storedName,
        createdAt: Date.now()
      };

      room.resources.unshift(resource);
      if (room.resources.length > 40) room.resources.length = 40;

      broadcastSnapshot(room);
      json(res, 201, { ok: true, resource: serializeResource(resource) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Download shared faculty file
  const dlMatch = pathname.match(/^\/api\/resources\/([A-Z0-9]+)\/([a-f0-9]+)\/download$/);
  if (req.method === "GET" && dlMatch) {
    const room = getRoom(dlMatch[1]);
    const resource = room ? room.resources.find((r) => r.id === dlMatch[2]) : null;
    if (!resource || !resource.storedName) {
      res.writeHead(404);
      res.end("File not found");
      return;
    }
    const filePath = path.join(UPLOADS_DIR, resource.storedName);
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("File unavailable");
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${resource.fileName || "file"}"`,
      "X-Content-Type-Options": "nosniff"
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // Delete shared faculty resource
  const delResMatch = pathname.match(/^\/api\/resources\/([A-Z0-9]+)\/([a-f0-9]+)$/);
  if (req.method === "DELETE" && delResMatch) {
    const room = getRoom(delResMatch[1]);
    if (!room || !verifyFaculty(req, room)) {
      json(res, 403, { error: "Faculty authorization required." });
      return;
    }
    const idx = room.resources.findIndex((r) => r.id === delResMatch[2]);
    if (idx >= 0) {
      const [removed] = room.resources.splice(idx, 1);
      if (removed.storedName) {
        try { fs.unlinkSync(path.join(UPLOADS_DIR, removed.storedName)); } catch (_) {}
      }
      broadcastSnapshot(room);
    }
    json(res, 200, { ok: true });
    return;
  }

  // Student submits a Mistake Alert or Doubt
  if (req.method === "POST" && pathname === "/api/items") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (room.classEnded) {
        json(res, 409, { error: "Class has ended. View your doubts and post-class answers below." });
        return;
      }
      const type = body.type === "mistake" ? "mistake" : "doubt";
      if (type === "mistake" && room.pausedMistakes) {
        json(res, 423, { error: "Board mistake alerts are paused by faculty." });
        return;
      }
      if (type === "doubt" && room.pausedDoubts) {
        json(res, 423, { error: "Student doubts are paused by faculty." });
        return;
      }

      const rollNo = normalizeRollNo(body.rollNo);
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Valid Roll No is required to post." });
        return;
      }
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: `Roll No ${rollNo} has been restricted by faculty for this session.` });
        return;
      }

      const text = String(body.text || "").trim().slice(0, 180);
      const clientId = String(body.clientId || rollNo).slice(0, 64);

      if (!text) {
        json(res, 400, { error: "Please write a brief note before sending." });
        return;
      }

      const now = Date.now();
      const rateKey = `${rollNo}:${clientId}`;
      const last = room.lastPostAt.get(rateKey) || 0;
      if (now - last < POST_COOLDOWN_MS) {
        const waitSec = Math.ceil((POST_COOLDOWN_MS - (now - last)) / 1000);
        json(res, 429, { error: `Please wait ${waitSec}s before posting again.` });
        return;
      }
      room.lastPostAt.set(rateKey, now);

      const item = {
        id: crypto.randomBytes(6).toString("hex"),
        type,
        text,
        rollNo,
        clientId,
        status: "active",
        createdAt: now,
        votes: new Set(clientId ? [clientId] : [])
      };

      room.items.unshift(item);
      if (room.items.length > 120) room.items.length = 120;

      for (const [clientRes, meta] of room.clients.entries()) {
        try {
          if (item.type === "mistake" && !meta.isFaculty && meta.clientId !== clientId) {
            continue;
          }
          sendSse(clientRes, "item_created", {
            item: serializeItem(item, meta.clientId, meta.isFaculty, meta.rollNo, Boolean(room.classEnded || room.reviewOpen)),
            snapshot: buildSnapshot(room, meta.clientId, meta.isFaculty, meta.rollNo)
          });
        } catch (_) {
          room.clients.delete(clientRes);
        }
      }

      json(res, 201, { item: serializeItem(item, clientId, false) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Student confirms "+1 Same"
  const upvoteMatch = pathname.match(/^\/api\/items\/([a-f0-9]+)\/upvote$/);
  if (req.method === "POST" && upvoteMatch) {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Invalid room code." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Valid Roll No is required to vote." });
        return;
      }
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: "Your Roll No is restricted in this session." });
        return;
      }
      const item = room.items.find((it) => it.id === upvoteMatch[1]);
      if (!item) {
        json(res, 404, { error: "Item not found." });
        return;
      }
      const clientId = String(body.clientId || "").slice(0, 64);
      if (!clientId) {
        json(res, 400, { error: "Missing client ID." });
        return;
      }
      if (item.votes.has(clientId)) item.votes.delete(clientId);
      else item.votes.add(clientId);

      broadcastSnapshot(room);
      json(res, 200, { item: serializeItem(item, clientId, false) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty updates item status
  const statusMatch = pathname.match(/^\/api\/items\/([a-f0-9]+)\/status$/);
  if (req.method === "POST" && statusMatch) {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (!verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const item = room.items.find((it) => it.id === statusMatch[1]);
      if (!item) {
        json(res, 404, { error: "Item not found." });
        return;
      }
      const allowed = new Set(["active", "checking", "resolved"]);
      if (!allowed.has(body.status)) {
        json(res, 400, { error: "Invalid status." });
        return;
      }
      item.status = body.status;
      broadcastSnapshot(room);
      json(res, 200, { ok: true });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty blocks / unblocks Roll No
  if (req.method === "POST" && pathname === "/api/faculty/block-roll") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      if (!rollNo) {
        json(res, 400, { error: "Roll No required." });
        return;
      }
      room.blockedRolls.add(rollNo);
      room.items = room.items.filter((it) => it.rollNo !== rollNo);
      db.students = db.students.filter((s) => !(s.roomCode === room.roomCode && s.rollNo === rollNo));
      saveDb();

      // Immediately kick any live connected session for that student Roll No
      for (const [clientRes, meta] of room.clients.entries()) {
        if (!meta.isFaculty && meta.rollNo === rollNo) {
          try {
            sendSse(clientRes, "kicked", {
              rollNo,
              reason: "You were removed from this class session by the faculty."
            });
            clientRes.end();
          } catch (_) {}
          room.clients.delete(clientRes);
        }
      }

      broadcastSnapshot(room);
      broadcast(room, "presence", (_cid, fac) => buildPresencePayload(room, fac));
      json(res, 200, { ok: true, rollNo });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/faculty/unblock-roll") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      room.blockedRolls.delete(rollNo);
      broadcastSnapshot(room);
      json(res, 200, { ok: true, rollNo });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty session controls
  if (req.method === "POST" && pathname === "/api/session/control") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const action = body.action;
      if (action === "clear_resolved") {
        room.items = room.items.filter((it) => it.status !== "resolved");
        broadcastSnapshot(room);
        json(res, 200, { ok: true, roomCode: room.roomCode });
      } else if (action === "reset_board") {
        room.items = [];
        broadcastSnapshot(room);
        json(res, 200, { ok: true, roomCode: room.roomCode });
      } else if (action === "clean_room") {
        clearQuizTimer(room);
        room.items = [];
        for (const r of room.resources) {
          if (r.storedName) {
            try { fs.unlinkSync(path.join(UPLOADS_DIR, r.storedName)); } catch (_) {}
          }
        }
        room.resources = [];
        room.quiz = null;
        room.reviews.clear();
        room.reviewOpen = false;
        room.classEnded = false;
        room.classEndedAt = null;
        room.closed = false;
        room.aiDoubtStatus = null;
        room.pausedMistakes = false;
        room.pausedDoubts = false;
        room.blockedRolls.clear();
        const cls = db.classes.find((c) => c.roomCode === room.roomCode);
        if (cls) {
          cls.avgRating = 0;
          cls.totalReviews = 0;
          cls.active = true;
        }
        saveDb();
        broadcastSnapshot(room, true);
        json(res, 200, { ok: true, roomCode: room.roomCode, cleaned: true });
      } else if (action === "toggle_pause_mistakes") {
        room.pausedMistakes = !room.pausedMistakes;
        broadcastSnapshot(room);
        json(res, 200, { ok: true, pausedMistakes: room.pausedMistakes });
      } else if (action === "toggle_pause_doubts") {
        room.pausedDoubts = !room.pausedDoubts;
        broadcastSnapshot(room);
        json(res, 200, { ok: true, pausedDoubts: room.pausedDoubts });
      } else if (action === "toggle_pause") {
        const next = !(room.pausedMistakes && room.pausedDoubts);
        room.pausedMistakes = next;
        room.pausedDoubts = next;
        broadcastSnapshot(room);
        json(res, 200, { ok: true, pausedMistakes: room.pausedMistakes, pausedDoubts: room.pausedDoubts });
      } else if (action === "start_review" || action === "end_class") {
        room.reviewOpen = true;
        room.classEnded = true;
        room.classEndedAt = Date.now();
        room.pausedMistakes = true;
        room.pausedDoubts = true;
        const unresolvedCount = room.items.filter((it) => it.type === "doubt" && it.status !== "resolved" && !it.aiAnswer).length;
        saveDb();
        // Immediately notify students so the 6s rating popup appears without delay
        broadcastSnapshot(room, true);
        let answeredCount = 0;
        if (unresolvedCount > 0) {
          try {
            const aiRes = await answerUnresolvedDoubtsWithGemini(room);
            answeredCount = aiRes?.answeredCount || 0;
          } catch (_) {}
        }
        saveDb();
        json(res, 200, { ok: true, reviewOpen: true, classEnded: true, unresolvedCount, answeredCount });
      } else if (action === "close_review" || action === "close_session") {
        clearQuizTimer(room);
        room.reviewOpen = false;
        room.closed = true;
        if (room.quiz && room.quiz.launched && room.quiz.phase !== "finished") {
          room.quiz.phase = "finished";
        }
        const cls = db.classes.find((c) => c.roomCode === room.roomCode);
        if (cls) cls.active = false;
        closeRoomForStudents(room, "This class session has been closed by faculty.");
        saveDb();
        broadcastSnapshot(room, true);
        json(res, 200, { ok: true, reviewOpen: false, closed: true });
      } else if (action === "reopen_session") {
        room.closed = false;
        const cls = db.classes.find((c) => c.roomCode === room.roomCode);
        if (cls) cls.active = true;
        saveDb();
        broadcastSnapshot(room, true);
        json(res, 200, { ok: true, closed: false });
      } else if (action === "new_room") {
        let code = randomRoomCode();
        while (rooms.has(code)) code = randomRoomCode();
        const nextRoom = createRoomState(code, room.facultyPin, `Class ${code}`);
        for (const t of room.facultyTokens) nextRoom.facultyTokens.add(t);
        rooms.set(code, nextRoom);
        if (room.roomCode === defaultRoomCode) defaultRoomCode = code;
        saveDb();
        json(res, 200, { ok: true, roomCode: code, paused: false });
      } else {
        json(res, 400, { error: "Unknown action." });
      }
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Student End-of-Class Review (1 per Roll No, anonymous score/feedback)
  if (req.method === "POST" && pathname === "/api/reviews") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (!room.reviewOpen) {
        json(res, 409, { error: "Session review is not open yet." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Valid Roll No required." });
        return;
      }
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: "Restricted Roll No cannot submit a review." });
        return;
      }
      if (room.reviews.has(rollNo)) {
        json(res, 409, { error: "Feedback already submitted and cannot be changed." });
        return;
      }
      const rating = Number(body.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        json(res, 400, { error: "Choose a rating from 1 to 5 stars." });
        return;
      }
      const tags = Array.isArray(body.tags)
        ? body.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 4)
        : [];
      const comment = String(body.comment || "").trim().slice(0, 160);

      const entry = { rating, tags, comment, createdAt: Date.now() };
      room.reviews.set(rollNo, entry);

      // Persist summary stats on Admin-created class if present
      const cls = db.classes.find((c) => c.roomCode === room.roomCode);
      if (cls) {
        const summary = buildReviewSummary(room, null, true);
        cls.avgRating = summary.avgRating;
        cls.totalReviews = summary.totalReviews;
        saveDb();
      }

      broadcastSnapshot(room);
      json(res, 201, { ok: true, review: entry });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty writes a manual answer for a student doubt (especially post-class missed doubts)
  if (req.method === "POST" && pathname === "/api/doubts/answer") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const item = room.items.find((it) => it.id === String(body.itemId || "") && it.type === "doubt");
      if (!item) {
        json(res, 404, { error: "Doubt not found." });
        return;
      }
      const answerText = String(body.answerText || "").trim().slice(0, 1200);
      if (!answerText) {
        json(res, 400, { error: "Write an answer before sending." });
        return;
      }
      item.facultyAnswer = {
        text: answerText,
        author: room.facultyName || "Faculty",
        answeredAt: Date.now()
      };
      item.status = "resolved";
      broadcastSnapshot(room, true);
      json(res, 200, { ok: true, item: serializeItem(item, null, true) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty triggers Gemini AI to generate and privately send answer(s) to unresolved doubt(s)
  if (req.method === "POST" && pathname === "/api/doubts/ai-answer") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const apiKey = (process.env.GEMINI_API_KEY || "").trim();
      if (!apiKey) {
        json(res, 503, { error: "GEMINI_API_KEY is not configured. Add your key in .env and restart." });
        return;
      }
      const itemId = body.itemId ? String(body.itemId) : null;
      const result = await answerUnresolvedDoubtsWithGemini(room, itemId);
      json(res, 200, {
        ok: true,
        answeredCount: result.answeredCount || 0,
        status: room.aiDoubtStatus
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty AI Quiz Generator (PDF upload or lecture topic notes)
  if (req.method === "POST" && pathname === "/api/quiz/generate") {
    try {
      const body = await parseJsonBody(req, MAX_UPLOAD_BODY_BYTES);
      const room = getRoom(body.roomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }

      const difficulty = ["easy", "medium", "hard"].includes(String(body.difficulty || "").toLowerCase())
        ? String(body.difficulty).toLowerCase()
        : "medium";
      const questionModel = ["single", "multiple", "truefalse", "mixed"].includes(String(body.questionModel || "").toLowerCase())
        ? String(body.questionModel).toLowerCase()
        : "single";
      const count = Math.max(2, Math.min(20, parseInt(body.count, 10) || 5));

      const apiKey = (process.env.GEMINI_API_KEY || "").trim();
      if (!apiKey) {
        json(res, 503, { error: "GEMINI_API_KEY is not configured. Add your key in .env and restart the server." });
        return;
      }

      const rawFileName = sanitizeFileName(body.fileName || "");
      const topicText = String(body.topicText || "").trim().slice(0, 18000);
      const dataBase64Raw = String(body.dataBase64 || "").trim();
      const titleInput = String(body.title || "").trim().slice(0, 80);

      let pdfBase64 = "";
      let sourceLabel = topicText ? "Topic / notes" : "Uploaded PDF";

      if (dataBase64Raw) {
        const cleanB64 = dataBase64Raw.includes(",") ? dataBase64Raw.split(",")[1] : dataBase64Raw;
        const pdfBuf = Buffer.from(cleanB64, "base64");
        if (pdfBuf.length === 0) {
          json(res, 400, { error: "Uploaded PDF file is empty." });
          return;
        }
        if (pdfBuf.length > 5 * 1024 * 1024) {
          json(res, 413, { error: "PDF file must be 5 MB or smaller." });
          return;
        }
        pdfBase64 = cleanB64;
        sourceLabel = rawFileName || "Uploaded PDF";
      }

      if (!pdfBase64 && topicText.length < 3) {
        json(res, 400, { error: "Drop a PDF file or enter a topic / notes so Gemini AI can generate questions." });
        return;
      }

      const quizTitle =
        titleInput ||
        (rawFileName ? rawFileName.replace(/\.pdf$/i, "").slice(0, 60) : (topicText.slice(0, 50) || `${room.className} Quick Quiz`));

      const generated = await generateQuizWithGemini({
        apiKey,
        pdfBase64,
        topicText,
        title: quizTitle,
        difficulty,
        count,
        questionModel
      });
      const generator = "Gemini AI";

      const autoLaunch = Boolean(body.autoLaunch);
      const timePerQuestion = Math.max(10, Math.min(120, parseInt(body.timePerQuestion, 10) || 20));
      const now = Date.now();
      room.quiz = {
        id: crypto.randomBytes(6).toString("hex"),
        title: generated.title || quizTitle,
        difficulty,
        questionModel,
        generator,
        sourceLabel,
        launched: autoLaunch,
        timePerQuestion,
        phase: autoLaunch ? "question" : "draft",
        currentIndex: 0,
        questionStartedAt: autoLaunch ? now : null,
        questionEndsAt: autoLaunch ? now + timePerQuestion * 1000 : null,
        createdAt: now,
        questions: generated.questions,
        questionAnswers: new Map(),
        scoredQuestions: new Set(),
        leaderboard: new Map(),
        submissions: new Map()
      };

      if (autoLaunch) {
        scheduleQuizTimer(room);
        broadcastSnapshot(room, true);
      } else {
        clearQuizTimer(room);
        scheduleSaveDb();
      }

      json(res, 201, {
        ok: true,
        quiz: buildQuizForSnapshot(room, null, true)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty launches or pauses an already-generated quiz
  if (req.method === "POST" && pathname === "/api/quiz/launch") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      if (!room.quiz) {
        json(res, 404, { error: "Generate a quiz first before launching." });
        return;
      }
      if (body.reset) {
        room.quiz.submissions.clear();
        room.quiz.questionAnswers.clear();
        if (room.quiz.scoredQuestions) room.quiz.scoredQuestions.clear();
        room.quiz.leaderboard.clear();
        room.quiz.currentIndex = 0;
      }
      const launchNow = body.launched !== false;
      room.quiz.launched = launchNow;
      if (launchNow) {
        if (body.openLobby) {
          room.quiz.phase = "lobby";
          room.quiz.currentIndex = 0;
          room.quiz.questionStartedAt = null;
          room.quiz.questionEndsAt = null;
          room.quiz.minStudents = body.minStudents
            ? Math.max(1, parseInt(body.minStudents, 10) || 1)
            : Math.max(1, getUniqueStudentCount(room) || 1);
          clearQuizTimer(room);
        } else {
          const now = Date.now();
          room.quiz.phase = "question";
          room.quiz.questionStartedAt = now;
          room.quiz.questionEndsAt = now + (room.quiz.timePerQuestion || 20) * 1000;
          scheduleQuizTimer(room);
        }
      } else {
        room.quiz.phase = "draft";
        clearQuizTimer(room);
      }
      broadcastSnapshot(room, true);
      json(res, 200, { ok: true, quiz: buildQuizForSnapshot(room, null, true) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty live Real Timed quiz stage controls (open_lobby | set_min_students | start | reveal | next | finish)
  if (req.method === "POST" && pathname === "/api/quiz/control") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      if (!room.quiz) {
        json(res, 404, { error: "No quiz exists yet." });
        return;
      }
      const qz = room.quiz;
      const action = String(body.action || "");
      const now = Date.now();

      if (action === "open_lobby") {
        qz.launched = true;
        qz.phase = "lobby";
        qz.currentIndex = 0;
        qz.questionStartedAt = null;
        qz.questionEndsAt = null;
        qz.minStudents = body.minStudents !== undefined
          ? Math.max(1, parseInt(body.minStudents, 10) || 1)
          : Math.max(1, getUniqueStudentCount(room) || qz.minStudents || 1);
        clearQuizTimer(room);
      } else if (action === "set_min_students") {
        qz.minStudents = Math.max(1, parseInt(body.minStudents, 10) || 1);
      } else if (action === "start") {
        if (body.minStudents !== undefined && Number(body.minStudents) > 0) {
          const required = Math.max(1, parseInt(body.minStudents, 10));
          qz.minStudents = required;
          const quizLive = getQuizLiveStudents(room);
          if (quizLive.count < required) {
            json(res, 409, {
              error: `Waiting for students to join the quiz room (${quizLive.count}/${required} in live lobby).`
            });
            return;
          }
        }
        qz.launched = true;
        qz.currentIndex = 0;
        qz.phase = "question";
        qz.questionStartedAt = now;
        qz.questionEndsAt = now + (qz.timePerQuestion || 20) * 1000;
        scheduleQuizTimer(room);
      } else if (action === "reveal") {
        clearQuizTimer(room);
        finalizeQuestionScores(qz, qz.currentIndex);
        qz.phase = "reveal";
        qz.questionEndsAt = now;
      } else if (action === "next") {
        clearQuizTimer(room);
        finalizeQuestionScores(qz, qz.currentIndex);
        if (qz.currentIndex + 1 < qz.questions.length) {
          qz.currentIndex += 1;
          qz.phase = "question";
          qz.questionStartedAt = now;
          qz.questionEndsAt = now + (qz.timePerQuestion || 20) * 1000;
          scheduleQuizTimer(room);
        } else {
          qz.phase = "finished";
        }
      } else if (action === "finish") {
        clearQuizTimer(room);
        finalizeQuestionScores(qz, qz.currentIndex);
        qz.phase = "finished";
      } else {
        json(res, 400, { error: "Unknown quiz control action." });
        return;
      }

      broadcastSnapshot(room, true);
      json(res, 200, { ok: true, quiz: buildQuizForSnapshot(room, null, true) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Student submits single live timed Real Timed question answer
  if (req.method === "POST" && pathname === "/api/quiz/answer") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      const qz = room.quiz;
      if (!qz || !qz.launched || qz.phase !== "question") {
        json(res, 409, { error: "Question timer is not active right now." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Valid Roll No required." });
        return;
      }
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: "Restricted Roll No cannot answer quiz." });
        return;
      }

      const activeQ = qz.questions[qz.currentIndex];
      if (!activeQ || String(body.questionId || "") !== activeQ.id) {
        json(res, 409, { error: "This question is no longer active." });
        return;
      }

      const now = Date.now();
      if (qz.questionEndsAt && now > qz.questionEndsAt + 500) {
        finalizeQuestionScores(qz, qz.currentIndex);
        qz.phase = "reveal";
        clearQuizTimer(room);
        broadcastSnapshot(room, true);
        json(res, 409, { error: "Time is up for this question!" });
        return;
      }

      if (!qz.questionAnswers.has(activeQ.id)) {
        qz.questionAnswers.set(activeQ.id, new Map());
      }
      const qMap = qz.questionAnswers.get(activeQ.id);

      const pickedRaw = Array.isArray(body.selectedIndices) ? body.selectedIndices : [];
      const selectedIndices = Array.from(
        new Set(
          pickedRaw
            .map(Number)
            .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < activeQ.options.length)
        )
      ).sort((a, b) => a - b);

      if (selectedIndices.length === 0) {
        json(res, 400, { error: "Select an answer option first." });
        return;
      }

      // Store student choice without scoring or updating points until the timer completes
      const answerRecord = {
        rollNo,
        selectedIndices,
        isCorrect: null,
        points: null,
        decided: false,
        answeredAt: now
      };
      qMap.set(rollNo, answerRecord);

      broadcastSnapshot(room);
      json(res, 201, {
        ok: true,
        pendingDecision: true,
        answer: answerRecord,
        quiz: buildQuizForSnapshot(room, rollNo, false)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty closes/clears active quiz
  if (req.method === "POST" && pathname === "/api/quiz/close") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room || !verifyFaculty(req, room, body.facultyToken)) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      room.quiz = null;
      broadcastSnapshot(room);
      json(res, 200, { ok: true });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Student submits quiz answers (1 attempt per Roll No)
  if (req.method === "POST" && pathname === "/api/quiz/submit") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (!room.quiz || !room.quiz.launched) {
        json(res, 409, { error: "No live quiz is open right now." });
        return;
      }
      const rollNo = normalizeRollNo(body.rollNo);
      if (!isValidRollNo(rollNo)) {
        json(res, 400, { error: "Valid Roll No required." });
        return;
      }
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: "Restricted Roll No cannot submit a quiz." });
        return;
      }
      if (room.quiz.submissions.has(rollNo)) {
        json(res, 409, { error: "You have already submitted this quiz." });
        return;
      }

      const rawAnswers = body.answers && typeof body.answers === "object" ? body.answers : {};
      const cleanedAnswers = {};
      let score = 0;

      for (const q of room.quiz.questions) {
        const pickedRaw = Array.isArray(rawAnswers[q.id]) ? rawAnswers[q.id] : [];
        const picked = Array.from(
          new Set(
            pickedRaw
              .map(Number)
              .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < q.options.length)
          )
        ).sort((a, b) => a - b);

        cleanedAnswers[q.id] = picked;
        if (
          picked.length === q.correctIndices.length &&
          picked.every((val, idx) => val === q.correctIndices[idx])
        ) {
          score++;
        }
      }

      const entry = {
        rollNo,
        answers: cleanedAnswers,
        score,
        total: room.quiz.questions.length,
        submittedAt: Date.now()
      };
      room.quiz.submissions.set(rollNo, entry);
      broadcastSnapshot(room);

      json(res, 201, {
        ok: true,
        quiz: buildQuizForSnapshot(room, rollNo, false)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (pathname.startsWith("/api/")) {
    json(res, 404, { error: "API endpoint not found." });
    return;
  }

  if (req.method === "GET") {
    serveStatic(req, pathname, res);
    return;
  }

  res.writeHead(405);
  res.end("Method Not Allowed");
});

const heartbeatTimer = setInterval(() => {
  for (const room of rooms.values()) {
    for (const res of room.clients.keys()) {
      try {
        res.write(": keepalive\n\n");
      } catch (_) {
        room.clients.delete(res);
      }
    }
  }
}, HEARTBEAT_MS);
heartbeatTimer.unref();

if (require.main === module) {
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`\n  Port ${PORT} is already in use.`);
      console.error("  Stop old process: Stop-Process -Name node -Force");
      console.error("  Or change port:   $env:PORT=3001; node server.js\n");
      process.exit(1);
    }
    throw err;
  });

  server.listen(PORT, "0.0.0.0", () => {
    const urls = getLocalUrls(PORT);
    const defaultRoom = rooms.get(defaultRoomCode);
    console.log("");
    console.log("  Spot — Live Classroom Server");
    console.log("  ----------------------------");
    console.log(`  Room Code    : ${defaultRoomCode}`);
    console.log(`  Faculty Code : ${defaultRoom.facultyPin}`);
    console.log(`  Local URL    : http://localhost:${PORT}`);
    if (urls.length > 0) {
      console.log(`  Network URL  : ${urls[0]}/?room=${defaultRoomCode}`);
    }
    console.log("");
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      saveDb();
      server.close(() => process.exit(0));
    });
  }
}

module.exports = { server, rooms, db, getDefaultRoomCode: () => defaultRoomCode };

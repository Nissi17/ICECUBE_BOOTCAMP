const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");
const dns = require("dns");
const crypto = require("crypto");
const zlib = require("zlib");
const { spawn } = require("child_process");
const supabase = require("./database");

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
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const DB_PATH = path.join(DATA_DIR, "db.json");

const MAX_BODY_BYTES = 16 * 1024;
const MAX_UPLOAD_BODY_BYTES = 7 * 1024 * 1024; // ~5MB file after base64 overhead
const POST_COOLDOWN_MS = 3500;
const HEARTBEAT_MS = 20000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESOURCE_TTL_MS = 4 * 24 * 60 * 60 * 1000;
const DEFAULT_SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

function getResourceTtlMs() {
  const override = Number(process.env.RESOURCE_TTL_MS);
  return Number.isFinite(override) && override > 0 ? override : RESOURCE_TTL_MS;
}

function getResourceExpiresAt(r) {
  if (!r || !r.storedName) return null;
  const explicit = Number(r.expiresAt);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  return (Number(r.createdAt) || 0) + getResourceTtlMs();
}

function isResourceExpired(r, now = Date.now()) {
  const exp = getResourceExpiresAt(r);
  return exp !== null && exp <= now;
}

function getSessionIdleMs() {
  const override = Number(process.env.SESSION_IDLE_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_SESSION_IDLE_MS;
}

function isSingleDeviceLoginEnabled() {
  return process.env.SINGLE_DEVICE_LOGIN !== "0";
}

function isValidTokenFormat(token) {
  return typeof token === "string" && /^[0-9a-f]{64}$/i.test(token);
}

function getUaFingerprint(req) {
  const ua = req && req.headers && req.headers["user-agent"] ? String(req.headers["user-agent"]).trim() : "";
  return ua ? hashToken(ua.slice(0, 300)) : "";
}

function isSessionExpired(meta, now = Date.now()) {
  if (!meta) return true;
  if (meta.expiresAt <= now) return true;
  if (meta.lastActivityAt && now - meta.lastActivityAt > getSessionIdleMs()) return true;
  return false;
}

function isSessionUaMismatch(meta, req) {
  if (!meta || !meta.uaHash) return false;
  return meta.uaHash !== getUaFingerprint(req);
}

function touchSessionActivity(meta, now = Date.now()) {
  if (!meta) return;
  if (!meta.lastActivityAt || now - meta.lastActivityAt > 15000) {
    meta.lastActivityAt = now;
    scheduleSaveDb();
  }
}

function purgeExpiredSessions(now = Date.now()) {
  let removed = false;
  for (const [tHash, meta] of adminTokens.entries()) {
    if (!meta || isSessionExpired(meta, now) || (!meta.expiresAt && meta.createdAt && now - meta.createdAt > SESSION_TTL_MS)) {
      adminTokens.delete(tHash);
      removed = true;
    }
  }
  for (const [tHash, meta] of studentTokens.entries()) {
    if (!meta || isSessionExpired(meta, now)) {
      studentTokens.delete(tHash);
      removed = true;
    }
  }
  for (const [tHash, meta] of facultyTokens.entries()) {
    if (!meta || isSessionExpired(meta, now)) {
      facultyTokens.delete(tHash);
      closeFacultyLogsByTokenHash(tHash, (meta && meta.expiresAt) || now);
      removed = true;
    }
  }
  for (const room of rooms.values()) {
    for (const [tHash, meta] of room.facultyTokens.entries()) {
      if (!meta || isSessionExpired(meta, now)) {
        room.facultyTokens.delete(tHash);
        closeFacultyLogsByTokenHash(tHash, (meta && meta.expiresAt) || now);
        removed = true;
      }
    }
  }
  if (removed) scheduleSaveDb();
  return removed;
}

const COOKIE_ADMIN = "spot_admin_token";
const COOKIE_FACULTY = "spot_faculty_token";
const COOKIE_STUDENT = "spot_student_token";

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

function hashPassword(password, salt) {
  if (typeof password !== "string" || password.length === 0 || password.length > 128) {
    return Promise.reject(new Error("Invalid password length."));
  }
  const useSalt = salt || crypto.randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, useSalt, 64, SCRYPT_OPTS, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ salt: useSalt, hash: derived.toString("hex") });
    });
  });
}

async function verifyPassword(password, salt, expectedHash) {
  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 128 ||
    typeof salt !== "string" ||
    !/^[0-9a-f]{32,128}$/i.test(salt) ||
    typeof expectedHash !== "string" ||
    !/^[0-9a-f]{128}$/i.test(expectedHash)
  ) {
    return false;
  }
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, SCRYPT_OPTS, (err, buf) => (err ? reject(err) : resolve(buf)));
  });
  const expected = Buffer.from(expectedHash, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

const DUMMY_SALT = crypto.randomBytes(16).toString("hex");
const DUMMY_HASH = crypto.scryptSync("DummyPassword!123", DUMMY_SALT, 64, SCRYPT_OPTS).toString("hex");

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function timingSafeEqualStr(a, b) {
  const ha = crypto.createHash("sha256").update(String(a || "")).digest();
  const hb = crypto.createHash("sha256").update(String(b || "")).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function stripWrappingQuotes(raw) {
  let val = String(raw || "").trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

function requireString(val) {
  return typeof val === "string" ? val : null;
}

function normalizeUsername(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 3 || trimmed.length > 64 || /\s/.test(trimmed)) return null;
  if (trimmed.includes("@")) {
    return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(trimmed) ? trimmed : null;
  }
  return /^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$/.test(trimmed) ? trimmed : null;
}

function validatePassword(raw) {
  if (typeof raw !== "string") return "Password must be a string.";
  if (raw.length > 128) return "Password must be 128 characters or fewer.";
  if (raw.trim().length < 8) return "Password must be at least 8 non-blank characters.";
  if (!/[a-zA-Z]/.test(raw) || !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(raw)) {
    return "Password must include at least one letter and one number or symbol.";
  }
  return null;
}

function validateName(raw, minLen = 2, maxLen = 60) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

function isUsernameTaken(username, excludeId = null) {
  const target = String(username || "").trim().toLowerCase();
  if (!target) return false;
  return (
    db.admins.some((a) => a.id !== excludeId && String(a.username || "").trim().toLowerCase() === target) ||
    db.faculties.some((f) => f.id !== excludeId && String(f.username || "").trim().toLowerCase() === target) ||
    db.students.some((s) => s.id !== excludeId && String(s.username || "").trim().toLowerCase() === target)
  );
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch (_) {
      out[k] = v;
    }
  }
  return out;
}

function appendSetCookie(res, cookieStr) {
  const prev = res.getHeader("Set-Cookie");
  if (!prev) {
    res.setHeader("Set-Cookie", [cookieStr]);
  } else if (Array.isArray(prev)) {
    res.setHeader("Set-Cookie", [...prev, cookieStr]);
  } else {
    res.setHeader("Set-Cookie", [String(prev), cookieStr]);
  }
}

function isSecureRequest(req) {
  return Boolean(
    req.socket?.encrypted ||
    (process.env.TRUST_PROXY === "1" && String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https")
  );
}

function setAuthCookie(res, req, cookieName, token, maxAgeSec = Math.floor(SESSION_TTL_MS / 1000)) {
  const parts = [
    `${cookieName}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSec}`
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  appendSetCookie(res, parts.join("; "));
}

function clearAuthCookie(res, req, cookieName) {
  const parts = [
    `${cookieName}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0"
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  appendSetCookie(res, parts.join("; "));
}

function extractToken(req, headerName, cookieName, bodyToken) {
  const hdr = req.headers[headerName];
  if (typeof hdr === "string" && hdr.trim()) return hdr.trim();
  const authHdr = req.headers.authorization;
  if (typeof authHdr === "string" && /^Bearer\s+/i.test(authHdr)) {
    const t = authHdr.replace(/^Bearer\s+/i, "").trim();
    if (t) return t;
  }
  if (typeof bodyToken === "string" && bodyToken.trim()) return bodyToken.trim();
  const cookies = parseCookies(req);
  if (typeof cookies[cookieName] === "string" && cookies[cookieName].trim()) {
    return cookies[cookieName].trim();
  }
  return "";
}

function hasExplicitToken(req, headerName, bodyToken) {
  const hdr = req.headers[headerName];
  if (typeof hdr === "string" && hdr.trim()) return true;
  const authHdr = req.headers.authorization;
  if (typeof authHdr === "string" && /^Bearer\s+\S+/i.test(authHdr)) return true;
  if (typeof bodyToken === "string" && bodyToken.trim()) return true;
  return false;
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

function isTrustedHostHeader(rawHost) {
  return typeof rawHost === "string" && /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost.trim());
}

function getRequestOrigin(req) {
  const trustProxy = process.env.TRUST_PROXY === "1";
  const rawProto = trustProxy ? String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim().toLowerCase() : (req.socket?.encrypted ? "https" : "http");
  const proto = rawProto === "https" ? "https" : "http";
  const rawHost = trustProxy && req.headers["x-forwarded-host"]
    ? String(req.headers["x-forwarded-host"]).split(",")[0].trim()
    : String(req.headers.host || `localhost:${PORT}`).split(",")[0].trim();
  const host = isTrustedHostHeader(rawHost) ? rawHost : `localhost:${PORT}`;
  const isLoopbackHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  if (isLocalRequest(req) && isLoopbackHost) {
    const lan = getLocalUrls(PORT);
    if (lan.length > 0) return lan[0];
  }
  return `${proto}://${host}`;
}

function isSameOriginUrl(urlStr, expectedHost) {
  if (typeof urlStr !== "string" || !urlStr || urlStr === "null") return false;
  try {
    const u = new URL(urlStr);
    return (u.protocol === "http:" || u.protocol === "https:") && u.host.toLowerCase() === expectedHost.toLowerCase();
  } catch (_) {
    return false;
  }
}

function checkCsrfGuard(req) {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  const hostHeader = String(req.headers.host || "").trim();
  const safeHost = isTrustedHostHeader(hostHeader) ? hostHeader : `localhost:${PORT}`;
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin !== undefined) {
    if (!isSameOriginUrl(String(origin), safeHost)) return false;
  } else if (referer !== undefined) {
    if (!isSameOriginUrl(String(referer), safeHost)) return false;
  } else {
    // If authenticating solely via ambient cookies on a state-changing endpoint without explicit headers, require Origin/Referer
    const cookies = parseCookies(req);
    const hasCookieAuth = Boolean(cookies[COOKIE_ADMIN] || cookies[COOKIE_FACULTY] || cookies[COOKIE_STUDENT]);
    const hasExplicitAuth = Boolean(
      req.headers["x-admin-token"] ||
      req.headers["x-faculty-token"] ||
      req.headers["x-student-token"] ||
      req.headers.authorization ||
      req.headers["x-requested-with"]
    );
    if (hasCookieAuth && !hasExplicitAuth) return false;
  }
  return true;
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

// Persistent JSON Store (+ optional Supabase cloud state) for Admin, Classes, Faculties, Students, Sessions & Live Rooms
function normalizeLoadedPayload(parsed) {
  const src = parsed && typeof parsed === "object" ? parsed : {};
  return {
    admins: Array.isArray(src.admins)
      ? src.admins.map((a) => ({
          ...a,
          role: "admin",
          collegeName: a.collegeName === "App Creator" ? "College Campus" : (a.collegeName || "College Campus")
        }))
      : [],
    departments: Array.isArray(src.departments) ? src.departments : [],
    sections: Array.isArray(src.sections) ? src.sections : [],
    subjects: Array.isArray(src.subjects) ? src.subjects : [],
    faculties: Array.isArray(src.faculties)
      ? src.faculties.map(({ code: _legacyCode, ...rest }) => rest)
      : [],
    students: Array.isArray(src.students) ? src.students : [],
    classes: Array.isArray(src.classes)
      ? src.classes.map(({ facultyCode: _legacyFacCode, ...rest }) => rest)
      : [],
    defaultRoomCode: typeof src.defaultRoomCode === "string" ? src.defaultRoomCode : "",
    adminSessions: Array.isArray(src.adminSessions) ? src.adminSessions : [],
    studentSessions: Array.isArray(src.studentSessions) ? src.studentSessions : [],
    facultySessions: Array.isArray(src.facultySessions) ? src.facultySessions : [],
    facultyLogs: Array.isArray(src.facultyLogs) ? src.facultyLogs : [],
    passwordResetRequests: Array.isArray(src.passwordResetRequests) ? src.passwordResetRequests : [],
    emailLogs: Array.isArray(src.emailLogs) ? src.emailLogs : [],
    roomsState: src.roomsState && typeof src.roomsState === "object" ? src.roomsState : {}
  };
}

function loadDb() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
      return normalizeLoadedPayload(parsed);
    }
  } catch (err) {
    console.error(`[DB load warning] Could not parse ${DB_PATH}:`, err && err.message ? err.message : err);
  }
  return normalizeLoadedPayload(null);
}

const db = loadDb();
const adminTokens = new Map(); // tokenHash -> { adminId, username, name, role, collegeName, createdAt, expiresAt }
const studentTokens = new Map(); // tokenHash -> { studentId, rollNo, username, name, createdAt, expiresAt }
const facultyTokens = new Map(); // tokenHash -> { facultyId, username, name, activeRoomCode, createdAt, expiresAt }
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
  const now = Date.now();
  const validFacTokens = Array.from(room.facultyTokens.entries())
    .filter(([, meta]) => meta && (!meta.expiresAt || meta.expiresAt > now))
    .slice(-40);
  return {
    roomCode: room.roomCode,
    className: room.className,
    facultyId: room.facultyId || null,
    facultyName: room.facultyName || "",
    facultyTokens: validFacTokens,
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
    resources: (room.resources || []).filter((r) => !isResourceExpired(r, now)),
    lastActiveAt: room.lastActiveAt || Date.now()
  };
}

function hydrateFacultyTokenMap(rawTokens) {
  const map = new Map();
  if (!Array.isArray(rawTokens)) return map;
  const now = Date.now();
  for (const entry of rawTokens) {
    if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object") {
      const [tokenHash, meta] = entry;
      if (!meta.expiresAt || meta.expiresAt > now) {
        map.set(tokenHash, meta);
      }
    }
  }
  return map;
}

function createRoomState(code, facultyId, className, facultyName, saved = null) {
  const room = {
    roomCode: code,
    className: (saved && saved.className) || className || `Class ${code}`,
    facultyId: (saved && saved.facultyId) || facultyId || null,
    facultyName: (saved && saved.facultyName) || facultyName || "",
    facultyTokens: hydrateFacultyTokenMap(saved?.facultyTokens),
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

const SUPABASE_STATE_TABLE = "spot_state";
const SUPABASE_STATE_ID = "primary";
const SUPABASE_FILE_PREFIX = "file:";
const supabaseSyncState = {
  enabled: Boolean(supabase),
  ready: !supabase,
  hydratedFromRemote: false,
  syncedOk: false,
  warnedMissingTable: false,
  lastError: "",
  hydrationError: "",
  remoteUpdatedAt: 0
};
let supabaseWriteChain = Promise.resolve();

function buildDbPayload() {
  const now = Date.now();
  purgeExpiredSessions(now);
  const validAdminSessions = Array.from(adminTokens.entries())
    .filter(([, meta]) => meta && !isSessionExpired(meta, now) && (meta.expiresAt || !meta.createdAt || now - meta.createdAt <= SESSION_TTL_MS))
    .slice(-80);
  const validStudentSessions = Array.from(studentTokens.entries())
    .filter(([, meta]) => meta && !isSessionExpired(meta, now))
    .slice(-400);
  const validFacultySessions = Array.from(facultyTokens.entries())
    .filter(([, meta]) => meta && !isSessionExpired(meta, now))
    .slice(-200);
  const roomsState = {};
  for (const [code, room] of rooms.entries()) {
    roomsState[code] = serializeRoomForDisk(room);
  }
  return {
    admins: db.admins,
    departments: db.departments,
    sections: db.sections,
    subjects: Array.isArray(db.subjects) ? db.subjects : [],
    faculties: db.faculties.map(({ code: _c, ...f }) => f),
    students: db.students,
    classes: db.classes.map(({ facultyCode: _fc, ...c }) => c),
    defaultRoomCode,
    adminSessions: validAdminSessions,
    studentSessions: validStudentSessions,
    facultySessions: validFacultySessions,
    facultyLogs: db.facultyLogs.slice(-500),
    passwordResetRequests: db.passwordResetRequests.slice(-200),
    emailLogs: (Array.isArray(db.emailLogs) ? db.emailLogs : []).slice(0, 200),
    roomsState
  };
}

function writeDbFile(payload) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const serialized = JSON.stringify(payload);
  const tmpPath = `${DB_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmpPath, DB_PATH);
  } catch (_) {
    fs.writeFileSync(DB_PATH, serialized, { encoding: "utf8", mode: 0o600 });
    try { fs.unlinkSync(tmpPath); } catch (_e) {}
  }
}

function logSupabaseOnce(label, err) {
  const msg = err && err.message ? err.message : String(err || "Unknown Supabase error");
  supabaseSyncState.lastError = msg;
  if (!supabaseSyncState.warnedMissingTable) {
    supabaseSyncState.warnedMissingTable = true;
    console.warn(`[Supabase] ${label}: ${msg} (falling back to local ${DB_PATH})`);
  }
}

function queueSupabaseSave(payload) {
  if (!supabase) return Promise.resolve(false);
  const snapshot = JSON.parse(JSON.stringify(payload));
  supabaseWriteChain = supabaseWriteChain.then(async () => {
    try {
      const nextUpdatedAt = Math.max(Date.now(), (supabaseSyncState.remoteUpdatedAt || 0) + 1);
      const { error } = await supabase
        .from(SUPABASE_STATE_TABLE)
        .upsert(
          { id: SUPABASE_STATE_ID, payload: snapshot, updated_at: nextUpdatedAt },
          { onConflict: "id" }
        );
      if (error) {
        logSupabaseOnce("Write skipped", error);
        return false;
      }
      supabaseSyncState.remoteUpdatedAt = nextUpdatedAt;
      supabaseSyncState.syncedOk = true;
      supabaseSyncState.lastError = "";
      return true;
    } catch (err) {
      logSupabaseOnce("Write failed", err);
      return false;
    }
  });
  return supabaseWriteChain;
}

async function saveResourceBlob(storedName, buf, fileName = "") {
  if (!supabase || !storedName || !buf) return false;
  try {
    const id = `${SUPABASE_FILE_PREFIX}${storedName}`;
    const { error } = await supabase
      .from(SUPABASE_STATE_TABLE)
      .upsert(
        {
          id,
          payload: {
            b64: buf.toString("base64"),
            fileName: fileName || storedName,
            size: buf.length
          },
          updated_at: Date.now()
        },
        { onConflict: "id" }
      );
    if (error) {
      logSupabaseOnce("Attachment upload sync skipped", error);
      return false;
    }
    return true;
  } catch (err) {
    logSupabaseOnce("Attachment upload sync failed", err);
    return false;
  }
}

async function loadResourceBlob(storedName) {
  if (!supabase || !storedName) return null;
  try {
    const { data, error } = await supabase
      .from(SUPABASE_STATE_TABLE)
      .select("payload")
      .eq("id", `${SUPABASE_FILE_PREFIX}${storedName}`)
      .maybeSingle();
    if (error || !data || !data.payload || typeof data.payload.b64 !== "string") {
      return null;
    }
    return Buffer.from(data.payload.b64, "base64");
  } catch (_) {
    return null;
  }
}

function deleteResourceBlob(storedName) {
  if (!supabase || !storedName) return Promise.resolve(false);
  return supabase
    .from(SUPABASE_STATE_TABLE)
    .delete()
    .eq("id", `${SUPABASE_FILE_PREFIX}${storedName}`)
    .then(({ error }) => !error)
    .catch(() => false);
}

function saveDb() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  let syncPromise = Promise.resolve(false);
  try {
    const payload = buildDbPayload();
    writeDbFile(payload);
    syncPromise = queueSupabaseSave(payload);
  } catch (err) {
    console.error(`[DB write error] Failed to persist ${DB_PATH}:`, err && err.message ? err.message : err);
  }
  return syncPromise;
}

async function awaitWithTimeout(promise, ms = 2500) {
  let timer = null;
  try {
    await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
        if (timer.unref) timer.unref();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function scheduleSaveDb() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveDb();
  }, 120);
  if (saveTimer.unref) saveTimer.unref();
}

function hydrateTokensAndRooms() {
  adminTokens.clear();
  studentTokens.clear();
  facultyTokens.clear();
  rooms.clear();

  for (const [tokenKey, meta] of db.adminSessions || []) {
    if (tokenKey && meta && !isSessionExpired(meta) && (meta.expiresAt || !meta.createdAt || Date.now() - meta.createdAt <= SESSION_TTL_MS)) {
      // Only restore SHA-256 hashed session entries (64 hex chars); ignore any legacy raw tokens
      if (/^[0-9a-f]{64}$/i.test(tokenKey)) {
        adminTokens.set(tokenKey, {
          ...meta,
          role: "admin",
          collegeName: meta.collegeName === "App Creator" ? "College Campus" : (meta.collegeName || "College Campus"),
          expiresAt: meta.expiresAt || (meta.createdAt ? meta.createdAt + SESSION_TTL_MS : Date.now() + SESSION_TTL_MS)
        });
      }
    }
  }
  for (const [tokenKey, meta] of db.studentSessions || []) {
    if (tokenKey && meta && /^[0-9a-f]{64}$/i.test(tokenKey) && !isSessionExpired(meta)) {
      studentTokens.set(tokenKey, meta);
    }
  }
  for (const [tokenKey, meta] of db.facultySessions || []) {
    if (tokenKey && meta && /^[0-9a-f]{64}$/i.test(tokenKey) && !isSessionExpired(meta)) {
      facultyTokens.set(tokenKey, meta);
    }
  }

  // Hydrate Admin-created classes + any persisted live room state on boot
  for (const cls of db.classes || []) {
    if (cls.roomCode) {
      const saved = (db.roomsState || {})[cls.roomCode] || null;
      const room = createRoomState(cls.roomCode, cls.facultyId, cls.name, cls.facultyName, saved);
      if (cls.active === false) room.closed = true;
      rooms.set(cls.roomCode, room);
    }
  }
  for (const [code, saved] of Object.entries(db.roomsState || {})) {
    if (!rooms.has(code) && saved && saved.roomCode) {
      rooms.set(code, createRoomState(code, saved.facultyId, saved.className, saved.facultyName, saved));
    }
  }

  defaultRoomCode =
    (db.defaultRoomCode && rooms.has(db.defaultRoomCode) && db.defaultRoomCode) ||
    (db.classes || []).find((c) => c.active !== false)?.roomCode ||
    Array.from(rooms.keys())[0] ||
    randomRoomCode();
  if (!rooms.has(defaultRoomCode)) {
    rooms.set(defaultRoomCode, createRoomState(defaultRoomCode, null, "Live Lecture"));
  }
}

let defaultRoomCode = "";
hydrateTokensAndRooms();

function applyLoadedPayloadToDb(parsed) {
  const normalized = normalizeLoadedPayload(parsed);
  for (const key of Object.keys(normalized)) {
    db[key] = normalized[key];
  }
  hydrateTokensAndRooms();
}

async function hydrateFromSupabase() {
  if (!supabase) {
    supabaseSyncState.ready = true;
    return;
  }
  try {
    const { data, error } = await supabase
      .from(SUPABASE_STATE_TABLE)
      .select("payload, updated_at")
      .eq("id", SUPABASE_STATE_ID)
      .maybeSingle();
    if (error) {
      logSupabaseOnce("Startup load skipped", error);
      supabaseSyncState.hydrationError = error.message || "Supabase startup load failed";
      supabaseSyncState.ready = true;
      return;
    }
    if (data && data.payload && typeof data.payload === "object") {
      applyLoadedPayloadToDb(data.payload);
      const prunedRemote = pruneExpiredResources(Date.now(), null, { broadcast: false, save: false });
      try {
        writeDbFile(buildDbPayload());
      } catch (_) {}
      supabaseSyncState.hydratedFromRemote = true;
      supabaseSyncState.remoteUpdatedAt = Number(data.updated_at || 0);
      supabaseSyncState.syncedOk = true;
      supabaseSyncState.lastError = "";
      supabaseSyncState.hydrationError = "";
      if (prunedRemote > 0) {
        await queueSupabaseSave(buildDbPayload());
      }
    } else if (
      db.admins.length > 0 ||
      db.students.length > 0 ||
      db.faculties.length > 0 ||
      db.departments.length > 0
    ) {
      await queueSupabaseSave(buildDbPayload());
      supabaseSyncState.hydrationError = "";
    } else {
      supabaseSyncState.syncedOk = true;
      supabaseSyncState.hydrationError = "";
    }
  } catch (err) {
    logSupabaseOnce("Startup load failed", err);
    supabaseSyncState.hydrationError = err && err.message ? err.message : "Supabase startup load failed";
  } finally {
    supabaseSyncState.ready = true;
  }
}

const supabaseReadyPromise = hydrateFromSupabase();
async function ensureSupabaseReady() {
  if (supabaseSyncState.ready) return;
  await awaitWithTimeout(supabaseReadyPromise, 3500);
}

function getRoom(code) {
  const key = String(code || "").trim().toUpperCase();
  if (!key) return null;
  const r = rooms.get(key);
  if (r) r.lastActiveAt = Date.now();
  return r || null;
}

function serializeItem(item, clientId, isFaculty, rollNo, revealPostClass = false) {
  const isOwner = Boolean(rollNo && item.rollNo === rollNo);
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
    voted: rollNo ? item.votes.has(rollNo) : (clientId ? item.votes.has(clientId) : false),
    // Strictly private to the asking student once class ends (and visible to faculty)
    aiAnswer: item.aiAnswer && (isOwner || isFaculty) && (isFaculty || revealPostClass) ? item.aiAnswer : undefined,
    facultyAnswer: item.facultyAnswer || undefined
  };
}

function serializeResource(r) {
  const expiresAt = getResourceExpiresAt(r);
  return {
    id: r.id,
    title: r.title,
    noteText: r.noteText,
    fileName: r.fileName || null,
    fileSize: r.fileSize || 0,
    downloadUrl: r.storedName ? `/api/resources/${encodeURIComponent(r.roomCode)}/${encodeURIComponent(r.id)}/download` : null,
    createdAt: r.createdAt,
    expiresAt
  };
}

function pruneExpiredResources(now = Date.now(), targetRoom = null, opts = {}) {
  const { broadcast = true, save = true } = opts;
  const roomList = targetRoom ? [targetRoom] : Array.from(rooms.values());
  let prunedTotal = 0;
  for (const room of roomList) {
    if (!room || !Array.isArray(room.resources) || room.resources.length === 0) continue;
    const kept = [];
    let roomChanged = false;
    for (const r of room.resources) {
      if (isResourceExpired(r, now)) {
        roomChanged = true;
        prunedTotal += 1;
        if (r.storedName) {
          fs.promises.unlink(path.join(UPLOADS_DIR, r.storedName)).catch(() => {});
          deleteResourceBlob(r.storedName);
        }
      } else {
        kept.push(r);
      }
    }
    if (roomChanged) {
      room.resources = kept;
      if (broadcast && room.clients && room.clients.size > 0) {
        broadcastSnapshot(room);
      }
    }
  }
  if (prunedTotal > 0 && save) {
    scheduleSaveDb();
  }
  return prunedTotal;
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
    if (s.roomCode === room.roomCode || onlineRolls.has(s.rollNo)) {
      rosterByRoll.set(s.rollNo, s);
    }
  }
  const allRolls = new Set([
    ...onlineRolls,
    ...db.students.filter((s) => s.roomCode === room.roomCode).map((s) => s.rollNo)
  ]);
  return Array.from(allRolls)
    .map((rollNo) => {
      const stu = rosterByRoll.get(rollNo);
      return {
        rollNo,
        name: stu ? stu.name : "Joined Live",
        username: stu ? stu.username : "",
        createdBy: stu ? (stu.createdBy || "System") : "",
        createdByRole: stu ? (stu.createdByRole || "Admin") : "",
        createdAt: stu ? stu.createdAt : null,
        online: onlineRolls.has(rollNo)
      };
    })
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
    await resp.text().catch(() => "");
    if (resp.status !== 404 || i === candidates.length - 1) {
      throw new Error(`AI service request failed (HTTP ${lastStatus}).`);
    }
  }

  throw new Error(`AI service request failed (HTTP ${lastStatus}).`);
}

function visibleItemsFor(room, clientId, isFaculty, rollNo) {
  if (isFaculty) return room.items;
  return room.items.filter(
    (it) => it.type === "doubt" || (rollNo && it.rollNo === rollNo)
  );
}

function getFacultyRooms(facultyId) {
  if (!facultyId) return [];
  const list = [];
  for (const r of rooms.values()) {
    if (r.facultyId === facultyId) {
      list.push({
        roomCode: r.roomCode,
        className: r.className,
        closed: Boolean(r.closed),
        connectedCount: getUniqueStudentCount(r)
      });
    }
  }
  return list;
}

function getFacultyLogHistory(facultyId) {
  if (!facultyId) return [];
  const now = Date.now();
  return db.facultyLogs
    .filter((log) => log.facultyId === facultyId)
    .slice()
    .sort((a, b) => (b.loginAt || 0) - (a.loginAt || 0))
    .slice(0, 60)
    .map((log) => {
      const room = rooms.get(log.roomCode);
      const globalMeta = log.tokenHash ? facultyTokens.get(log.tokenHash) : null;
      const roomMeta = room && log.tokenHash ? room.facultyTokens.get(log.tokenHash) : null;
      const meta = globalMeta || roomMeta;
      const isActive = Boolean(
        !log.logoutAt &&
        meta &&
        (!meta.expiresAt || meta.expiresAt > now) &&
        (!globalMeta || !globalMeta.activeRoomCode || globalMeta.activeRoomCode === log.roomCode)
      );
      const endTs = isActive ? now : (log.logoutAt || log.lastSeenAt || log.loginAt);
      const durationMs = Math.max(0, endTs - (log.loginAt || endTs));
      return {
        id: log.id,
        roomCode: log.roomCode,
        className: log.className || `Class ${log.roomCode}`,
        loginAt: log.loginAt,
        logoutAt: isActive ? null : (log.logoutAt || log.lastSeenAt || log.loginAt),
        lastSeenAt: log.lastSeenAt || log.loginAt,
        active: isActive,
        durationMs
      };
    });
}

function closeFacultyLogsByTokenHash(tokenHash, endTime = Date.now()) {
  if (!tokenHash) return;
  for (const log of db.facultyLogs) {
    if (log.tokenHash === tokenHash && !log.logoutAt) {
      log.logoutAt = endTime;
      log.lastSeenAt = endTime;
    }
  }
}

function buildSnapshot(room, clientId, isFaculty, rollNo) {
  pruneExpiredResources(Date.now(), room, { broadcast: false, save: true });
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
    facultyLogs: isFaculty && room.facultyId ? getFacultyLogHistory(room.facultyId) : undefined,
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

const authAttempts = new Map(); // `${bucket}:${ip}:${id}` -> { count, resetAt, lockedUntil }
const AUTH_LOCKOUT_MS = 15 * 60 * 1000;
const RESET_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_REQUEST_COOLDOWN_MS = 5 * 60 * 1000;

function pruneExpiredResetRequests(now = Date.now()) {
  if (!Array.isArray(db.passwordResetRequests)) return;
  db.passwordResetRequests = db.passwordResetRequests.filter(
    (r) => r && (!r.requestedAt || now - r.requestedAt <= RESET_REQUEST_TTL_MS || r.status !== "pending")
  );
}

function getClientIp(req) {
  if (process.env.TRUST_PROXY === "1") {
    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || "unknown";
}

function checkAuthRateLimit(req, bucket, identifier = "", limit = 15, windowMs = 60000) {
  const ip = getClientIp(req);
  const normId = String(identifier || "").trim().toLowerCase().slice(0, 64);
  const ipKey = `${bucket}:ip:${ip}`;
  const idKey = normId ? `${bucket}:id:${ip}:${normId}` : "";
  const now = Date.now();
  if (authAttempts.size > 2000) {
    for (const [k, v] of authAttempts.entries()) {
      if (now >= Math.max(v.resetAt, v.lockedUntil || 0)) authAttempts.delete(k);
    }
  }
  const ipEntry = authAttempts.get(ipKey);
  if (ipEntry && ((ipEntry.lockedUntil && now < ipEntry.lockedUntil) || (now < ipEntry.resetAt && ipEntry.count >= limit))) {
    return { allowed: false, key: ipKey, idKey };
  }
  if (idKey) {
    const idEntry = authAttempts.get(idKey);
    if (idEntry && ((idEntry.lockedUntil && now < idEntry.lockedUntil) || (now < idEntry.resetAt && idEntry.count >= Math.min(limit, 8)))) {
      return { allowed: false, key: ipKey, idKey };
    }
  }
  return { allowed: true, key: ipKey, idKey };
}

function recordAuthFailure(rateOrKey, windowMs = 60000) {
  const now = Date.now();
  const keys = typeof rateOrKey === "string"
    ? [rateOrKey]
    : [rateOrKey.key, rateOrKey.idKey].filter(Boolean);
  for (const key of keys) {
    const isIdKey = typeof rateOrKey === "object" && rateOrKey && key === rateOrKey.idKey;
    const lockThreshold = isIdKey ? 8 : 15;
    const prev = authAttempts.get(key);
    if (!prev || now >= Math.max(prev.resetAt, prev.lockedUntil || 0)) {
      authAttempts.set(key, { count: 1, resetAt: now + windowMs, lockedUntil: 0 });
    } else {
      prev.count += 1;
      if (prev.count >= lockThreshold) {
        prev.lockedUntil = now + AUTH_LOCKOUT_MS;
      }
    }
  }
}

function clearAuthFailures(rateOrKey) {
  const keys = typeof rateOrKey === "string"
    ? [rateOrKey]
    : [rateOrKey.key, rateOrKey.idKey].filter(Boolean);
  for (const key of keys) {
    authAttempts.delete(key);
  }
}

const routeWindowLimits = new Map();
function consumeFixedWindowLimit(req, bucket, identifier = "", limit = 20, windowMs = 60000) {
  const ip = getClientIp(req);
  const normId = String(identifier || "").trim().toLowerCase().slice(0, 64);
  const key = normId ? `${bucket}:${ip}:${normId}` : `${bucket}:${ip}`;
  const now = Date.now();
  if (routeWindowLimits.size > 2000) {
    for (const [k, v] of routeWindowLimits.entries()) {
      if (!v || now >= v.resetAt) routeWindowLimits.delete(k);
    }
  }
  const prev = routeWindowLimits.get(key);
  if (!prev || now >= prev.resetAt) {
    routeWindowLimits.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (prev.count >= limit) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((prev.resetAt - now) / 1000)) };
  }
  prev.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function resolveRoomRequestContext(req, reqUrl) {
  const rawRoomParam = (reqUrl.searchParams.get("room") || "").trim().toUpperCase();
  const inQuiz = reqUrl.searchParams.get("inQuiz") === "1";
  const reqRole = (reqUrl.searchParams.get("role") || "").toLowerCase();
  const reqRollParam = (reqUrl.searchParams.get("rollNo") || "").trim();
  const reqStudentIdParam = (reqUrl.searchParams.get("studentId") || reqUrl.searchParams.get("userId") || "").trim();
  const reqFacultyIdParam = (reqUrl.searchParams.get("facultyId") || reqUrl.searchParams.get("userId") || "").trim();

  const facExplicit = hasExplicitToken(req, "x-faculty-token");
  const stuExplicit = hasExplicitToken(req, "x-student-token");
  const facultyAccount = verifyFacultyAccount(req);
  const studentSession = verifyStudent(req);

  let targetRole = reqRole;
  if (!targetRole) {
    if (facExplicit && !stuExplicit) targetRole = "faculty";
    else if (stuExplicit && !facExplicit) targetRole = "student";
    else if (facultyAccount && !studentSession) targetRole = "faculty";
    else if (studentSession && !facultyAccount) targetRole = "student";
    else if (facultyAccount && studentSession) {
      return { errorStatus: 400, error: "Specify role=student or role=faculty when multiple sessions are active." };
    }
  }

  if (targetRole === "faculty") {
    if (!facultyAccount) {
      const legacyRoom = rawRoomParam ? getRoom(rawRoomParam) : null;
      const legacyFac = legacyRoom ? verifyFaculty(req, legacyRoom) : null;
      if (!legacyFac) {
        return { errorStatus: 401, error: "Faculty authentication required." };
      }
      if (reqFacultyIdParam && reqFacultyIdParam !== legacyFac.facultyId) {
        return { errorStatus: 403, error: "Faculty ID does not match your authenticated account." };
      }
      return { room: legacyRoom, clientId: legacyFac.facultyId, rollNo: "", isFaculty: true, inQuiz, student: null };
    }
    if (reqFacultyIdParam && reqFacultyIdParam !== facultyAccount.facultyId) {
      return { errorStatus: 403, error: "Faculty ID does not match your authenticated account." };
    }
    const targetCode = rawRoomParam || facultyAccount.activeRoomCode || "";
    if (!targetCode) {
      return { errorStatus: 400, error: "Room code is required for faculty stream." };
    }
    const room = getRoom(targetCode);
    if (!room) return { errorStatus: 404, error: "Room code not found. Check the code on the board." };
    if (!verifyFaculty(req, room)) {
      return { errorStatus: 403, error: "You are not authorized to access this faculty room." };
    }
    return { room, clientId: facultyAccount.facultyId, rollNo: "", isFaculty: true, inQuiz, student: null };
  }

  if (targetRole === "student") {
    if (!studentSession) {
      return { errorStatus: 401, error: "Student authentication required." };
    }
    const stuRecord = db.students.find((s) => s.id === studentSession.studentId);
    if (!stuRecord) {
      return { errorStatus: 401, error: "Student account not found." };
    }
    if (reqStudentIdParam && reqStudentIdParam !== stuRecord.id) {
      return { errorStatus: 403, error: "User ID does not match your authenticated student account." };
    }
    if (reqRollParam && normalizeRollNo(reqRollParam) !== stuRecord.rollNo) {
      return { errorStatus: 403, error: "Roll No does not match your authenticated account." };
    }
    const targetCode = rawRoomParam || (stuRecord.roomCode || "").trim().toUpperCase();
    if (!targetCode) {
      return { errorStatus: 403, error: "Join a classroom room from your dashboard first." };
    }
    const room = getRoom(targetCode);
    if (!room) return { errorStatus: 404, error: "Room code not found. Check the code on the board." };
    if (!stuRecord.roomCode || stuRecord.roomCode !== room.roomCode) {
      return { errorStatus: 403, error: "You have not joined this classroom room." };
    }
    if (room.closed) {
      return { errorStatus: 410, error: "This class session has been closed by faculty." };
    }
    if (room.blockedRolls.has(stuRecord.rollNo)) {
      return { errorStatus: 403, error: `Roll No ${stuRecord.rollNo} was removed from this session.` };
    }
    return { room, clientId: stuRecord.id, rollNo: stuRecord.rollNo, isFaculty: false, inQuiz, student: studentSession };
  }

  return { errorStatus: 401, error: "Authentication required. Please log in first." };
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
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer"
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
        if (!raw) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("JSON request body must be an object."));
          return;
        }
        resolve(parsed);
      } catch (_) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function verifyFacultyAccount(req, bodyToken) {
  const token = extractToken(req, "x-faculty-token", COOKIE_FACULTY, bodyToken);
  if (!token || !isValidTokenFormat(token)) return null;
  const tHash = hashToken(token);
  const meta = facultyTokens.get(tHash);
  if (!meta) return null;
  const now = Date.now();
  if (isSessionExpired(meta, now)) {
    facultyTokens.delete(tHash);
    closeFacultyLogsByTokenHash(tHash, meta.expiresAt || now);
    scheduleSaveDb();
    return null;
  }
  if (isSessionUaMismatch(meta, req)) return null;
  const fac = db.faculties.find((f) => f.id === meta.facultyId);
  if (!fac) {
    facultyTokens.delete(tHash);
    closeFacultyLogsByTokenHash(tHash, now);
    scheduleSaveDb();
    return null;
  }
  touchSessionActivity(meta, now);
  return { ...meta, tokenHash: tHash, faculty: fac };
}

function verifyFaculty(req, room, bodyToken) {
  if (!room) return null;
  const account = verifyFacultyAccount(req, bodyToken);
  if (account) {
    if (!room.facultyId || room.facultyId !== account.facultyId) {
      return null;
    }
    const now = Date.now();
    const logEntry = db.facultyLogs.find((l) => l.tokenHash === account.tokenHash && l.roomCode === room.roomCode && !l.logoutAt);
    if (logEntry && now - (logEntry.lastSeenAt || 0) > 5000) {
      logEntry.lastSeenAt = now;
      scheduleSaveDb();
    }
    return account;
  }
  // Fallback for legacy room-scoped faculty tokens
  const token = extractToken(req, "x-faculty-token", COOKIE_FACULTY, bodyToken);
  if (!token || !isValidTokenFormat(token)) return null;
  const tHash = hashToken(token);
  const meta = room.facultyTokens.get(tHash);
  if (!meta) return null;
  const now = Date.now();
  if (isSessionExpired(meta, now)) {
    room.facultyTokens.delete(tHash);
    closeFacultyLogsByTokenHash(tHash, meta.expiresAt || now);
    scheduleSaveDb();
    return null;
  }
  if (isSessionUaMismatch(meta, req)) return null;
  const fac = db.faculties.find((f) => f.id === meta.facultyId);
  if (!fac) {
    room.facultyTokens.delete(tHash);
    closeFacultyLogsByTokenHash(tHash, now);
    scheduleSaveDb();
    return null;
  }
  if (!room.facultyId || room.facultyId !== fac.id) {
    return null;
  }
  touchSessionActivity(meta, now);
  const logEntry = db.facultyLogs.find((l) => l.tokenHash === tHash && l.roomCode === room.roomCode && !l.logoutAt);
  if (logEntry && now - (logEntry.lastSeenAt || 0) > 5000) {
    logEntry.lastSeenAt = now;
    scheduleSaveDb();
  }
  return meta;
}

function verifyAdmin(req, bodyToken) {
  const token = extractToken(req, "x-admin-token", COOKIE_ADMIN, bodyToken);
  if (!token || !isValidTokenFormat(token)) return null;
  const tHash = hashToken(token);
  const meta = adminTokens.get(tHash);
  if (!meta) return null;
  const now = Date.now();
  if (isSessionExpired(meta, now) || (!meta.expiresAt && meta.createdAt && now - meta.createdAt > SESSION_TTL_MS)) {
    adminTokens.delete(tHash);
    scheduleSaveDb();
    return null;
  }
  if (isSessionUaMismatch(meta, req)) return null;
  const adminExists = db.admins.some((a) => a.id === meta.adminId);
  if (!adminExists) {
    adminTokens.delete(tHash);
    scheduleSaveDb();
    return null;
  }
  touchSessionActivity(meta, now);
  return meta;
}

function verifyStudent(req, bodyToken) {
  const token = extractToken(req, "x-student-token", COOKIE_STUDENT, bodyToken);
  if (!token || !isValidTokenFormat(token)) return null;
  const tHash = hashToken(token);
  const meta = studentTokens.get(tHash);
  if (!meta) return null;
  const now = Date.now();
  if (isSessionExpired(meta, now)) {
    studentTokens.delete(tHash);
    scheduleSaveDb();
    return null;
  }
  if (isSessionUaMismatch(meta, req)) return null;
  const student = db.students.find((s) => s.id === meta.studentId);
  if (!student) {
    studentTokens.delete(tHash);
    scheduleSaveDb();
    return null;
  }
  touchSessionActivity(meta, now);
  return { ...meta, rollNo: student.rollNo, name: student.name, username: student.username };
}

function revokeSessionsForAdmin(adminId) {
  for (const [tHash, meta] of adminTokens.entries()) {
    if (meta && meta.adminId === adminId) adminTokens.delete(tHash);
  }
}

function revokeSessionsForFaculty(facultyId) {
  const now = Date.now();
  for (const [tHash, meta] of facultyTokens.entries()) {
    if (meta && meta.facultyId === facultyId) {
      facultyTokens.delete(tHash);
      closeFacultyLogsByTokenHash(tHash, now);
    }
  }
  for (const room of rooms.values()) {
    for (const [tHash, meta] of room.facultyTokens.entries()) {
      if (meta && meta.facultyId === facultyId) {
        room.facultyTokens.delete(tHash);
        closeFacultyLogsByTokenHash(tHash, now);
      }
    }
  }
}

function revokeSessionsForStudent(studentId) {
  for (const [tHash, meta] of studentTokens.entries()) {
    if (meta && meta.studentId === studentId) studentTokens.delete(tHash);
  }
}

function requireAdmin(req, res, bodyToken) {
  const admin = verifyAdmin(req, bodyToken);
  if (!admin) {
    json(res, 403, { error: "Admin login required." });
    return null;
  }
  return admin;
}

function normalizeSubjects(raw) {
  let parts = [];
  if (Array.isArray(raw)) {
    parts = raw.map((x) => (typeof x === "string" || typeof x === "number" ? String(x) : ""));
  } else if (typeof raw === "string") {
    parts = raw.split(/[,;\n]+/);
  } else {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const clean = part.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function normalizeYear(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  const cleaned = String(raw).trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  const map = {
    "1": "1st Year",
    "1st": "1st Year",
    "i": "1st Year",
    "first": "1st Year",
    "2": "2nd Year",
    "2nd": "2nd Year",
    "ii": "2nd Year",
    "second": "2nd Year",
    "3": "3rd Year",
    "3rd": "3rd Year",
    "iii": "3rd Year",
    "third": "3rd Year",
    "4": "4th Year",
    "4th": "4th Year",
    "iv": "4th Year",
    "fourth": "4th Year"
  };
  const low = cleaned.toLowerCase();
  if (map[low]) return map[low];
  return cleaned.slice(0, 30);
}

function normalizeSemester(raw) {
  if (raw === undefined || raw === null) return { valid: true, value: "" };
  if (typeof raw !== "string" && typeof raw !== "number") return { valid: false, value: "" };
  const cleaned = String(raw).trim().replace(/\s+/g, " ");
  if (!cleaned) return { valid: true, value: "" };
  const compact = cleaned
    .toLowerCase()
    .replace(/\b(?:semester|sem)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (compact === "1" || compact === "1st" || compact === "i" || compact === "first" || compact === "s1") {
    return { valid: true, value: "Semester 1" };
  }
  if (compact === "2" || compact === "2nd" || compact === "ii" || compact === "second" || compact === "s2") {
    return { valid: true, value: "Semester 2" };
  }
  return { valid: false, value: "" };
}

async function createStudentAccount({ rawRoll, rawName, rawUsername, rawPassword, roomCode, departmentId = "", sectionId = "", year = "", semester = "", createdBy = "System", createdByRole = "Admin" }) {
  const rollNo = normalizeRollNo(rawRoll || "");
  const name = validateName(rawName, 2, 60);
  const username = normalizeUsername(rawUsername);
  const passwordErr = validatePassword(rawPassword);

  if (!rawRoll || !isValidRollNo(rollNo)) {
    return { status: 400, error: "Enter a valid Roll No (2–20 letters/numbers, e.g. 23CSD041)." };
  }
  if (!name) {
    return { status: 400, error: "Student name must be 2–60 characters." };
  }
  if (!username) {
    return { status: 400, error: "Enter a valid student username or email (3–64 characters, no spaces)." };
  }
  if (passwordErr) {
    return { status: 400, error: passwordErr };
  }
  if (roomCode && !getRoom(roomCode)) {
    return { status: 404, error: "Assigned session room not found." };
  }
  let resolvedDeptId = String(departmentId || "").trim();
  const resolvedSecId = String(sectionId || "").trim();
  let secObj = null;
  if (resolvedSecId) {
    secObj = db.sections.find((x) => x.id === resolvedSecId);
    if (!secObj) return { status: 404, error: "Selected section not found." };
    if (resolvedDeptId && secObj.departmentId !== resolvedDeptId) {
      return { status: 400, error: "Section does not belong to selected department." };
    }
    resolvedDeptId = secObj.departmentId;
  } else if (resolvedDeptId && !db.departments.some((d) => d.id === resolvedDeptId)) {
    return { status: 404, error: "Selected department not found." };
  }
  if (isUsernameTaken(username)) {
    return { status: 409, error: "An account with this username/email already exists." };
  }
  if (db.students.some((s) => s.rollNo === rollNo)) {
    return { status: 409, error: `Student with Roll No ${rollNo} is already registered.` };
  }
  const semCheck = normalizeSemester(semester);
  if (!semCheck.valid) {
    return { status: 400, error: "Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." };
  }
  const resolvedYear = normalizeYear(year) || (secObj ? normalizeYear(secObj.year || "") : "");
  const resolvedSemester = semCheck.value || (secObj ? normalizeSemester(secObj.semester || "").value : "");
  const { salt, hash } = await hashPassword(rawPassword);
  const student = {
    id: crypto.randomBytes(6).toString("hex"),
    rollNo,
    name,
    username,
    roomCode: roomCode || "",
    departmentId: resolvedDeptId,
    sectionId: resolvedSecId,
    year: resolvedYear,
    semester: resolvedSemester,
    createdBy,
    createdByRole,
    salt,
    hash,
    createdAt: Date.now()
  };
  db.students.push(student);
  return { student };
}

function sanitizeFaculty(f) {
  const dept = f.departmentId ? db.departments.find((d) => d.id === f.departmentId) : null;
  const deptName = dept ? dept.name : (f.department || "General");
  return {
    id: f.id,
    name: f.name,
    departmentId: dept ? dept.id : "",
    departmentName: dept ? dept.name : "",
    department: deptName,
    subjects: Array.isArray(f.subjects) ? f.subjects : normalizeSubjects(f.subjects),
    year: f.year || "",
    semester: f.semester || "",
    username: f.username,
    createdBy: f.createdBy || "Admin",
    createdAt: f.createdAt
  };
}

function sanitizeStudent(s) {
  const dept = s.departmentId ? db.departments.find((d) => d.id === s.departmentId) : null;
  const sec = s.sectionId ? db.sections.find((x) => x.id === s.sectionId) : null;
  return {
    id: s.id,
    rollNo: s.rollNo,
    name: s.name,
    username: s.username,
    roomCode: s.roomCode || "",
    departmentId: dept ? dept.id : "",
    departmentName: dept ? dept.name : "",
    sectionId: sec ? sec.id : "",
    sectionName: sec ? sec.name : "",
    year: s.year || (sec ? sec.year || "" : ""),
    semester: s.semester || (sec ? sec.semester || "" : ""),
    createdBy: s.createdBy || "System",
    createdByRole: s.createdByRole || "Admin",
    createdAt: s.createdAt
  };
}

function getStudentEffectiveMeta(stu) {
  const sec = stu.sectionId ? db.sections.find((x) => x.id === stu.sectionId) : null;
  const dept = stu.departmentId ? db.departments.find((d) => d.id === stu.departmentId) : null;
  return {
    deptName: dept ? dept.name : "",
    secName: sec ? sec.name : "",
    year: stu.year || (sec ? sec.year || "" : ""),
    semester: stu.semester || (sec ? sec.semester || "" : "")
  };
}

const adminSmtpConfigs = new Map(); // adminId -> { host, port, user, pass, tls, updatedAt }

const ALLOWED_SMTP_PORTS = new Set([25, 465, 587, 2525]);

function isPrivateOrReservedIp(ip) {
  let addr = String(ip || "").trim().toLowerCase();
  if (!addr) return true;
  if (addr.startsWith("::ffff:")) addr = addr.slice(7);
  if (addr === "::1" || addr === "::" || addr === "0.0.0.0") return true;
  if (addr.includes(":")) {
    return addr.startsWith("fc") || addr.startsWith("fd") || addr.startsWith("fe80:") || addr.startsWith("fe9") || addr.startsWith("fea") || addr.startsWith("feb");
  }
  const oct = addr.split(".").map(Number);
  if (oct.length !== 4 || oct.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = oct;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isValidSmtpHost(host) {
  const clean = typeof host === "string" ? host.trim().toLowerCase() : "";
  if (!clean || !/^[a-z0-9.-]{1,120}$/i.test(clean)) return false;
  if (process.env.SPOT_ALLOW_LOCAL_SMTP === "1") return true;
  if (clean === "localhost" || clean.endsWith(".localhost") || clean.endsWith(".local") || clean.endsWith(".internal")) {
    return false;
  }
  if (net.isIP(clean) && isPrivateOrReservedIp(clean)) return false;
  return true;
}

async function assertSafeSmtpTarget(host, port) {
  if (!isValidSmtpHost(host)) {
    throw new Error("Blocked unsafe or private SMTP hostname.");
  }
  const allowLocal = process.env.SPOT_ALLOW_LOCAL_SMTP === "1";
  if (!allowLocal && !ALLOWED_SMTP_PORTS.has(Number(port))) {
    throw new Error("SMTP port must be 25, 465, 587, or 2525.");
  }
  if (!allowLocal && !net.isIP(host)) {
    const addrs = await dns.promises.lookup(host, { all: true }).catch(() => []);
    if (!addrs.length || addrs.some((a) => isPrivateOrReservedIp(a.address))) {
      throw new Error("SMTP host resolved to an unavailable or private network address.");
    }
  }
}

function resolveAdminSmtpConfig(adminId = "", overrides = null) {
  const adminObj = adminId ? db.admins.find((a) => a.id === adminId) : null;
  const saved = adminId ? adminSmtpConfigs.get(adminId) : null;
  const envUser = (process.env.SMTP_USER || "").trim();
  const envPass = (process.env.SMTP_PASS || "").trim();
  const envHost = (process.env.SMTP_HOST || "").trim();
  const envPort = Number(process.env.SMTP_PORT || "587") || 587;
  const envTls = String(process.env.SMTP_TLS || "1").trim() !== "0";

  const user = String(
    (overrides && overrides.senderEmail) ||
    (saved && saved.user) ||
    envUser ||
    (adminObj && String(adminObj.username || "").includes("@") ? adminObj.username : "")
  ).trim();
  const pass = String(
    (overrides && overrides.appPassword) ||
    (saved && saved.pass) ||
    envPass ||
    ""
  ).trim();
  const rawHost = String(
    (overrides && overrides.smtpHost) ||
    (saved && saved.host) ||
    envHost ||
    (user.toLowerCase().endsWith("@gmail.com") || user.toLowerCase().endsWith("@googlemail.com") ? "smtp.gmail.com" : "smtp.gmail.com")
  ).trim();
  const host = isValidSmtpHost(rawHost) ? rawHost : "smtp.gmail.com";
  const rawPort = Number((overrides && overrides.smtpPort) || (saved && saved.port) || envPort || 587);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 587;
  const tls = overrides && overrides.smtpTls !== undefined
    ? Boolean(overrides.smtpTls)
    : (saved ? saved.tls : envTls);

  return {
    configured: Boolean(user && pass && user.includes("@")),
    host,
    port,
    tls,
    senderEmail: user,
    fromName: adminObj ? adminObj.name : "Spot Admin",
    source: (saved && saved.pass) ? "admin_session" : (envUser && envPass ? "env" : "none"),
    pass
  };
}

function runPythonJsonScript(scriptPath, payload, timeoutMs = 30000) {
  const candidates = [];
  if (process.env.PYTHON_BIN) candidates.push(process.env.PYTHON_BIN);
  for (const bin of ["python", "python3"]) {
    if (!candidates.includes(bin)) candidates.push(bin);
  }
  const inputJson = JSON.stringify(payload);

  const attempt = (idx) => new Promise((resolve, reject) => {
    const bin = candidates[idx];
    let proc;
    try {
      proc = spawn(bin, [scriptPath], {
        cwd: __dirname,
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
        stdio: ["pipe", "pipe", "pipe"]
      });
    } catch (err) {
      if (err && err.code === "ENOENT" && idx + 1 < candidates.length) {
        attempt(idx + 1).then(resolve, reject);
        return;
      }
      reject(err || new Error("Failed to launch Python process."));
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch (_) {}
      reject(new Error("Process timed out."));
    }, timeoutMs);

    proc.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    proc.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    proc.on("error", (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (err && err.code === "ENOENT" && idx + 1 < candidates.length) {
        attempt(idx + 1).then(resolve, reject);
        return;
      }
      reject(err || new Error("Process failed to start."));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({ stdout, stderr, code });
    });
    proc.stdin.write(inputJson);
    proc.stdin.end();
  });

  return attempt(0);
}

async function sendSmtpEmail({ smtp, recipients = [], subject = "", body = "", replyTo = "" }) {
  const emailTargets = Array.from(new Set(
    (Array.isArray(recipients) ? recipients : []).map((r) => String(r || "").trim()).filter((r) => r.includes("@"))
  ));
  if (!smtp || !smtp.configured) {
    return {
      configured: false,
      attempted: emailTargets.length,
      sent: 0,
      failed: emailTargets.length,
      error: "Gmail / SMTP App Password is not configured yet."
    };
  }
  if (emailTargets.length === 0) {
    return { configured: true, attempted: 0, sent: 0, failed: 0, error: "No valid student email addresses found." };
  }
  const mailScript = path.join(__dirname, "SmartDataExtractor", "backend", "send_mail.py");
  if (!fs.existsSync(mailScript)) {
    return { configured: false, attempted: emailTargets.length, sent: 0, failed: emailTargets.length, error: "Email sender script missing." };
  }
  return runPythonJsonScript(mailScript, {
    smtpHost: smtp.host,
    smtpPort: smtp.port,
    smtpUser: smtp.senderEmail,
    smtpPass: smtp.pass,
    smtpTls: smtp.tls ? "1" : "0",
    fromEmail: smtp.senderEmail,
    fromName: smtp.fromName,
    recipients: emailTargets,
    subject,
    body,
    replyTo: replyTo || smtp.senderEmail
  }, 25000).then(({ stdout }) => {
    try {
      return JSON.parse(stdout.trim());
    } catch (_) {
      return { configured: true, attempted: emailTargets.length, sent: 0, failed: emailTargets.length, error: "Unexpected email sender response." };
    }
  }).catch((err) => ({
    configured: true,
    attempted: emailTargets.length,
    sent: 0,
    failed: emailTargets.length,
    error: err && /timed out/i.test(err.message) ? "SMTP connection timed out." : "Failed to launch email sender."
  }));
}

function buildAdminEmailPayload(adminId = "") {
  const smtp = resolveAdminSmtpConfig(adminId);
  const { pass: _hiddenPass, ...publicSmtp } = smtp;
  const sent = (Array.isArray(db.emailLogs) ? db.emailLogs : [])
    .slice()
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 80);
  return {
    smtpConfig: publicSmtp,
    sent
  };
}

function buildAdminDashboardPayload(adminId = "", paginationOpts = null) {
  const emailData = buildAdminEmailPayload(adminId);
  const usePagination = Boolean(
    paginationOpts &&
    (paginationOpts.page !== null || paginationOpts.limit !== null)
  );
  const page = usePagination ? Math.max(1, parseInt(paginationOpts.page, 10) || 1) : 1;
  const limit = usePagination ? Math.max(1, Math.min(500, parseInt(paginationOpts.limit, 10) || 50)) : 0;
  const slicePage = (arr) => {
    if (!usePagination) return arr;
    const start = (page - 1) * limit;
    return arr.slice(start, start + limit);
  };
  const allAdmins = db.admins.map((a) => ({
      id: a.id,
      name: a.name,
      username: a.username,
      collegeName: a.collegeName || "College Campus",
      role: "admin",
      assignedBy: a.assignedBy || "Sign-up",
      createdAt: a.createdAt
    }));
  const allDepartments = db.departments.map((d) => {
      const dName = d.name.trim().toLowerCase();
      const dCode = (d.code || "").trim().toLowerCase();
      return {
        id: d.id,
        name: d.name,
        code: d.code || "",
        createdBy: d.createdBy || "Admin",
        createdAt: d.createdAt,
        sectionCount: db.sections.filter((sec) => sec.departmentId === d.id).length,
        facultyCount: db.faculties.filter((f) =>
          f.departmentId === d.id ||
          (!f.departmentId && f.department && (
            f.department.trim().toLowerCase() === dName ||
            (dCode && f.department.trim().toLowerCase() === dCode)
          ))
        ).length,
        studentCount: db.students.filter((st) => st.departmentId === d.id).length
      };
    });
  const allSubjects = (Array.isArray(db.subjects) ? db.subjects : []).map((sub) => {
      const dept = sub.departmentId ? db.departments.find((d) => d.id === sub.departmentId) : null;
      return {
        id: sub.id,
        name: sub.name,
        code: sub.code || "",
        departmentId: dept ? dept.id : "",
        departmentName: dept ? dept.name : "",
        createdBy: sub.createdBy || "Admin",
        createdAt: sub.createdAt
      };
    });
  const allSections = db.sections.map((sec) => {
      const dept = db.departments.find((d) => d.id === sec.departmentId);
      return {
        id: sec.id,
        departmentId: sec.departmentId,
        departmentName: dept ? dept.name : "",
        name: sec.name,
        year: sec.year || "",
        semester: sec.semester || "",
        createdBy: sec.createdBy || "Admin",
        createdAt: sec.createdAt,
        studentCount: db.students.filter((st) => st.sectionId === sec.id).length
      };
    });
  const allFaculties = db.faculties.map(sanitizeFaculty);
  const allStudents = db.students
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map(sanitizeStudent);
  const allClasses = db.classes.map((c) => {
      const live = rooms.get(c.roomCode);
      return {
        id: c.id,
        name: c.name,
        roomCode: c.roomCode,
        facultyId: c.facultyId || null,
        facultyName: c.facultyName || "",
        active: c.active !== false,
        avgRating: c.avgRating || 0,
        totalReviews: c.totalReviews || 0,
        createdBy: c.createdBy,
        createdAt: c.createdAt,
        connectedCount: live ? getUniqueStudentCount(live) : 0,
        studentCount: db.students.filter((s) => s.roomCode === c.roomCode).length
      };
    });
  const payload = {
    admins: allAdmins,
    departments: allDepartments,
    subjects: allSubjects,
    sections: allSections,
    faculties: slicePage(allFaculties),
    students: slicePage(allStudents),
    classes: slicePage(allClasses),
    passwordResetRequests: (pruneExpiredResetRequests(), db.passwordResetRequests)
      .filter((r) => r.status === "pending")
      .slice()
      .sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0)),
    emailData
  };
  if (usePagination) {
    payload.pagination = {
      page,
      limit,
      totalStudents: allStudents.length,
      totalFaculties: allFaculties.length,
      totalClasses: allClasses.length,
      totalPages: Math.max(1, Math.ceil(Math.max(allStudents.length, allFaculties.length, allClasses.length) / limit))
    };
  }
  return payload;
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
    const isHtml = ext === ".html";
    const headers = {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": isHtml ? "no-store, no-cache, must-revalidate, private" : "public, max-age=300, must-revalidate",
      "Vary": "Accept-Encoding",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer"
    };
    if (isHtml) {
      headers["Pragma"] = "no-cache";
      headers["Expires"] = "0";
    } else {
      headers["ETag"] = etag;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
    }

    const acceptEnc = String(req.headers["accept-encoding"] || "");
    if (req.method === "HEAD") {
      res.writeHead(200, headers);
      res.end();
      return;
    }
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
  try {
  const safeUrlHost = isTrustedHostHeader(req.headers.host) ? req.headers.host : "localhost";
  const reqUrl = new URL(req.url, `http://${safeUrlHost}`);
  const pathname = reqUrl.pathname;

  if (pathname.startsWith("/api/") && !checkCsrfGuard(req)) {
    json(res, 403, { error: "Cross-origin state-changing request rejected." });
    return;
  }

  if (req.method === "GET" && pathname === "/health") {
    await ensureSupabaseReady();
    json(res, 200, {
      ok: true,
      rooms: rooms.size,
      persistence: supabaseSyncState.syncedOk ? "supabase" : "local_disk"
    });
    return;
  }

  if (pathname.startsWith("/api/")) {
    await ensureSupabaseReady();
    if (
      supabaseSyncState.enabled &&
      supabaseSyncState.hydrationError &&
      !supabaseSyncState.hydratedFromRemote &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method)
    ) {
      json(res, 503, { error: "Database synchronization unavailable. Please retry shortly." });
      return;
    }
  }

  // Room join / server metadata (active classes directory restricted to authenticated sessions)
  if (req.method === "GET" && pathname === "/api/info") {
    const reqRoomCode = (reqUrl.searchParams.get("room") || "").trim().toUpperCase();
    const adminAuth = verifyAdmin(req);
    const facAuth = verifyFacultyAccount(req);
    const stuAuth = verifyStudent(req);
    const isAuthenticated = Boolean(adminAuth || facAuth || stuAuth);

    if (!isAuthenticated) {
      const rl = consumeFixedWindowLimit(req, "info_probe", "", 60, 60000);
      if (!rl.allowed) {
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        json(res, 429, { error: "Too many metadata requests. Please wait a moment." });
        return;
      }
    }

    const room = reqRoomCode ? getRoom(reqRoomCode) : getRoom(defaultRoomCode);
    if (reqRoomCode && !room && isAuthenticated) {
      json(res, 404, { error: "Room not found." });
      return;
    }

    let visibleClasses = [];
    if (adminAuth || stuAuth) {
      visibleClasses = db.classes.filter((c) => c.active !== false).map((c) => ({
        roomCode: c.roomCode,
        name: c.name
      }));
    } else if (facAuth) {
      visibleClasses = db.classes
        .filter((c) => c.active !== false && c.facultyId === facAuth.facultyId)
        .map((c) => ({
          roomCode: c.roomCode,
          name: c.name
        }));
    }

    const origin = getRequestOrigin(req);
    const lanUrls = getLocalUrls(PORT);
    const safeRoomCode = room && (isAuthenticated || !reqRoomCode) ? room.roomCode : "";
    const safeClassName = room && isAuthenticated ? room.className : "";
    json(res, 200, {
      roomCode: safeRoomCode,
      className: safeClassName,
      defaultRoomCode: isAuthenticated ? defaultRoomCode : "",
      port: PORT,
      primaryUrl: safeRoomCode ? `${origin}/?room=${safeRoomCode}` : origin,
      networkUrls: lanUrls.map((u) => (safeRoomCode ? `${u}/?room=${safeRoomCode}` : u)),
      setupKeyRequired: Boolean(stripWrappingQuotes(process.env.ADMIN_SETUP_KEY)),
      classes: visibleClasses
    });
    return;
  }

  // Authenticated session introspection (strictly role-scoped when ?role= is supplied)
  if (req.method === "GET" && pathname === "/api/auth/me") {
    const reqRole = (reqUrl.searchParams.get("role") || "").trim().toLowerCase();
    const reqRoomCode = (reqUrl.searchParams.get("room") || "").trim().toUpperCase();
    const room = reqRoomCode ? getRoom(reqRoomCode) : null;
    const admin = (!reqRole || reqRole === "admin") ? verifyAdmin(req) : null;
    const facultyAcct = (!reqRole || reqRole === "faculty") ? verifyFacultyAccount(req) : null;
    const faculty = facultyAcct ? (room ? verifyFaculty(req, room) : facultyAcct) : null;
    const student = (!reqRole || reqRole === "student") ? verifyStudent(req) : null;
    const stuRecord = student ? db.students.find((s) => s.id === student.studentId) : null;
    json(res, 200, {
      admin: admin ? { id: admin.adminId, username: admin.username, name: admin.name, role: admin.role, collegeName: admin.collegeName } : null,
      faculty: faculty
        ? {
            ...sanitizeFaculty(faculty.faculty),
            id: faculty.facultyId,
            roomCode: room ? room.roomCode : (faculty.activeRoomCode || ""),
            className: room ? room.className : "",
            rooms: getFacultyRooms(faculty.facultyId),
            logs: getFacultyLogHistory(faculty.facultyId)
          }
        : null,
      student: stuRecord
        ? {
            ...sanitizeStudent(stuRecord),
            className: stuRecord.roomCode ? (getRoom(stuRecord.roomCode)?.className || "") : ""
          }
        : null
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/student/me") {
    const student = verifyStudent(req);
    if (!student) {
      json(res, 401, { error: "Student login required." });
      return;
    }
    const reqId = (reqUrl.searchParams.get("studentId") || reqUrl.searchParams.get("userId") || "").trim();
    const reqRoll = (reqUrl.searchParams.get("rollNo") || "").trim();
    if (reqId && reqId !== student.studentId) {
      json(res, 403, { error: "Access denied for another student's profile." });
      return;
    }
    if (reqRoll && normalizeRollNo(reqRoll) !== student.rollNo) {
      json(res, 403, { error: "Access denied for another student's roll number." });
      return;
    }
    const stuRecord = db.students.find((s) => s.id === student.studentId);
    if (!stuRecord) {
      json(res, 401, { error: "Student account not found." });
      return;
    }
    const joinedRoom = stuRecord.roomCode ? getRoom(stuRecord.roomCode) : null;
    json(res, 200, {
      ok: true,
      role: "student",
      student: {
        ...sanitizeStudent(stuRecord),
        className: joinedRoom ? joinedRoom.className : ""
      }
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/faculty/me") {
    const facAuth = verifyFacultyAccount(req);
    if (!facAuth) {
      json(res, 401, { error: "Faculty login required." });
      return;
    }
    const reqId = (reqUrl.searchParams.get("facultyId") || reqUrl.searchParams.get("userId") || "").trim();
    if (reqId && reqId !== facAuth.facultyId) {
      json(res, 403, { error: "Access denied for another faculty member's profile." });
      return;
    }
    const reqRoomCode = (reqUrl.searchParams.get("room") || "").trim().toUpperCase();
    const reqRoom = reqRoomCode ? getRoom(reqRoomCode) : null;
    if (reqRoomCode && (!reqRoom || reqRoom.facultyId !== facAuth.facultyId)) {
      json(res, 403, { error: "You are not assigned to this faculty room." });
      return;
    }
    const activeCode = reqRoom ? reqRoom.roomCode : (facAuth.activeRoomCode || "");
    const activeRoom = activeCode && getRoom(activeCode)?.facultyId === facAuth.facultyId ? getRoom(activeCode) : null;
    json(res, 200, {
      ok: true,
      role: "faculty",
      faculty: sanitizeFaculty(facAuth.faculty),
      roomCode: activeRoom ? activeRoom.roomCode : "",
      className: activeRoom ? activeRoom.className : "",
      rooms: getFacultyRooms(facAuth.facultyId),
      logs: getFacultyLogHistory(facAuth.facultyId)
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/admin/me") {
    const admin = verifyAdmin(req);
    if (!admin) {
      json(res, 401, { error: "Admin login required." });
      return;
    }
    const reqId = (reqUrl.searchParams.get("adminId") || reqUrl.searchParams.get("userId") || "").trim();
    if (reqId && reqId !== admin.adminId) {
      json(res, 403, { error: "Access denied for another admin profile." });
      return;
    }
    json(res, 200, {
      ok: true,
      role: "admin",
      admin: {
        id: admin.adminId,
        username: admin.username,
        name: admin.name,
        role: admin.role,
        collegeName: admin.collegeName
      }
    });
    return;
  }

  // Logout (revokes only the targeted role token unless role === "all" or unspecified on /api/auth/logout)
  if (req.method === "POST" && ["/api/auth/logout", "/api/admin/logout", "/api/faculty/logout", "/api/student/logout"].includes(pathname)) {
    try {
      const body = await parseJsonBody(req).catch(() => ({}));
      const role = typeof body.role === "string" ? body.role.trim().toLowerCase() : "";
      const logoutAll = pathname === "/api/auth/logout" && (!role || role === "all");
      const clearAdmin = pathname === "/api/admin/logout" || logoutAll || role === "admin";
      const clearFaculty = pathname === "/api/faculty/logout" || logoutAll || role === "faculty";
      const clearStudent = pathname === "/api/student/logout" || logoutAll || role === "student";

      if (clearAdmin) {
        const t = extractToken(req, "x-admin-token", COOKIE_ADMIN, body.adminToken);
        if (t) adminTokens.delete(hashToken(t));
        clearAuthCookie(res, req, COOKIE_ADMIN);
      }
      if (clearFaculty) {
        const t = extractToken(req, "x-faculty-token", COOKIE_FACULTY, body.facultyToken);
        if (t) {
          const tHash = hashToken(t);
          facultyTokens.delete(tHash);
          for (const r of rooms.values()) r.facultyTokens.delete(tHash);
          closeFacultyLogsByTokenHash(tHash, Date.now());
        }
        clearAuthCookie(res, req, COOKIE_FACULTY);
      }
      if (clearStudent) {
        const t = extractToken(req, "x-student-token", COOKIE_STUDENT, body.studentToken);
        if (t) studentTokens.delete(hashToken(t));
        clearAuthCookie(res, req, COOKIE_STUDENT);
      }
      saveDb();
      json(res, 200, { ok: true });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // HTTP Polling fallback snapshot endpoint (matches SSE snapshot schema)
  if (req.method === "GET" && pathname === "/api/snapshot") {
    const ctx = resolveRoomRequestContext(req, reqUrl);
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
    const ctx = resolveRoomRequestContext(req, reqUrl);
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
      const body = await parseJsonBody(req);
      const rawUser = requireString(body.username);
      const rate = checkAuthRateLimit(req, "admin_signup", rawUser || "");
      if (!rate.allowed) {
        json(res, 429, { error: "Too many signup attempts. Please wait a minute." });
        return;
      }
      if (db.admins.length > 0) {
        recordAuthFailure(rate);
        json(res, 403, { error: "Admin portal already initialized. Ask an existing Admin to assign your account." });
        return;
      }
      const setupKey = stripWrappingQuotes(process.env.ADMIN_SETUP_KEY);
      if (setupKey) {
        const suppliedKey = requireString(body.setupKey);
        if (!suppliedKey || !timingSafeEqualStr(suppliedKey.trim(), setupKey)) {
          recordAuthFailure(rate);
          json(res, 403, { error: "Valid Admin Setup Key is required to initialize Admin portal." });
          return;
        }
      } else if (!isLocalRequest(req)) {
        recordAuthFailure(rate);
        json(res, 403, { error: "Initial Admin setup without ADMIN_SETUP_KEY is only allowed from localhost." });
        return;
      }
      const name = validateName(body.name, 2, 60);
      const username = normalizeUsername(body.username);
      const passwordErr = validatePassword(body.password);
      if (!name) {
        json(res, 400, { error: "Name must be 2–60 characters." });
        return;
      }
      if (!username) {
        json(res, 400, { error: "Enter a valid username or email (3–64 characters, no spaces)." });
        return;
      }
      if (passwordErr) {
        json(res, 400, { error: passwordErr });
        return;
      }
      if (isUsernameTaken(username)) {
        json(res, 409, { error: "An account with that username/email already exists." });
        return;
      }
      clearAuthFailures(rate);
      const { salt, hash } = await hashPassword(body.password);
      const admin = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        username,
        role: "admin",
        collegeName: "College Campus",
        salt,
        hash,
        assignedBy: "Sign-up",
        createdAt: Date.now()
      };
      db.admins.push(admin);

      const now = Date.now();
      const token = crypto.randomBytes(32).toString("hex");
      adminTokens.set(hashToken(token), {
        adminId: admin.id,
        username: admin.username,
        name: admin.name,
        role: "admin",
        collegeName: admin.collegeName,
        createdAt: now,
        lastActivityAt: now,
        expiresAt: now + SESSION_TTL_MS,
        uaHash: getUaFingerprint(req)
      });
      await awaitWithTimeout(saveDb(), 2500);
      setAuthCookie(res, req, COOKIE_ADMIN, token);
      json(res, 201, {
        ok: true,
        token,
        admin: { id: admin.id, name: admin.name, username: admin.username, role: "admin", collegeName: admin.collegeName }
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/login") {
    try {
      const body = await parseJsonBody(req);
      const username = normalizeUsername(body.username);
      const password = requireString(body.password);
      const rate = checkAuthRateLimit(req, "admin_login", username || "");
      if (!rate.allowed) {
        json(res, 429, { error: "Too many login attempts. Please wait a minute." });
        return;
      }
      if (!username || !password || !password.trim()) {
        json(res, 400, { error: "Valid username/email and password are required." });
        return;
      }
      const idx = db.admins.findIndex((a) => String(a.username || "").trim().toLowerCase() === username);
      const admin = idx >= 0 ? db.admins[idx] : null;
      const valid = admin
        ? await verifyPassword(password, admin.salt, admin.hash)
        : ((await verifyPassword(password, DUMMY_SALT, DUMMY_HASH)) && false);
      if (!admin || !valid) {
        recordAuthFailure(rate);
        json(res, 401, { error: "Invalid username/email or password." });
        return;
      }
      clearAuthFailures(rate);
      const role = "admin";
      const collegeName = admin.collegeName || "College Campus";
      const now = Date.now();
      if (isSingleDeviceLoginEnabled()) {
        revokeSessionsForAdmin(admin.id);
      }
      const token = crypto.randomBytes(32).toString("hex");
      adminTokens.set(hashToken(token), {
        adminId: admin.id,
        username: admin.username,
        name: admin.name,
        role,
        collegeName,
        createdAt: now,
        lastActivityAt: now,
        expiresAt: now + SESSION_TTL_MS,
        uaHash: getUaFingerprint(req)
      });
      await awaitWithTimeout(saveDb(), 2500);
      setAuthCookie(res, req, COOKIE_ADMIN, token);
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
    const reqAdminId = (reqUrl.searchParams.get("adminId") || reqUrl.searchParams.get("userId") || "").trim();
    if (reqAdminId && reqAdminId !== admin.adminId) {
      json(res, 403, { error: "Admin ID does not match your authenticated account." });
      return;
    }
    const pageParam = reqUrl.searchParams.get("page");
    const limitParam = reqUrl.searchParams.get("limit");
    const paginationOpts = (pageParam !== null || limitParam !== null)
      ? { page: pageParam, limit: limitParam }
      : null;
    json(res, 200, buildAdminDashboardPayload(admin.adminId, paginationOpts));
    return;
  }

  // Admin creates another Admin account
  if (req.method === "POST" && pathname === "/api/admin/assign-admin") {
    try {
      const body = await parseJsonBody(req);
      const currentAdmin = requireAdmin(req, res, body.adminToken);
      if (!currentAdmin) return;
      const name = validateName(body.name, 2, 60);
      const rawCollege = requireString(body.collegeName);
      const collegeName = rawCollege && rawCollege.trim() ? rawCollege.trim().slice(0, 70) : "College Campus";
      const username = normalizeUsername(body.username);
      const passwordErr = validatePassword(body.password);
      if (!name) {
        json(res, 400, { error: "Name must be 2–60 characters." });
        return;
      }
      if (!username) {
        json(res, 400, { error: "Enter a valid username or email (3–64 characters, no spaces)." });
        return;
      }
      if (passwordErr) {
        json(res, 400, { error: passwordErr });
        return;
      }
      if (isUsernameTaken(username)) {
        json(res, 409, { error: "An account with this username/email already exists." });
        return;
      }
      const { salt, hash } = await hashPassword(body.password);
      const newAdmin = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        collegeName,
        username,
        role: "admin",
        salt,
        hash,
        assignedBy: currentAdmin.name,
        createdAt: Date.now()
      };
      db.admins.push(newAdmin);
      saveDb();
      json(res, 201, {
        ok: true,
        admin: { id: newAdmin.id, name, username, collegeName, role: "admin" },
        dashboard: buildAdminDashboardPayload()
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin removes another Admin account (cannot delete self or last remaining admin)
  const delAdminMatch = pathname.match(/^\/api\/admin\/admins\/([a-f0-9]+)$/);
  if (req.method === "DELETE" && delAdminMatch) {
    const currentAdmin = requireAdmin(req, res);
    if (!currentAdmin) return;
    if (delAdminMatch[1] === currentAdmin.adminId) {
      json(res, 400, { error: "You cannot delete your own active Admin account." });
      return;
    }
    if (db.admins.length <= 1) {
      json(res, 400, { error: "Cannot delete the only remaining Admin account." });
      return;
    }
    db.admins = db.admins.filter((a) => a.id !== delAdminMatch[1]);
    revokeSessionsForAdmin(delAdminMatch[1]);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin manages Faculties (unique username/email + securely hashed password)
  if (req.method === "POST" && pathname === "/api/admin/faculties") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const name = validateName(body.name, 2, 60);
      const rawDeptId = (requireString(body.departmentId) || "").trim();
      const rawDept = requireString(body.department);
      let departmentId = "";
      let department = rawDept && rawDept.trim() ? rawDept.trim().slice(0, 50) : "General";
      if (rawDeptId) {
        const deptObj = db.departments.find((d) => d.id === rawDeptId);
        if (!deptObj) {
          json(res, 404, { error: "Selected department not found." });
          return;
        }
        departmentId = deptObj.id;
        department = deptObj.name;
      } else if (rawDept && rawDept.trim()) {
        const q = rawDept.trim().toLowerCase();
        const matchedDept = db.departments.find((d) => d.name.toLowerCase() === q || (d.code && d.code.toLowerCase() === q));
        if (matchedDept) {
          departmentId = matchedDept.id;
          department = matchedDept.name;
        }
      }
      const username = normalizeUsername(body.username);
      const passwordErr = validatePassword(body.password);
      if (!name) {
        json(res, 400, { error: "Faculty name must be 2–60 characters." });
        return;
      }
      if (!username) {
        json(res, 400, { error: "Enter a valid faculty username or email (3–64 characters, no spaces)." });
        return;
      }
      if (passwordErr) {
        json(res, 400, { error: passwordErr });
        return;
      }
      if (isUsernameTaken(username)) {
        json(res, 409, { error: "An account with this username/email already exists." });
        return;
      }
      const semCheck = normalizeSemester(body.semester);
      if (!semCheck.valid) {
        json(res, 400, { error: "Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." });
        return;
      }
      const { salt, hash } = await hashPassword(body.password);
      const fac = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        departmentId,
        department,
        subjects: normalizeSubjects(body.subjects),
        year: normalizeYear(body.year),
        semester: semCheck.value,
        username,
        createdBy: admin.name,
        salt,
        hash,
        createdAt: Date.now()
      };
      db.faculties.push(fac);
      saveDb();
      json(res, 201, { ok: true, faculty: sanitizeFaculty(fac), dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const delFacMatch = pathname.match(/^\/api\/admin\/faculties\/([a-f0-9]+)$/);
  if ((req.method === "PUT" || req.method === "PATCH") && delFacMatch) {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const target = db.faculties.find((f) => f.id === delFacMatch[1]);
      if (!target) {
        json(res, 404, { error: "Faculty not found." });
        return;
      }
      if (body.name !== undefined) {
        const nextName = validateName(body.name, 2, 60);
        if (!nextName) {
          json(res, 400, { error: "Faculty name must be 2–60 characters." });
          return;
        }
        target.name = nextName;
      }
      let usernameChanged = false;
      if (body.username !== undefined) {
        const nextUser = normalizeUsername(body.username);
        if (!nextUser) {
          json(res, 400, { error: "Enter a valid faculty username or email (3–64 characters, no spaces)." });
          return;
        }
        if (isUsernameTaken(nextUser, target.id)) {
          json(res, 409, { error: "An account with this username/email already exists." });
          return;
        }
        usernameChanged = target.username !== nextUser;
        target.username = nextUser;
      }
      if (body.departmentId !== undefined) {
        const nextDeptId = (requireString(body.departmentId) || "").trim();
        if (nextDeptId) {
          const deptObj = db.departments.find((d) => d.id === nextDeptId);
          if (!deptObj) {
            json(res, 404, { error: "Selected department not found." });
            return;
          }
          target.departmentId = deptObj.id;
          target.department = deptObj.name;
        } else {
          target.departmentId = "";
          if (body.department !== undefined) {
            const rawD = requireString(body.department);
            target.department = rawD && rawD.trim() ? rawD.trim().slice(0, 50) : "General";
          } else {
            target.department = "General";
          }
        }
      } else if (body.department !== undefined) {
        const rawD = requireString(body.department);
        const textDept = rawD && rawD.trim() ? rawD.trim().slice(0, 50) : "General";
        const matched = db.departments.find((d) => d.name.toLowerCase() === textDept.toLowerCase() || (d.code && d.code.toLowerCase() === textDept.toLowerCase()));
        target.departmentId = matched ? matched.id : "";
        target.department = matched ? matched.name : textDept;
      }

      if (body.subjects !== undefined) {
        target.subjects = normalizeSubjects(body.subjects);
      }

      if (body.year !== undefined) {
        target.year = normalizeYear(body.year);
      }

      if (body.semester !== undefined) {
        const semCheck = normalizeSemester(body.semester);
        if (!semCheck.valid) {
          json(res, 400, { error: "Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." });
          return;
        }
        target.semester = semCheck.value;
      }

      let passwordChanged = false;
      if (body.password !== undefined && String(body.password).length > 0) {
        const passwordErr = validatePassword(body.password);
        if (passwordErr) {
          json(res, 400, { error: passwordErr });
          return;
        }
        const { salt, hash } = await hashPassword(body.password);
        target.salt = salt;
        target.hash = hash;
        passwordChanged = true;
      }

      target.updatedAt = Date.now();
      target.updatedBy = admin.name;

      for (const cls of db.classes) {
        if (cls.facultyId === target.id) cls.facultyName = target.name;
      }
      for (const r of rooms.values()) {
        if (r.facultyId === target.id) r.facultyName = target.name;
      }

      if (passwordChanged || usernameChanged) {
        revokeSessionsForFaculty(target.id);
      } else {
        for (const meta of facultyTokens.values()) {
          if (meta.facultyId === target.id) {
            meta.name = target.name;
            meta.username = target.username;
          }
        }
      }

      saveDb();
      json(res, 200, { ok: true, faculty: sanitizeFaculty(target), dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "DELETE" && delFacMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const targetFac = db.faculties.find((f) => f.id === delFacMatch[1]);
    if (!targetFac) {
      json(res, 404, { error: "Faculty account not found." });
      return;
    }
    db.faculties = db.faculties.filter((f) => f.id !== targetFac.id);
    for (const cls of db.classes) {
      if (cls.facultyId === targetFac.id) {
        cls.facultyId = "";
        cls.facultyName = "Unassigned";
      }
    }
    for (const room of rooms.values()) {
      if (room.facultyId === targetFac.id) {
        room.facultyId = null;
        room.facultyName = "Unassigned";
        for (const [clientRes, meta] of room.clients.entries()) {
          if (meta && meta.isFaculty && meta.clientId === targetFac.id) {
            try { clientRes.end(); } catch (_) {}
            room.clients.delete(clientRes);
          }
        }
      }
    }
    revokeSessionsForFaculty(targetFac.id);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin creates a Session (creates live Room + assigns registered Faculty)
  if (req.method === "POST" && pathname === "/api/admin/classes") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const name = validateName(body.name, 2, 70);
      if (!name) {
        json(res, 400, { error: "Session name must be 2–70 characters (e.g. CSD-301 DBMS)." });
        return;
      }
      const rawRoomCode = body.roomCode === undefined ? "" : requireString(body.roomCode);
      if (rawRoomCode === null) {
        json(res, 400, { error: "Invalid room code." });
        return;
      }
      let roomCode = rawRoomCode.trim().toUpperCase();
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

      const facultyId = requireString(body.facultyId)?.trim() || "";
      if (!facultyId) {
        json(res, 400, { error: "Select an assigned Faculty account for this session." });
        return;
      }
      const matchedFac = db.faculties.find((f) => f.id === facultyId);
      if (!matchedFac) {
        json(res, 404, { error: "Selected Faculty account was not found." });
        return;
      }

      const cls = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        roomCode,
        facultyId: matchedFac.id,
        facultyName: matchedFac.name,
        active: true,
        createdBy: admin.name,
        createdAt: Date.now()
      };
      db.classes.unshift(cls);
      rooms.set(roomCode, createRoomState(roomCode, matchedFac.id, name, matchedFac.name));
      defaultRoomCode = roomCode;
      saveDb();

      json(res, 201, {
        ok: true,
        classSession: { ...cls, connectedCount: 0, studentCount: 0 },
        dashboard: buildAdminDashboardPayload()
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const delClassMatch = pathname.match(/^\/api\/admin\/classes\/([A-Z0-9]+)$/);
  if (req.method === "DELETE" && delClassMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const code = delClassMatch[1];
    const doomed = rooms.get(code);
    if (doomed) {
      closeRoomForStudents(doomed, "This session was closed by the Admin.");
      for (const r of doomed.resources || []) {
        if (r && r.storedName) {
          fs.promises.unlink(path.join(UPLOADS_DIR, r.storedName)).catch(() => {});
          deleteResourceBlob(r.storedName);
        }
      }
    }
    db.classes = db.classes.filter((c) => c.roomCode !== code);
    rooms.delete(code);
    if (defaultRoomCode === code) {
      defaultRoomCode = db.classes[0]?.roomCode || randomRoomCode();
      if (!rooms.has(defaultRoomCode)) {
        rooms.set(defaultRoomCode, createRoomState(defaultRoomCode, null, "Live Lecture"));
      }
    }
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin CRUD for Departments & Sections (inside Admin -> Students Info)
  if (req.method === "POST" && pathname === "/api/admin/departments") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const name = validateName(body.name, 2, 60);
      const code = (requireString(body.code) || "").trim().toUpperCase().slice(0, 16);
      if (!name) {
        json(res, 400, { error: "Department name must be 2–60 characters." });
        return;
      }
      if (db.departments.some((d) => d.name.toLowerCase() === name.toLowerCase() || (code && d.code && d.code.toUpperCase() === code))) {
        json(res, 409, { error: "A department with this name or code already exists." });
        return;
      }
      const department = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        code,
        createdBy: admin.name,
        createdAt: Date.now()
      };
      db.departments.push(department);
      saveDb();
      json(res, 201, { ok: true, department, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const deptMatch = pathname.match(/^\/api\/admin\/departments\/([a-f0-9]+)$/);
  if (req.method === "PUT" && deptMatch) {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const dept = db.departments.find((d) => d.id === deptMatch[1]);
      if (!dept) {
        json(res, 404, { error: "Department not found." });
        return;
      }
      const name = body.name !== undefined ? validateName(body.name, 2, 60) : dept.name;
      const code = body.code !== undefined ? (requireString(body.code) || "").trim().toUpperCase().slice(0, 16) : (dept.code || "");
      if (!name) {
        json(res, 400, { error: "Department name must be 2–60 characters." });
        return;
      }
      if (db.departments.some((d) => d.id !== dept.id && (d.name.toLowerCase() === name.toLowerCase() || (code && d.code && d.code.toUpperCase() === code)))) {
        json(res, 409, { error: "Another department with this name or code already exists." });
        return;
      }
      dept.name = name;
      dept.code = code;
      for (const f of db.faculties) {
        if (f.departmentId === dept.id) f.department = dept.name;
      }
      saveDb();
      json(res, 200, { ok: true, department: dept, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "DELETE" && deptMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const dept = db.departments.find((d) => d.id === deptMatch[1]);
    if (!dept) {
      json(res, 404, { error: "Department not found." });
      return;
    }
    db.departments = db.departments.filter((d) => d.id !== dept.id);
    db.sections = db.sections.filter((s) => s.departmentId !== dept.id);
    if (Array.isArray(db.subjects)) {
      for (const sub of db.subjects) {
        if (sub.departmentId === dept.id) sub.departmentId = "";
      }
    }
    for (const stu of db.students) {
      if (stu.departmentId === dept.id) {
        stu.departmentId = "";
        stu.sectionId = "";
      }
    }
    for (const f of db.faculties) {
      if (f.departmentId === dept.id) {
        f.departmentId = "";
        f.department = "General";
      }
    }
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin CRUD for Subjects
  if (req.method === "POST" && pathname === "/api/admin/subjects") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const name = validateName(body.name, 2, 60);
      const code = (requireString(body.code) || "").trim().toUpperCase().slice(0, 20);
      const departmentId = (requireString(body.departmentId) || "").trim();
      if (!name) {
        json(res, 400, { error: "Subject name must be 2–60 characters." });
        return;
      }
      let linkedDeptId = "";
      if (departmentId) {
        const dept = db.departments.find((d) => d.id === departmentId);
        if (!dept) {
          json(res, 404, { error: "Selected department not found." });
          return;
        }
        linkedDeptId = dept.id;
      }
      if (!Array.isArray(db.subjects)) db.subjects = [];
      if (db.subjects.some((s) =>
        s.name.toLowerCase() === name.toLowerCase() &&
        (s.departmentId || "") === linkedDeptId
      )) {
        json(res, 409, { error: "A subject with this name already exists." });
        return;
      }
      const subject = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        code,
        departmentId: linkedDeptId,
        createdBy: admin.name,
        createdAt: Date.now()
      };
      db.subjects.push(subject);
      saveDb();
      json(res, 201, { ok: true, subject, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const subjectMatch = pathname.match(/^\/api\/admin\/subjects\/([a-f0-9]+)$/);
  if (req.method === "PUT" && subjectMatch) {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      if (!Array.isArray(db.subjects)) db.subjects = [];
      const sub = db.subjects.find((s) => s.id === subjectMatch[1]);
      if (!sub) {
        json(res, 404, { error: "Subject not found." });
        return;
      }
      const name = body.name !== undefined ? validateName(body.name, 2, 60) : sub.name;
      const code = body.code !== undefined ? (requireString(body.code) || "").trim().toUpperCase().slice(0, 20) : (sub.code || "");
      let linkedDeptId = sub.departmentId || "";
      if (body.departmentId !== undefined) {
        const nextDeptId = (requireString(body.departmentId) || "").trim();
        if (nextDeptId) {
          const dept = db.departments.find((d) => d.id === nextDeptId);
          if (!dept) {
            json(res, 404, { error: "Selected department not found." });
            return;
          }
          linkedDeptId = dept.id;
        } else {
          linkedDeptId = "";
        }
      }
      if (!name) {
        json(res, 400, { error: "Subject name must be 2–60 characters." });
        return;
      }
      if (db.subjects.some((s) =>
        s.id !== sub.id &&
        s.name.toLowerCase() === name.toLowerCase() &&
        (s.departmentId || "") === linkedDeptId
      )) {
        json(res, 409, { error: "Another subject with this name already exists." });
        return;
      }
      sub.name = name;
      sub.code = code;
      sub.departmentId = linkedDeptId;
      saveDb();
      json(res, 200, { ok: true, subject: sub, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "DELETE" && subjectMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    if (!Array.isArray(db.subjects)) db.subjects = [];
    const sub = db.subjects.find((s) => s.id === subjectMatch[1]);
    if (!sub) {
      json(res, 404, { error: "Subject not found." });
      return;
    }
    db.subjects = db.subjects.filter((s) => s.id !== sub.id);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/sections") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const departmentId = (requireString(body.departmentId) || "").trim();
      const dept = db.departments.find((d) => d.id === departmentId);
      if (!dept) {
        json(res, 404, { error: "Department not found." });
        return;
      }
      const name = validateName(body.name, 1, 40);
      if (!name) {
        json(res, 400, { error: "Section name must be 1–40 characters." });
        return;
      }
      const year = normalizeYear(body.year);
      const semCheck = normalizeSemester(body.semester);
      if (!semCheck.valid) {
        json(res, 400, { error: "Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." });
        return;
      }
      const semester = semCheck.value;
      if (db.sections.some((s) =>
        s.departmentId === dept.id &&
        s.name.toLowerCase() === name.toLowerCase() &&
        normalizeYear(s.year || "").toLowerCase() === year.toLowerCase() &&
        normalizeSemester(s.semester || "").value.toLowerCase() === semester.toLowerCase()
      )) {
        json(res, 409, { error: "This section already exists in the selected department." });
        return;
      }
      const section = {
        id: crypto.randomBytes(6).toString("hex"),
        departmentId: dept.id,
        name,
        year,
        semester,
        createdBy: admin.name,
        createdAt: Date.now()
      };
      db.sections.push(section);
      saveDb();
      json(res, 201, { ok: true, section, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  const secMatch = pathname.match(/^\/api\/admin\/sections\/([a-f0-9]+)$/);
  if (req.method === "PUT" && secMatch) {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const sec = db.sections.find((s) => s.id === secMatch[1]);
      if (!sec) {
        json(res, 404, { error: "Section not found." });
        return;
      }
      const name = body.name !== undefined ? validateName(body.name, 1, 40) : sec.name;
      if (!name) {
        json(res, 400, { error: "Section name must be 1–40 characters." });
        return;
      }
      const nextYear = body.year !== undefined ? normalizeYear(body.year) : normalizeYear(sec.year || "");
      let nextSemester = normalizeSemester(sec.semester || "").value;
      if (body.semester !== undefined) {
        const semCheck = normalizeSemester(body.semester);
        if (!semCheck.valid) {
          json(res, 400, { error: "Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." });
          return;
        }
        nextSemester = semCheck.value;
      }
      if (db.sections.some((s) =>
        s.id !== sec.id &&
        s.departmentId === sec.departmentId &&
        s.name.toLowerCase() === name.toLowerCase() &&
        normalizeYear(s.year || "").toLowerCase() === nextYear.toLowerCase() &&
        normalizeSemester(s.semester || "").value.toLowerCase() === nextSemester.toLowerCase()
      )) {
        json(res, 409, { error: "Another section with this name exists in the department." });
        return;
      }
      sec.name = name;
      sec.year = nextYear;
      sec.semester = nextSemester;
      if (body.semester !== undefined) {
        for (const stu of db.students) {
          if (stu.sectionId === sec.id) {
            stu.semester = nextSemester;
          }
        }
      }
      saveDb();
      json(res, 200, { ok: true, section: sec, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "DELETE" && secMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const sec = db.sections.find((s) => s.id === secMatch[1]);
    if (!sec) {
      json(res, 404, { error: "Section not found." });
      return;
    }
    db.sections = db.sections.filter((s) => s.id !== sec.id);
    for (const stu of db.students) {
      if (stu.sectionId === sec.id) {
        stu.sectionId = "";
      }
    }
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin registers Students (unique rollNo + unique username/email + hashed password)
  if (req.method === "POST" && pathname === "/api/admin/students") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const roomCode = body.roomCode !== undefined
        ? (requireString(body.roomCode) || "").trim().toUpperCase()
        : "";
      const result = await createStudentAccount({
        rawRoll: requireString(body.rollNo),
        rawName: body.name,
        rawUsername: body.username,
        rawPassword: body.password,
        roomCode,
        departmentId: (requireString(body.departmentId) || "").trim(),
        sectionId: (requireString(body.sectionId) || "").trim(),
        year: body.year !== undefined ? String(body.year) : "",
        semester: body.semester !== undefined ? String(body.semester) : "",
        createdBy: admin.name,
        createdByRole: "Admin"
      });
      if (result.error) {
        json(res, result.status, { error: result.error });
        return;
      }
      saveDb();
      const targetRoom = roomCode ? getRoom(roomCode) : null;
      if (targetRoom) {
        broadcastSnapshot(targetRoom);
        broadcast(targetRoom, "presence", (_cid, fac) => buildPresencePayload(targetRoom, fac));
      }
      json(res, 201, { ok: true, student: sanitizeStudent(result.student), dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin updates a Student's details (name, username, password, rollNo, departmentId, sectionId, roomCode)
  const stuItemMatch = pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)$/);
  if ((req.method === "PUT" || req.method === "PATCH") && stuItemMatch) {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const target = db.students.find((s) => s.id === stuItemMatch[1]);
      if (!target) {
        json(res, 404, { error: "Student not found." });
        return;
      }

      if (body.name !== undefined) {
        const nextName = validateName(body.name, 2, 60);
        if (!nextName) {
          json(res, 400, { error: "Student name must be 2–60 characters." });
          return;
        }
        target.name = nextName;
      }

      let usernameChanged = false;
      if (body.username !== undefined) {
        const nextUser = normalizeUsername(body.username);
        if (!nextUser) {
          json(res, 400, { error: "Enter a valid student username or email (3–64 characters, no spaces)." });
          return;
        }
        if (isUsernameTaken(nextUser, target.id)) {
          json(res, 409, { error: "An account with this username/email already exists." });
          return;
        }
        usernameChanged = target.username !== nextUser;
        target.username = nextUser;
      }

      if (body.rollNo !== undefined) {
        const nextRoll = normalizeRollNo(requireString(body.rollNo));
        if (!isValidRollNo(nextRoll)) {
          json(res, 400, { error: "Enter a valid Roll No (2–20 letters/numbers, e.g. 23CSD041)." });
          return;
        }
        if (db.students.some((s) => s.id !== target.id && s.rollNo === nextRoll)) {
          json(res, 409, { error: `Student with Roll No ${nextRoll} is already registered.` });
          return;
        }
        target.rollNo = nextRoll;
      }

      if (body.roomCode !== undefined) {
        const nextRoom = (requireString(body.roomCode) || "").trim().toUpperCase();
        if (nextRoom && !getRoom(nextRoom)) {
          json(res, 404, { error: "Assigned session room not found." });
          return;
        }
        target.roomCode = nextRoom;
      }

      if (body.sectionId !== undefined || body.departmentId !== undefined) {
        const nextSecId = body.sectionId !== undefined ? (requireString(body.sectionId) || "").trim() : (target.sectionId || "");
        let nextDeptId = body.departmentId !== undefined ? (requireString(body.departmentId) || "").trim() : (target.departmentId || "");
        if (nextSecId) {
          const sec = db.sections.find((x) => x.id === nextSecId);
          if (!sec) {
            json(res, 404, { error: "Selected section not found." });
            return;
          }
          nextDeptId = sec.departmentId;
        } else if (nextDeptId && !db.departments.some((d) => d.id === nextDeptId)) {
          json(res, 404, { error: "Selected department not found." });
          return;
        }
        target.departmentId = nextDeptId;
        target.sectionId = nextSecId;
      }

      if (body.subjects !== undefined) {
        target.subjects = normalizeSubjects(body.subjects);
      }

      if (body.year !== undefined) {
        target.year = normalizeYear(body.year);
      }

      if (body.semester !== undefined) {
        const semCheck = normalizeSemester(body.semester);
        if (!semCheck.valid) {
          json(res, 400, { error: "Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." });
          return;
        }
        target.semester = semCheck.value;
      }

      let passwordChanged = false;
      if (body.password !== undefined && String(body.password).length > 0) {
        const passwordErr = validatePassword(body.password);
        if (passwordErr) {
          json(res, 400, { error: passwordErr });
          return;
        }
        const { salt, hash } = await hashPassword(body.password);
        target.salt = salt;
        target.hash = hash;
        target.passwordUpdatedAt = Date.now();
        target.passwordUpdatedBy = admin.name;
        passwordChanged = true;
      }

      target.updatedAt = Date.now();
      target.updatedBy = admin.name;

      // Update active session tokens metadata (or revoke if password/username changed)
      if (passwordChanged || usernameChanged) {
        revokeSessionsForStudent(target.id);
        for (const reqItem of db.passwordResetRequests) {
          if (reqItem.studentId === target.id && reqItem.status === "pending") {
            reqItem.status = "resolved";
            reqItem.resolvedAt = Date.now();
            reqItem.resolvedBy = admin.name;
          }
        }
      } else {
        for (const meta of studentTokens.values()) {
          if (meta.studentId === target.id) {
            meta.name = target.name;
            meta.username = target.username;
            meta.rollNo = target.rollNo;
          }
        }
      }

      saveDb();
      json(res, 200, { ok: true, student: sanitizeStudent(target), dashboard: buildAdminDashboardPayload(admin.adminId) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin deletes a Student from the database
  const delStuMatch = pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)$/);
  if (req.method === "DELETE" && delStuMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const target = db.students.find((s) => s.id === delStuMatch[1]);
    if (!target) {
      json(res, 404, { error: "Student not found." });
      return;
    }
    db.students = db.students.filter((s) => s.id !== target.id);
    db.passwordResetRequests = db.passwordResetRequests.filter((r) => r.studentId !== target.id);
    revokeSessionsForStudent(target.id);
    for (const r of rooms.values()) {
      for (const [clientRes, meta] of r.clients.entries()) {
        if (!meta.isFaculty && meta.rollNo === target.rollNo) {
          try {
            sendSse(clientRes, "kicked", {
              rollNo: target.rollNo,
              reason: "Your student account was deleted by an Admin."
            });
            clientRes.end();
          } catch (_) {}
          r.clients.delete(clientRes);
        }
      }
      if (r.pollPresence) r.pollPresence.delete(target.id);
      r.items = r.items.filter((it) => it.rollNo !== target.rollNo);
    }
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin resets / changes a Student's password and resolves pending reset notifications
  const resetStuPassMatch = pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)\/reset-password$/);
  if (req.method === "POST" && resetStuPassMatch) {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const target = db.students.find((s) => s.id === resetStuPassMatch[1]);
      if (!target) {
        json(res, 404, { error: "Student not found." });
        return;
      }
      const passwordErr = validatePassword(body.newPassword);
      if (passwordErr) {
        json(res, 400, { error: passwordErr });
        return;
      }
      const { salt, hash } = await hashPassword(body.newPassword);
      target.salt = salt;
      target.hash = hash;
      target.passwordUpdatedAt = Date.now();
      target.passwordUpdatedBy = admin.name;
      revokeSessionsForStudent(target.id);
      const now = Date.now();
      for (const reqItem of db.passwordResetRequests) {
        if (reqItem.studentId === target.id && reqItem.status === "pending") {
          reqItem.status = "resolved";
          reqItem.resolvedAt = now;
          reqItem.resolvedBy = admin.name;
        }
      }
      saveDb();
      json(res, 200, { ok: true, student: sanitizeStudent(target), dashboard: buildAdminDashboardPayload(admin.adminId) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin Email Config & Delivery History (Real Gmail / SMTP Inbox Delivery)
  if (req.method === "GET" && pathname === "/api/admin/email-config") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    json(res, 200, { ok: true, ...buildAdminEmailPayload(admin.adminId) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/email-config") {
    try {
      const body = await parseJsonBody(req);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const senderEmail = normalizeUsername(body.senderEmail || admin.username);
      if (!senderEmail || !senderEmail.includes("@")) {
        json(res, 400, { error: "Enter a valid sender email address (e.g. yourname@gmail.com)." });
        return;
      }
      const rawPass = requireString(body.appPassword);
      const appPassword = rawPass ? rawPass.trim() : "";
      if (appPassword.length < 4 || appPassword.length > 128) {
        json(res, 400, { error: "Enter a valid Gmail / SMTP App Password." });
        return;
      }
      const rawHost = body.smtpHost !== undefined ? String(body.smtpHost).trim() : "";
      const defaultHost = senderEmail.endsWith("@gmail.com") || senderEmail.endsWith("@googlemail.com")
        ? "smtp.gmail.com"
        : "smtp.gmail.com";
      const host = rawHost || defaultHost;
      if (!isValidSmtpHost(host)) {
        json(res, 400, { error: "Enter a valid SMTP hostname (e.g. smtp.gmail.com)." });
        return;
      }
      const port = body.smtpPort !== undefined && String(body.smtpPort).trim() ? Number(body.smtpPort) : 587;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        json(res, 400, { error: "SMTP port must be between 1 and 65535 (e.g. 587)." });
        return;
      }
      await assertSafeSmtpTarget(host, port);
      const tls = body.smtpTls !== false;
      adminSmtpConfigs.set(admin.adminId, {
        host,
        port,
        tls,
        user: senderEmail,
        pass: appPassword,
        updatedAt: Date.now()
      });
      json(res, 200, { ok: true, ...buildAdminEmailPayload(admin.adminId) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "DELETE" && pathname === "/api/admin/email-config") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    adminSmtpConfigs.delete(admin.adminId);
    json(res, 200, { ok: true, ...buildAdminEmailPayload(admin.adminId) });
    return;
  }

  // Admin sends real email directly to students' Gmail / email accounts
  if (req.method === "POST" && pathname === "/api/admin/send-email") {
    try {
      const body = await parseJsonBody(req, 64 * 1024);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const scope = String(body.scope || "all").trim().toLowerCase();
      if (!["all", "group", "selected"].includes(scope)) {
        json(res, 400, { error: "Invalid email recipient scope." });
        return;
      }
      const subject = validateName(body.subject, 2, 140);
      if (!subject) {
        json(res, 400, { error: "Email subject must be 2–140 characters." });
        return;
      }
      const rawBody = requireString(body.body);
      const emailBody = rawBody ? rawBody.trim().slice(0, 4000) : "";
      if (emailBody.length < 2) {
        json(res, 400, { error: "Email message must be at least 2 characters." });
        return;
      }

      let targets = [];
      let groupLabel = "";
      let recipientLabels = [];

      if (scope === "all") {
        targets = db.students.slice();
        if (targets.length === 0) {
          json(res, 400, { error: "No students registered yet." });
          return;
        }
        groupLabel = "All Students";
      } else if (scope === "group") {
        const deptId = (requireString(body.departmentId) || "").trim();
        const sectionId = (requireString(body.sectionId) || "").trim();
        const yearFilter = body.year !== undefined && String(body.year).trim() ? normalizeYear(body.year) : "";
        let semFilter = "";
        if (body.semester !== undefined && String(body.semester).trim()) {
          const semCheck = normalizeSemester(body.semester);
          if (!semCheck.valid) {
            json(res, 400, { error: "Semester filter must be 1 or 2." });
            return;
          }
          semFilter = semCheck.value;
        }
        if (!deptId && !sectionId && !yearFilter && !semFilter) {
          json(res, 400, { error: "Select at least one group filter (Department, Year, Semester, or Section)." });
          return;
        }
        targets = db.students.filter((stu) => {
          const eff = getStudentEffectiveMeta(stu);
          if (deptId && stu.departmentId !== deptId) return false;
          if (sectionId && stu.sectionId !== sectionId) return false;
          if (yearFilter && eff.year.toLowerCase() !== yearFilter.toLowerCase()) return false;
          if (semFilter && eff.semester.toLowerCase() !== semFilter.toLowerCase()) return false;
          return true;
        });
        if (targets.length === 0) {
          json(res, 400, { error: "No students matched the selected group filters." });
          return;
        }
        const parts = [];
        if (deptId) {
          const dObj = db.departments.find((d) => d.id === deptId);
          if (dObj) parts.push(dObj.name);
        }
        if (yearFilter) parts.push(yearFilter);
        if (semFilter) parts.push(semFilter);
        if (sectionId) {
          const sObj = db.sections.find((s) => s.id === sectionId);
          if (sObj) parts.push(sObj.name);
        }
        groupLabel = parts.join(" · ") || "Filtered Group";
      } else {
        const rawIds = Array.isArray(body.studentIds) ? body.studentIds.map((x) => String(x || "").trim()).filter(Boolean) : [];
        const rawRolls = Array.isArray(body.rollNos) ? body.rollNos.map((x) => normalizeRollNo(x)).filter(Boolean) : [];
        const idSet = new Set(rawIds);
        const rollSet = new Set(rawRolls);
        targets = db.students.filter((stu) => idSet.has(stu.id) || rollSet.has(stu.rollNo));
        if (targets.length === 0) {
          json(res, 400, { error: "Select at least one student recipient." });
          return;
        }
      }

      const emailRecipients = targets.filter((s) => String(s.username || "").includes("@"));
      const skippedNonEmail = targets.length - emailRecipients.length;
      if (emailRecipients.length === 0) {
        json(res, 400, { error: "None of the selected students have a valid Gmail/email address registered." });
        return;
      }

      const smtp = resolveAdminSmtpConfig(admin.adminId, {
        senderEmail: typeof body.senderEmail === "string" ? body.senderEmail.trim() : undefined,
        appPassword: typeof body.appPassword === "string" ? body.appPassword.trim() : undefined,
        smtpHost: typeof body.smtpHost === "string" ? body.smtpHost.trim() : undefined,
        smtpPort: body.smtpPort,
        smtpTls: body.smtpTls
      });
      if (!smtp.configured) {
        json(res, 400, {
          error: "Enter your Gmail / email App Password in Sender Email Settings (or set SMTP_USER & SMTP_PASS in .env) to deliver emails to students' inboxes."
        });
        return;
      }
      await assertSafeSmtpTarget(smtp.host, smtp.port);

      const smtpResult = await sendSmtpEmail({
        smtp,
        recipients: emailRecipients.map((s) => s.username),
        subject,
        body: emailBody,
        replyTo: smtp.senderEmail
      });

      if (!smtpResult.sent || smtpResult.sent === 0) {
        json(res, 502, {
          error: smtpResult.error || "Failed to deliver email via SMTP. Verify your Gmail address and App Password."
        });
        return;
      }

      if (scope === "selected") {
        recipientLabels = emailRecipients.slice(0, 6).map((s) => `${s.rollNo} · ${s.username}`);
        if (emailRecipients.length > 6) recipientLabels.push(`+${emailRecipients.length - 6} more`);
      } else {
        recipientLabels = [`${groupLabel} (${emailRecipients.length})`];
      }

      const logEntry = {
        id: crypto.randomBytes(6).toString("hex"),
        fromEmail: smtp.senderEmail,
        senderName: admin.name,
        scope,
        recipientSummary: recipientLabels.join(", "),
        recipientCount: emailRecipients.length,
        sent: smtpResult.sent,
        failed: smtpResult.failed || 0,
        skippedNonEmail,
        subject,
        bodyPreview: emailBody.slice(0, 260),
        createdAt: Date.now()
      };
      db.emailLogs.unshift(logEntry);
      if (db.emailLogs.length > 200) db.emailLogs.length = 200;
      saveDb();

      json(res, 200, {
        ok: true,
        sent: smtpResult.sent,
        attempted: smtpResult.attempted,
        failed: smtpResult.failed || 0,
        skippedNonEmail,
        fromEmail: smtp.senderEmail,
        emailData: buildAdminEmailPayload(admin.adminId)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin SmartDataExtractor: Extract & Clean from File / Photo / PDF / Text
  if (req.method === "POST" && pathname === "/api/admin/extract") {
    try {
      const body = await parseJsonBody(req, 12 * 1024 * 1024);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      const extractRl = consumeFixedWindowLimit(req, "admin_extract", admin.adminId, 15, 60000);
      if (!extractRl.allowed) {
        res.setHeader("Retry-After", String(extractRl.retryAfterSec));
        json(res, 429, { error: "Too many extraction requests. Please wait a minute and retry." });
        return;
      }

      const extractorUploads = path.join(__dirname, "SmartDataExtractor", "uploads");
      await fs.promises.mkdir(extractorUploads, { recursive: true });

      const rawText = typeof body.rawText === "string" ? body.rawText.trim() : "";
      const rawFileName = typeof body.fileName === "string" ? path.basename(body.fileName) : "";
      const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
      let savedPath = "";
      let safeFileName = rawFileName || "pasted_text.txt";

      if (dataBase64) {
        const commaIdx = dataBase64.indexOf(",");
        const base64Body = commaIdx >= 0 ? dataBase64.slice(commaIdx + 1) : dataBase64;
        const buf = Buffer.from(base64Body, "base64");
        if (!buf.length) {
          json(res, 400, { error: "Uploaded file is empty." });
          return;
        }
        if (buf.length > 10 * 1024 * 1024) {
          json(res, 400, { error: "Uploaded file exceeds 10 MB limit." });
          return;
        }
        const cleanedName = (rawFileName || "upload.dat").replace(/[^A-Za-z0-9._-]+/g, "_");
        safeFileName = cleanedName;
        savedPath = path.join(extractorUploads, `${crypto.randomBytes(6).toString("hex")}_${cleanedName}`);
        await fs.promises.writeFile(savedPath, buf);
      } else if (!rawText) {
        json(res, 400, { error: "Upload a file or photo, or paste text to extract." });
        return;
      }

      const cliPayload = {
        filePath: savedPath,
        fileName: safeFileName,
        rawText,
        targetType: typeof body.targetType === "string" ? body.targetType : "auto",
        autoFillCredentials: body.autoFillCredentials !== false,
        useAi: body.useAi !== false,
        defaultDepartment: typeof body.defaultDepartment === "string" ? body.defaultDepartment.trim() : "",
        defaultYear: typeof body.defaultYear === "string" ? body.defaultYear.trim() : "",
        defaultSemester: typeof body.defaultSemester === "string" ? body.defaultSemester.trim() : "",
        existingRolls: db.students.map((s) => s.rollNo),
        existingUsernames: [
          ...db.admins.map((a) => a.username),
          ...db.faculties.map((f) => f.username),
          ...db.students.map((s) => s.username)
        ]
      };

      const cliScript = path.join(__dirname, "SmartDataExtractor", "backend", "cli_extract.py");
      let cliOut;
      try {
        const { stdout, stderr, code } = await runPythonJsonScript(cliScript, cliPayload, 45000);
        let parsed;
        try {
          parsed = JSON.parse(stdout.trim());
        } catch (_) {
          if (stderr.trim()) console.error("[Extractor stderr]", stderr.trim().slice(0, 300));
          throw new Error("Could not extract structured data from the provided input.");
        }
        if (!parsed.ok && code !== 0) {
          throw new Error(parsed.error || "Extraction failed.");
        }
        cliOut = parsed;
      } finally {
        if (savedPath) {
          try { await fs.promises.unlink(savedPath); } catch (_) {}
        }
      }

      if (!cliOut.ok) {
        json(res, 400, { error: cliOut.error || "Could not extract structured data." });
        return;
      }

      const outFiles = cliOut.output_files || {};
      json(res, 200, {
        ...cliOut,
        output_files: {
          json: outFiles.json ? `/api/admin/extractor-outputs/${encodeURIComponent(outFiles.json)}` : "",
          csv: outFiles.csv ? `/api/admin/extractor-outputs/${encodeURIComponent(outFiles.csv)}` : ""
        }
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin downloads cleaned extractor output artifact
  const extOutMatch = pathname.match(/^\/api\/admin\/extractor-outputs\/([A-Za-z0-9._-]+)$/);
  if (req.method === "GET" && extOutMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const outDir = path.resolve(__dirname, "SmartDataExtractor", "outputs");
    const targetFile = path.resolve(outDir, path.basename(extOutMatch[1]));
    if (!targetFile.startsWith(outDir) || !fs.existsSync(targetFile)) {
      json(res, 404, { error: "Output file not found." });
      return;
    }
    const ext = path.extname(targetFile).toLowerCase();
    const safeOutName = sanitizeFileName(path.basename(targetFile));
    res.writeHead(200, {
      "Content-Type": ext === ".json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeOutName}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    });
    const outStream = fs.createReadStream(targetFile);
    outStream.on("error", () => {
      if (!res.headersSent) json(res, 500, { error: "Failed to read output file." });
      else res.destroy();
    });
    outStream.pipe(res);
    return;
  }

  // Admin commits reviewed/cleaned Student & Faculty rows into Spot's Students/Faculties database
  if (req.method === "POST" && pathname === "/api/admin/import-records") {
    try {
      const body = await parseJsonBody(req, 5 * 1024 * 1024);
      const admin = requireAdmin(req, res, body.adminToken);
      if (!admin) return;
      if (!Array.isArray(body.records) || body.records.length === 0) {
        json(res, 400, { error: "No extracted records provided to save." });
        return;
      }

      const fallbackDept = typeof body.defaultDepartment === "string" ? body.defaultDepartment.trim() : "";
      const fallbackSec = typeof body.defaultSection === "string" ? body.defaultSection.trim() : "";
      const fallbackYear = normalizeYear(typeof body.defaultYear === "string" ? body.defaultYear : "");
      const fallbackSemCheck = normalizeSemester(typeof body.defaultSemester === "string" ? body.defaultSemester : "");
      if (!fallbackSemCheck.valid) {
        json(res, 400, { error: "Default Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)." });
        return;
      }
      const fallbackSemester = fallbackSemCheck.value;

      const ensureDeptAndSec = (deptNameRaw, secNameRaw, yearRaw, semRaw) => {
        const deptName = (deptNameRaw || "").trim();
        const secName = (secNameRaw || "").trim();
        const yearVal = normalizeYear(yearRaw);
        const semVal = normalizeSemester(semRaw).value;
        let deptId = "";
        let secId = "";
        if (deptName && deptName.toLowerCase() !== "general") {
          let dept = db.departments.find(
            (d) => d.name.toLowerCase() === deptName.toLowerCase() || (d.code && d.code.toLowerCase() === deptName.toLowerCase())
          );
          if (!dept) {
            dept = {
              id: crypto.randomBytes(6).toString("hex"),
              name: deptName.slice(0, 60),
              code: deptName.length <= 6 && /^[A-Za-z0-9]+$/.test(deptName) ? deptName.toUpperCase() : "",
              createdBy: admin.name,
              createdAt: Date.now()
            };
            db.departments.push(dept);
          }
          deptId = dept.id;
          if (secName) {
            let sec = db.sections.find(
              (x) =>
                x.departmentId === deptId &&
                x.name.toLowerCase() === secName.toLowerCase() &&
                (!yearVal || !x.year || x.year.toLowerCase() === yearVal.toLowerCase()) &&
                (!semVal || !x.semester || x.semester.toLowerCase() === semVal.toLowerCase())
            );
            if (!sec) {
              sec = {
                id: crypto.randomBytes(6).toString("hex"),
                departmentId: deptId,
                name: secName.slice(0, 40),
                year: yearVal,
                semester: semVal,
                createdBy: admin.name,
                createdAt: Date.now()
              };
              db.sections.push(sec);
            }
            secId = sec.id;
          }
        }
        return { deptId, secId, deptName, yearVal, semVal };
      };

      let insertedStudents = 0;
      let insertedFaculties = 0;
      const rejected = [];

      for (const rec of body.records) {
        if (!rec || typeof rec !== "object") continue;
        const entityType = String(rec.entity_type || rec.entityType || "student").trim().toLowerCase();
        const rawDept = String(rec.department || fallbackDept || "").trim();
        const rawSec = String(rec.section || fallbackSec || "").trim();
        const rawYear = normalizeYear(rec.year !== undefined && rec.year !== "" ? rec.year : fallbackYear);
        const recSemRaw = rec.semester !== undefined && rec.semester !== "" ? rec.semester : fallbackSemester;
        const recSemCheck = normalizeSemester(recSemRaw);
        if (!recSemCheck.valid) {
          rejected.push({ ...rec, errors: ["Semester must be 1 or 2 (e.g. Semester 1 or Semester 2)."] });
          continue;
        }
        const rawSemester = recSemCheck.value;

        if (entityType === "faculty") {
          const name = validateName(rec.name, 2, 60);
          const username = normalizeUsername(rec.username);
          const passwordErr = validatePassword(rec.password);
          if (!name || !username || passwordErr) {
            rejected.push({ ...rec, errors: [
              ...(!name ? ["Faculty name must be 2–60 characters."] : []),
              ...(!username ? ["Invalid faculty username/email."] : []),
              ...(passwordErr ? [passwordErr] : [])
            ] });
            continue;
          }
          if (isUsernameTaken(username)) {
            rejected.push({ ...rec, errors: [`Username '${username}' already exists.`] });
            continue;
          }
          const { deptId, deptName } = ensureDeptAndSec(rawDept || "General", "", rawYear, rawSemester);
          const { salt, hash } = await hashPassword(rec.password);
          db.faculties.push({
            id: crypto.randomBytes(6).toString("hex"),
            name,
            departmentId: deptId,
            department: deptId ? deptName : (rawDept || "General").slice(0, 50),
            subjects: normalizeSubjects(rec.subjects || []),
            year: rawYear,
            semester: rawSemester,
            username,
            createdBy: admin.name,
            salt,
            hash,
            createdAt: Date.now()
          });
          insertedFaculties += 1;
        } else {
          const roomCode = String(rec.room_code || rec.roomCode || "").trim().toUpperCase();
          const { deptId, secId } = ensureDeptAndSec(rawDept, rawSec, rawYear, rawSemester);
          const resStu = await createStudentAccount({
            rawRoll: String(rec.roll_no || rec.rollNo || ""),
            rawName: rec.name,
            rawUsername: rec.username,
            rawPassword: rec.password,
            roomCode,
            departmentId: deptId,
            sectionId: secId,
            year: rawYear,
            semester: rawSemester,
            createdBy: admin.name,
            createdByRole: "Admin"
          });
          if (resStu.error) {
            rejected.push({ ...rec, errors: [resStu.error] });
            continue;
          }
          insertedStudents += 1;
        }
      }

      saveDb();
      json(res, 200, {
        ok: true,
        insertedStudents,
        insertedFaculties,
        rejected,
        dashboard: buildAdminDashboardPayload()
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // ==================== STUDENT & FACULTY CLASSROOM AUTH ====================
  if (req.method === "POST" && pathname === "/api/student/signup") {
    try {
      const body = await parseJsonBody(req);
      const rawUser = requireString(body.username);
      const rate = checkAuthRateLimit(req, "student_signup", rawUser || "");
      if (!rate.allowed) {
        json(res, 429, { error: "Too many registration attempts. Please wait a minute." });
        return;
      }

      const name = validateName(body.name, 2, 60);
      const rawRoll = requireString(body.rollNo);
      const rollNo = normalizeRollNo(rawRoll || "");
      const username = normalizeUsername(body.username);
      const passwordErr = validatePassword(body.password);
      const rawRoom = body.roomCode === undefined ? "" : requireString(body.roomCode);
      if (rawRoom === null) {
        json(res, 400, { error: "Invalid room code." });
        return;
      }
      const roomCode = rawRoom.trim().toUpperCase();
      const room = roomCode ? getRoom(roomCode) : null;

      if (!name) {
        json(res, 400, { error: "Name must be 2–60 characters." });
        return;
      }
      if (!rawRoll || !isValidRollNo(rollNo)) {
        json(res, 400, { error: "Enter a valid Roll No (2–20 letters/numbers, e.g. 23CSD041)." });
        return;
      }
      if (!username) {
        json(res, 400, { error: "Enter a valid username or email (3–64 characters, no spaces)." });
        return;
      }
      if (passwordErr) {
        json(res, 400, { error: passwordErr });
        return;
      }
      if (roomCode && !room) {
        json(res, 404, { error: "Room code not found. Check the code shared by faculty." });
        return;
      }
      if (room && room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (room && room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: `Roll No ${rollNo} has been restricted by faculty for this session.` });
        return;
      }
      if (isUsernameTaken(username)) {
        recordAuthFailure(rate);
        json(res, 409, { error: "An account with this username/email already exists." });
        return;
      }
      if (db.students.some((s) => s.rollNo === rollNo)) {
        recordAuthFailure(rate);
        json(res, 409, { error: `An account for Roll No ${rollNo} already exists. Please log in instead.` });
        return;
      }

      clearAuthFailures(rate);
      const { salt, hash } = await hashPassword(body.password);
      const now = Date.now();
      const student = {
        id: crypto.randomBytes(6).toString("hex"),
        rollNo,
        name,
        username,
        roomCode: room ? room.roomCode : "",
        createdBy: name,
        createdByRole: "Self-registered",
        salt,
        hash,
        createdAt: now
      };
      db.students.push(student);

      const token = crypto.randomBytes(32).toString("hex");
      studentTokens.set(hashToken(token), {
        studentId: student.id,
        rollNo: student.rollNo,
        username: student.username,
        name: student.name,
        createdAt: now,
        lastActivityAt: now,
        expiresAt: now + SESSION_TTL_MS,
        uaHash: getUaFingerprint(req)
      });
      saveDb();
      setAuthCookie(res, req, COOKIE_STUDENT, token);
      json(res, 201, {
        ok: true,
        token,
        roomCode: room ? room.roomCode : "",
        className: room ? room.className : "",
        rollNo: student.rollNo,
        student: sanitizeStudent(student)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && (pathname === "/api/student/login" || pathname === "/api/student/enter")) {
    try {
      const body = await parseJsonBody(req);
      const username = normalizeUsername(body.username);
      const password = requireString(body.password);
      const rate = checkAuthRateLimit(req, "student_login", username || "");
      if (!rate.allowed) {
        json(res, 429, { error: "Too many login attempts. Please wait a minute." });
        return;
      }

      const rawRoom = body.roomCode === undefined ? "" : requireString(body.roomCode);
      if (rawRoom === null) {
        json(res, 400, { error: "Invalid room code." });
        return;
      }
      const roomCode = rawRoom.trim().toUpperCase();
      if (!username || !password || !password.trim()) {
        json(res, 400, { error: "Valid username/email and password are required." });
        return;
      }

      const student = db.students.find((s) => String(s.username || "").trim().toLowerCase() === username) || null;
      const valid = student
        ? await verifyPassword(password, student.salt, student.hash)
        : ((await verifyPassword(password, DUMMY_SALT, DUMMY_HASH)) && false);

      if (!student || !valid) {
        recordAuthFailure(rate);
        json(res, 401, { error: "Invalid username/email or password." });
        return;
      }

      const room = roomCode ? getRoom(roomCode) : null;
      if (roomCode && !room) {
        json(res, 404, { error: "Room code not found. Check the code shared by faculty." });
        return;
      }
      if (room && room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (room && room.blockedRolls.has(student.rollNo)) {
        json(res, 403, { error: `Roll No ${student.rollNo} has been restricted by faculty for this session.` });
        return;
      }

      clearAuthFailures(rate);
      if (room) {
        student.roomCode = room.roomCode;
      }
      const now = Date.now();
      if (isSingleDeviceLoginEnabled()) {
        revokeSessionsForStudent(student.id);
      }
      const token = crypto.randomBytes(32).toString("hex");
      studentTokens.set(hashToken(token), {
        studentId: student.id,
        rollNo: student.rollNo,
        username: student.username,
        name: student.name,
        createdAt: now,
        lastActivityAt: now,
        expiresAt: now + SESSION_TTL_MS,
        uaHash: getUaFingerprint(req)
      });
      saveDb();
      setAuthCookie(res, req, COOKIE_STUDENT, token);
      json(res, 200, {
        ok: true,
        token,
        roomCode: room ? room.roomCode : "",
        className: room ? room.className : "",
        rollNo: student.rollNo,
        student: sanitizeStudent(student)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Student submits a Forgot Password notification to Admin
  if (req.method === "POST" && pathname === "/api/student/forgot-password") {
    try {
      const body = await parseJsonBody(req);
      const rawRoll = requireString(body.rollNo);
      const rollNo = normalizeRollNo(rawRoll || "");
      const username = normalizeUsername(body.username);
      const rawNote = body.note === undefined ? "" : requireString(body.note);
      const note = rawNote ? rawNote.trim().slice(0, 160) : "";

      const rate = checkAuthRateLimit(req, "student_forgot", username || rollNo || "", 10, 60000);
      if (!rate.allowed) {
        json(res, 429, { error: "Too many reset requests. Please wait a minute." });
        return;
      }
      if (!rawRoll || !isValidRollNo(rollNo)) {
        json(res, 400, { error: "Enter a valid Roll No (2–20 letters/numbers)." });
        return;
      }
      if (!username) {
        json(res, 400, { error: "Enter your registered username or email." });
        return;
      }

      pruneExpiredResetRequests();
      const student = db.students.find(
        (s) => s.rollNo === rollNo && String(s.username || "").trim().toLowerCase() === username
      );
      if (student) {
        const now = Date.now();
        const existing = db.passwordResetRequests.find(
          (r) => r.studentId === student.id && r.status === "pending"
        );
        if (existing) {
          if (now - (existing.requestedAt || 0) >= RESET_REQUEST_COOLDOWN_MS) {
            existing.requestedAt = now;
            if (note) existing.note = note;
            saveDb();
          }
        } else {
          db.passwordResetRequests.unshift({
            id: crypto.randomBytes(6).toString("hex"),
            studentId: student.id,
            rollNo: student.rollNo,
            studentName: student.name,
            username: student.username,
            note,
            status: "pending",
            requestedAt: now,
            resolvedAt: null,
            resolvedBy: null
          });
          if (db.passwordResetRequests.length > 200) db.passwordResetRequests.length = 200;
          saveDb();
        }
      }
      json(res, 200, {
        ok: true,
        message: "If your Roll No and username/email match a registered student account, the Admin has been notified to reset your password."
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Authenticated student switches/joins an active class room from their dashboard
  if (req.method === "POST" && (pathname === "/api/student/switch-room" || pathname === "/api/student/join-room")) {
    try {
      const body = await parseJsonBody(req);
      const studentAuth = verifyStudent(req, body.studentToken);
      if (!studentAuth) {
        json(res, 401, { error: "Student login required to join a room." });
        return;
      }
      const rawRoom = requireString(body.roomCode);
      const roomCode = (rawRoom || "").trim().toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{3,6}$/.test(roomCode)) {
        json(res, 400, { error: "Enter a valid Room Code (3–6 letters/numbers)." });
        return;
      }
      const room = getRoom(roomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found. Check the code shared by faculty." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (room.blockedRolls.has(studentAuth.rollNo)) {
        json(res, 403, { error: `Roll No ${studentAuth.rollNo} has been restricted by faculty for this session.` });
        return;
      }
      const studentRecord = db.students.find((s) => s.id === studentAuth.studentId);
      if (studentRecord) {
        const prevRoom = studentRecord.roomCode ? getRoom(studentRecord.roomCode) : null;
        if (prevRoom && prevRoom.roomCode !== room.roomCode && prevRoom.pollPresence) {
          prevRoom.pollPresence.delete(studentAuth.studentId);
          broadcast(prevRoom, "presence", (_cid, fac) => buildPresencePayload(prevRoom, fac));
        }
        studentRecord.roomCode = room.roomCode;
        saveDb();
      }
      broadcastSnapshot(room);
      broadcast(room, "presence", (_cid, fac) => buildPresencePayload(room, fac));
      json(res, 200, {
        ok: true,
        roomCode: room.roomCode,
        className: room.className,
        rollNo: studentAuth.rollNo
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && (pathname === "/api/faculty/auth" || pathname === "/api/faculty/login")) {
    try {
      const body = await parseJsonBody(req);
      const username = normalizeUsername(body.username);
      const password = requireString(body.password);
      const rate = checkAuthRateLimit(req, "faculty_auth", username || "", 15, 60000);
      if (!rate.allowed) {
        json(res, 429, { error: "Too many Faculty login attempts. Please wait a minute." });
        return;
      }

      const rawRoom = body.roomCode === undefined ? "" : requireString(body.roomCode);
      if (rawRoom === null) {
        json(res, 400, { error: "Invalid room code." });
        return;
      }
      const roomCode = rawRoom.trim().toUpperCase();
      if (roomCode && !/^[A-Z0-9]{3,6}$/.test(roomCode)) {
        json(res, 400, { error: "Valid Room Code is required." });
        return;
      }
      if (!username || !password || !password.trim()) {
        json(res, 400, { error: "Registered faculty username/email and password are required." });
        return;
      }

      const faculty = db.faculties.find((f) => String(f.username || "").trim().toLowerCase() === username) || null;
      const valid = faculty
        ? await verifyPassword(password, faculty.salt, faculty.hash)
        : ((await verifyPassword(password, DUMMY_SALT, DUMMY_HASH)) && false);

      if (!faculty || !valid) {
        recordAuthFailure(rate);
        json(res, 401, { error: "Invalid faculty username/email or password." });
        return;
      }

      const room = roomCode ? getRoom(roomCode) : null;
      if (roomCode && !room) {
        json(res, 404, { error: "Room code not found." });
        return;
      }
      if (room && (!room.facultyId || room.facultyId !== faculty.id)) {
        recordAuthFailure(rate);
        json(res, 403, { error: "You are not assigned as the faculty for this room." });
        return;
      }

      clearAuthFailures(rate);
      const now = Date.now();
      const uaHash = getUaFingerprint(req);
      if (isSingleDeviceLoginEnabled()) {
        revokeSessionsForFaculty(faculty.id);
      }
      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(token);

      if (room) {
        room.facultyName = faculty.name;
        for (const prevLog of db.facultyLogs) {
          if (prevLog.facultyId === faculty.id && prevLog.roomCode === room.roomCode && !prevLog.logoutAt) {
            prevLog.logoutAt = prevLog.lastSeenAt || now;
          }
        }
        db.facultyLogs.push({
          id: crypto.randomBytes(8).toString("hex"),
          facultyId: faculty.id,
          facultyName: faculty.name,
          username: faculty.username,
          roomCode: room.roomCode,
          className: room.className,
          tokenHash,
          loginAt: now,
          lastSeenAt: now,
          logoutAt: null
        });
        if (db.facultyLogs.length > 500) db.facultyLogs = db.facultyLogs.slice(-500);
        room.facultyTokens.set(tokenHash, {
          facultyId: faculty.id,
          username: faculty.username,
          name: faculty.name,
          roomCode: room.roomCode,
          createdAt: now,
          lastActivityAt: now,
          expiresAt: now + SESSION_TTL_MS,
          uaHash
        });
      }

      facultyTokens.set(tokenHash, {
        facultyId: faculty.id,
        username: faculty.username,
        name: faculty.name,
        activeRoomCode: room ? room.roomCode : "",
        createdAt: now,
        lastActivityAt: now,
        expiresAt: now + SESSION_TTL_MS,
        uaHash
      });

      saveDb();
      setAuthCookie(res, req, COOKIE_FACULTY, token);
      json(res, 200, {
        ok: true,
        token,
        roomCode: room ? room.roomCode : "",
        className: room ? room.className : "",
        facultyName: faculty.name,
        username: faculty.username,
        faculty: sanitizeFaculty(faculty),
        rooms: getFacultyRooms(faculty.id),
        logs: getFacultyLogHistory(faculty.id)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty joins one of their assigned/created rooms after logging into the dashboard
  if (req.method === "POST" && pathname === "/api/faculty/join-room") {
    try {
      const body = await parseJsonBody(req);
      const facAuth = verifyFacultyAccount(req, body.facultyToken);
      if (!facAuth) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const rawRoom = requireString(body.roomCode);
      const roomCode = (rawRoom || "").trim().toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{3,6}$/.test(roomCode)) {
        json(res, 400, { error: "Enter a valid Room Code (3–6 letters/numbers)." });
        return;
      }
      const room = getRoom(roomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found." });
        return;
      }
      if (!room.facultyId || room.facultyId !== facAuth.facultyId) {
        json(res, 403, { error: "You are not assigned as the faculty for this room." });
        return;
      }

      const now = Date.now();
      closeFacultyLogsByTokenHash(facAuth.tokenHash, now);
      room.facultyName = facAuth.faculty.name;
      const gMeta = facultyTokens.get(facAuth.tokenHash);
      if (gMeta) gMeta.activeRoomCode = room.roomCode;

      db.facultyLogs.push({
        id: crypto.randomBytes(8).toString("hex"),
        facultyId: facAuth.facultyId,
        facultyName: facAuth.faculty.name,
        username: facAuth.username,
        roomCode: room.roomCode,
        className: room.className,
        tokenHash: facAuth.tokenHash,
        loginAt: now,
        lastSeenAt: now,
        logoutAt: null
      });
      if (db.facultyLogs.length > 500) db.facultyLogs = db.facultyLogs.slice(-500);
      saveDb();
      json(res, 200, {
        ok: true,
        roomCode: room.roomCode,
        className: room.className,
        facultyName: facAuth.faculty.name,
        rooms: getFacultyRooms(facAuth.facultyId),
        logs: getFacultyLogHistory(facAuth.facultyId)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty creates a new room from their dashboard
  if (req.method === "POST" && pathname === "/api/faculty/rooms") {
    try {
      const body = await parseJsonBody(req);
      const facAuth = verifyFacultyAccount(req, body.facultyToken);
      if (!facAuth) {
        json(res, 403, { error: "Faculty authorization required." });
        return;
      }
      const rawRoom = body.roomCode === undefined ? "" : requireString(body.roomCode);
      if (rawRoom === null) {
        json(res, 400, { error: "Invalid room code." });
        return;
      }
      let roomCode = rawRoom.trim().toUpperCase();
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

      const rawName = body.name === undefined ? "" : requireString(body.name);
      if (rawName === null) {
        json(res, 400, { error: "Invalid session name." });
        return;
      }
      const className = rawName.trim().slice(0, 70) || `Class ${roomCode}`;
      if (className.length < 2) {
        json(res, 400, { error: "Session name must be at least 2 characters." });
        return;
      }

      const now = Date.now();
      const nextRoom = createRoomState(roomCode, facAuth.facultyId, className, facAuth.faculty.name);
      rooms.set(roomCode, nextRoom);
      db.classes.unshift({
        id: crypto.randomBytes(6).toString("hex"),
        name: className,
        roomCode,
        facultyId: facAuth.facultyId,
        facultyName: facAuth.faculty.name,
        active: true,
        createdBy: facAuth.faculty.name,
        createdAt: now
      });
      defaultRoomCode = roomCode;

      closeFacultyLogsByTokenHash(facAuth.tokenHash, now);
      const gMeta = facultyTokens.get(facAuth.tokenHash);
      if (gMeta) gMeta.activeRoomCode = roomCode;

      db.facultyLogs.push({
        id: crypto.randomBytes(8).toString("hex"),
        facultyId: facAuth.facultyId,
        facultyName: facAuth.faculty.name,
        username: facAuth.username,
        roomCode,
        className,
        tokenHash: facAuth.tokenHash,
        loginAt: now,
        lastSeenAt: now,
        logoutAt: null
      });
      if (db.facultyLogs.length > 500) db.facultyLogs = db.facultyLogs.slice(-500);

      saveDb();
      json(res, 201, {
        ok: true,
        roomCode,
        className,
        facultyName: facAuth.faculty.name,
        rooms: getFacultyRooms(facAuth.facultyId),
        logs: getFacultyLogHistory(facAuth.facultyId)
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Faculty fetches their rooms and session log history
  if (req.method === "GET" && pathname === "/api/faculty/logs") {
    const reqRoomCode = (reqUrl.searchParams.get("room") || "").trim().toUpperCase();
    const reqFacId = (reqUrl.searchParams.get("facultyId") || reqUrl.searchParams.get("userId") || "").trim();
    const room = reqRoomCode ? getRoom(reqRoomCode) : null;
    if (reqRoomCode && !room) {
      json(res, 404, { error: "Room not found." });
      return;
    }
    const facAuth = room ? verifyFaculty(req, room) : verifyFacultyAccount(req);
    if (!facAuth) {
      json(res, 403, { error: "Faculty authorization required." });
      return;
    }
    if (reqFacId && reqFacId !== facAuth.facultyId) {
      json(res, 403, { error: "Access denied for another faculty member's logs." });
      return;
    }
    json(res, 200, {
      ok: true,
      rooms: getFacultyRooms(facAuth.facultyId),
      logs: getFacultyLogHistory(facAuth.facultyId)
    });
    return;
  }

  // Faculty Shares Notes / Text / Files with Students
  if (req.method === "POST" && pathname === "/api/resources") {
    try {
      const body = await parseJsonBody(req, MAX_UPLOAD_BODY_BYTES);
      const room = getRoom(body.roomCode);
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
        await fs.promises.writeFile(path.join(UPLOADS_DIR, storedName), buf);
        await saveResourceBlob(storedName, buf, rawFileName);
        fileSize = buf.length;
      }

      const now = Date.now();
      const resource = {
        id,
        roomCode: room.roomCode,
        title: title || rawFileName || "Class Note",
        noteText,
        fileName: rawFileName || null,
        fileSize,
        storedName,
        createdAt: now,
        expiresAt: storedName ? now + getResourceTtlMs() : null
      };

      pruneExpiredResources(now, room, { broadcast: false, save: false });
      room.resources.unshift(resource);
      while (room.resources.length > 40) {
        const evicted = room.resources.pop();
        if (evicted && evicted.storedName) {
          fs.promises.unlink(path.join(UPLOADS_DIR, evicted.storedName)).catch(() => {});
          deleteResourceBlob(evicted.storedName);
        }
      }

      broadcastSnapshot(room);
      saveDb();
      json(res, 201, { ok: true, resource: serializeResource(resource) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Download shared faculty file (authenticated faculty or joined non-blocked student in this room)
  const dlMatch = pathname.match(/^\/api\/resources\/([A-Z0-9]+)\/([a-f0-9]+)\/download$/);
  if (req.method === "GET" && dlMatch) {
    const room = getRoom(dlMatch[1]);
    if (!room) {
      res.writeHead(404);
      res.end("Room not found");
      return;
    }
    const facExplicit = hasExplicitToken(req, "x-faculty-token");
    const stuExplicit = hasExplicitToken(req, "x-student-token");
    const facAuth = !stuExplicit ? verifyFaculty(req, room) : null;
    const stuAuth = !facExplicit ? verifyStudent(req) : null;
    if (!facAuth && !stuAuth) {
      json(res, 401, { error: "Authentication required to download class resources." });
      return;
    }
    if (!facAuth && stuAuth) {
      const stuRecord = db.students.find((s) => s.id === stuAuth.studentId);
      if (!stuRecord || stuRecord.roomCode !== room.roomCode) {
        json(res, 403, { error: "You have not joined this classroom room." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (room.blockedRolls.has(stuRecord.rollNo)) {
        json(res, 403, { error: "Restricted Roll No cannot download class resources." });
        return;
      }
    }
    const resource = room.resources.find((r) => r.id === dlMatch[2]);
    if (!resource || !resource.storedName) {
      res.writeHead(404);
      res.end("File not found");
      return;
    }
    if (isResourceExpired(resource)) {
      pruneExpiredResources(Date.now(), room, { broadcast: true, save: true });
      json(res, 410, { error: "This shared file has expired after 4 days." });
      return;
    }
    const filePath = path.join(UPLOADS_DIR, resource.storedName);
    if (!fs.existsSync(filePath)) {
      const recoveredBuf = await loadResourceBlob(resource.storedName);
      if (!recoveredBuf) {
        res.writeHead(404);
        res.end("File unavailable");
        return;
      }
      try {
        await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
        await fs.promises.writeFile(filePath, recoveredBuf);
      } catch (_) {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${sanitizeFileName(resource.fileName || "file")}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store"
        });
        res.end(recoveredBuf);
        return;
      }
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${sanitizeFileName(resource.fileName || "file")}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    });
    const resStream = fs.createReadStream(filePath);
    resStream.on("error", () => {
      if (!res.headersSent) json(res, 500, { error: "Failed to read file." });
      else res.destroy();
    });
    resStream.pipe(res);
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
        fs.promises.unlink(path.join(UPLOADS_DIR, removed.storedName)).catch(() => {});
        deleteResourceBlob(removed.storedName);
      }
      broadcastSnapshot(room);
    }
    json(res, 200, { ok: true });
    return;
  }

  // Student submits a Mistake Alert or Doubt (requires authenticated student session)
  if (req.method === "POST" && pathname === "/api/items") {
    try {
      const body = await parseJsonBody(req);
      const student = verifyStudent(req, body.studentToken);
      if (!student) {
        json(res, 401, { error: "Student login required to post." });
        return;
      }
      const stuRecord = db.students.find((s) => s.id === student.studentId);
      if (!stuRecord) {
        json(res, 401, { error: "Student account not found." });
        return;
      }
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found." });
        return;
      }
      if (!stuRecord.roomCode || stuRecord.roomCode !== room.roomCode) {
        json(res, 403, { error: "You have not joined this classroom room." });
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

      if ((body.studentId && String(body.studentId).trim() !== student.studentId) ||
          (body.userId && String(body.userId).trim() !== student.studentId)) {
        json(res, 403, { error: "User ID does not match your authenticated account." });
        return;
      }
      if (body.rollNo && normalizeRollNo(body.rollNo) !== student.rollNo) {
        json(res, 403, { error: "Roll No does not match your authenticated account." });
        return;
      }
      const rollNo = student.rollNo;
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: `Roll No ${rollNo} has been restricted by faculty for this session.` });
        return;
      }

      const textRaw = requireString(body.text);
      const text = (textRaw || "").trim().slice(0, 180);
      const clientId = student.studentId;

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
        votes: new Set([rollNo])
      };

      room.items.unshift(item);
      if (room.items.length > 120) room.items.length = 120;

      for (const [clientRes, meta] of room.clients.entries()) {
        try {
          if (item.type === "mistake" && !meta.isFaculty && meta.rollNo !== rollNo) {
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

      json(res, 201, { item: serializeItem(item, clientId, false, rollNo) });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Student confirms "+1 Same" (requires authenticated student session)
  const upvoteMatch = pathname.match(/^\/api\/items\/([a-f0-9]+)\/upvote$/);
  if (req.method === "POST" && upvoteMatch) {
    try {
      const body = await parseJsonBody(req);
      const student = verifyStudent(req, body.studentToken);
      if (!student) {
        json(res, 401, { error: "Student login required to vote." });
        return;
      }
      const stuRecord = db.students.find((s) => s.id === student.studentId);
      if (!stuRecord) {
        json(res, 401, { error: "Student account not found." });
        return;
      }
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Invalid room code." });
        return;
      }
      if (!stuRecord.roomCode || stuRecord.roomCode !== room.roomCode) {
        json(res, 403, { error: "You have not joined this classroom room." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if ((body.studentId && String(body.studentId).trim() !== student.studentId) ||
          (body.userId && String(body.userId).trim() !== student.studentId)) {
        json(res, 403, { error: "User ID does not match your authenticated account." });
        return;
      }
      if (body.rollNo && normalizeRollNo(body.rollNo) !== student.rollNo) {
        json(res, 403, { error: "Roll No does not match your authenticated account." });
        return;
      }
      const rollNo = student.rollNo;
      if (room.blockedRolls.has(rollNo)) {
        json(res, 403, { error: "Your Roll No is restricted in this session." });
        return;
      }
      const item = room.items.find((it) => it.id === upvoteMatch[1]);
      if (!item) {
        json(res, 404, { error: "Item not found." });
        return;
      }
      if (item.votes.has(rollNo)) item.votes.delete(rollNo);
      else item.votes.add(rollNo);

      broadcastSnapshot(room);
      json(res, 200, { item: serializeItem(item, student.studentId, false, rollNo) });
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
      const room = getRoom(body.roomCode);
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
      const room = getRoom(body.roomCode);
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

  // Disabled: only Admins create student accounts
  if (req.method === "POST" && pathname === "/api/faculty/students") {
    json(res, 403, { error: "Faculty cannot create student credentials. Contact an Admin." });
    return;
  }

  if (req.method === "POST" && pathname === "/api/faculty/unblock-roll") {
    try {
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode);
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
      const room = getRoom(body.roomCode);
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
            fs.promises.unlink(path.join(UPLOADS_DIR, r.storedName)).catch(() => {});
            deleteResourceBlob(r.storedName);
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
        room.lastPostAt.clear();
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
        const now = Date.now();
        const nextRoom = createRoomState(code, room.facultyId, `Class ${code}`, room.facultyName);
        const facAuth = verifyFaculty(req, room, body.facultyToken);
        if (facAuth && facAuth.tokenHash) {
          closeFacultyLogsByTokenHash(facAuth.tokenHash, now);
          const gMeta = facultyTokens.get(facAuth.tokenHash);
          if (gMeta) gMeta.activeRoomCode = code;
          db.facultyLogs.push({
            id: crypto.randomBytes(8).toString("hex"),
            facultyId: facAuth.facultyId,
            facultyName: facAuth.name || room.facultyName || "Faculty",
            username: facAuth.username || "",
            roomCode: code,
            className: `Class ${code}`,
            tokenHash: facAuth.tokenHash,
            loginAt: now,
            lastSeenAt: now,
            logoutAt: null
          });
        }
        for (const [tHash, meta] of room.facultyTokens.entries()) {
          nextRoom.facultyTokens.set(tHash, { ...meta, roomCode: code });
        }
        if (db.facultyLogs.length > 500) db.facultyLogs = db.facultyLogs.slice(-500);
        rooms.set(code, nextRoom);
        db.classes.unshift({
          id: crypto.randomBytes(6).toString("hex"),
          name: `Class ${code}`,
          roomCode: code,
          facultyId: room.facultyId || null,
          facultyName: room.facultyName || "",
          active: true,
          createdBy: room.facultyName || "Faculty",
          createdAt: now
        });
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

  // Student End-of-Class Review (1 per authenticated Roll No, anonymous score/feedback)
  if (req.method === "POST" && pathname === "/api/reviews") {
    try {
      const body = await parseJsonBody(req);
      const student = verifyStudent(req, body.studentToken);
      if (!student) {
        json(res, 401, { error: "Student login required to submit a review." });
        return;
      }
      const stuRecord = db.students.find((s) => s.id === student.studentId);
      if (!stuRecord) {
        json(res, 401, { error: "Student account not found." });
        return;
      }
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (!stuRecord.roomCode || stuRecord.roomCode !== room.roomCode) {
        json(res, 403, { error: "You have not joined this classroom room." });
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
      if ((body.studentId && String(body.studentId).trim() !== student.studentId) ||
          (body.userId && String(body.userId).trim() !== student.studentId)) {
        json(res, 403, { error: "User ID does not match your authenticated account." });
        return;
      }
      if (body.rollNo && normalizeRollNo(body.rollNo) !== student.rollNo) {
        json(res, 403, { error: "Roll No does not match your authenticated account." });
        return;
      }
      const rollNo = student.rollNo;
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
      const aiRl = consumeFixedWindowLimit(req, "ai_doubt", room.roomCode, 15, 60000);
      if (!aiRl.allowed) {
        res.setHeader("Retry-After", String(aiRl.retryAfterSec));
        json(res, 429, { error: "Too many AI answer requests. Please wait a minute and retry." });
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
      const quizRl = consumeFixedWindowLimit(req, "ai_quiz", room.roomCode, 12, 60000);
      if (!quizRl.allowed) {
        res.setHeader("Retry-After", String(quizRl.retryAfterSec));
        json(res, 429, { error: "Too many quiz generation requests. Please wait a minute and retry." });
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

  // Student submits single live timed Real Timed question answer (authenticated)
  if (req.method === "POST" && pathname === "/api/quiz/answer") {
    try {
      const body = await parseJsonBody(req);
      const student = verifyStudent(req, body.studentToken);
      if (!student) {
        json(res, 401, { error: "Student login required to answer quiz." });
        return;
      }
      const stuRecord = db.students.find((s) => s.id === student.studentId);
      if (!stuRecord) {
        json(res, 401, { error: "Student account not found." });
        return;
      }
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (!stuRecord.roomCode || stuRecord.roomCode !== room.roomCode) {
        json(res, 403, { error: "You have not joined this classroom room." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      const qz = room.quiz;
      if (!qz || !qz.launched || qz.phase !== "question") {
        json(res, 409, { error: "Question timer is not active right now." });
        return;
      }
      if ((body.studentId && String(body.studentId).trim() !== student.studentId) ||
          (body.userId && String(body.userId).trim() !== student.studentId)) {
        json(res, 403, { error: "User ID does not match your authenticated account." });
        return;
      }
      if (body.rollNo && normalizeRollNo(body.rollNo) !== student.rollNo) {
        json(res, 403, { error: "Roll No does not match your authenticated account." });
        return;
      }
      const rollNo = student.rollNo;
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

  // Student submits quiz answers (1 attempt per authenticated Roll No)
  if (req.method === "POST" && pathname === "/api/quiz/submit") {
    try {
      const body = await parseJsonBody(req);
      const student = verifyStudent(req, body.studentToken);
      if (!student) {
        json(res, 401, { error: "Student login required to submit quiz." });
        return;
      }
      const stuRecord = db.students.find((s) => s.id === student.studentId);
      if (!stuRecord) {
        json(res, 401, { error: "Student account not found." });
        return;
      }
      const room = getRoom(body.roomCode);
      if (!room) {
        json(res, 404, { error: "Room not found." });
        return;
      }
      if (!stuRecord.roomCode || stuRecord.roomCode !== room.roomCode) {
        json(res, 403, { error: "You have not joined this classroom room." });
        return;
      }
      if (room.closed) {
        json(res, 410, { error: "This class session has been closed by faculty." });
        return;
      }
      if (!room.quiz || !room.quiz.launched) {
        json(res, 409, { error: "No live quiz is open right now." });
        return;
      }
      if ((body.studentId && String(body.studentId).trim() !== student.studentId) ||
          (body.userId && String(body.userId).trim() !== student.studentId)) {
        json(res, 403, { error: "User ID does not match your authenticated account." });
        return;
      }
      if (body.rollNo && normalizeRollNo(body.rollNo) !== student.rollNo) {
        json(res, 403, { error: "Roll No does not match your authenticated account." });
        return;
      }
      const rollNo = student.rollNo;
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

  if (req.method === "GET" || req.method === "HEAD") {
    serveStatic(req, pathname, res);
    return;
  }

  res.writeHead(405);
  res.end("Method Not Allowed");
  } catch (err) {
    console.error("[Server Error]", err && err.message ? err.message : "Unhandled exception");
    if (!res.headersSent) {
      json(res, 500, { error: "Internal server error." });
    } else if (!res.writableEnded) {
      try { res.end(); } catch (_) {}
    }
  }
});

const heartbeatTimer = setInterval(() => {
  purgeExpiredSessions();
  pruneExpiredResources();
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
    console.log("");
    console.log("  Spot — Live Classroom Server");
    console.log("  ----------------------------");
    console.log(`  Room Code    : ${defaultRoomCode}`);
    console.log(`  Local URL    : http://localhost:${PORT}`);
    if (urls.length > 0) {
      console.log(`  Network URL  : ${urls[0]}/?room=${defaultRoomCode}`);
    }
    console.log("");
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, async () => {
      await awaitWithTimeout(saveDb(), 1500);
      server.close(() => process.exit(0));
    });
  }
}

module.exports = {
  server,
  rooms,
  db,
  getDefaultRoomCode: () => defaultRoomCode,
  ensureSupabaseReady,
  hydrateFromSupabase,
  saveDb,
  getPersistenceMode: () => (supabaseSyncState.syncedOk ? "supabase" : "local_disk")
};

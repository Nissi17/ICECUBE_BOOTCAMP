const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const ENV_FACULTY_CODE = (process.env.FACULTY_CODE || "").trim();
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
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

// Persistent JSON Store for Admin, Classes, Faculties, and Students
function loadDb() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
      return {
        admins: Array.isArray(parsed.admins) ? parsed.admins : [],
        faculties: Array.isArray(parsed.faculties) ? parsed.faculties : [],
        students: Array.isArray(parsed.students) ? parsed.students : [],
        classes: Array.isArray(parsed.classes) ? parsed.classes : []
      };
    }
  } catch (_) {}
  return { admins: [], faculties: [], students: [], classes: [] };
}

const db = loadDb();
const adminTokens = new Map(); // token -> { adminId, username, name }

function saveDb() {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), "utf8");
  } catch (_) {}
}

function createRoomState(code, pin, className, facultyName) {
  return {
    roomCode: code,
    className: className || `Class ${code}`,
    facultyName: facultyName || "",
    facultyPin: pin || defaultFacultyCode(),
    facultyTokens: new Set(),
    blockedRolls: new Set(),
    pausedMistakes: false,
    pausedDoubts: false,
    reviewOpen: false,
    reviews: new Map(), // rollNo -> { rating, tags, comment, createdAt }
    items: [], // { id, type, text, rollNo, clientId, status, createdAt, votes: Set<string> }
    resources: [], // { id, title, noteText, fileName, fileSize, storedName, createdAt }
    clients: new Map(), // res -> { clientId, isFaculty }
    lastPostAt: new Map(),
    lastActiveAt: Date.now()
  };
}

const rooms = new Map();

// Hydrate any Admin-created classes on boot, plus ensure a default active class exists
for (const cls of db.classes) {
  if (cls.roomCode && cls.active !== false) {
    rooms.set(cls.roomCode, createRoomState(cls.roomCode, cls.facultyCode, cls.name, cls.facultyName));
  }
}

let defaultRoomCode = db.classes.find((c) => c.active !== false)?.roomCode || randomRoomCode();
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

function serializeItem(item, clientId, isFaculty) {
  const isOwner = Boolean(clientId && item.clientId === clientId);
  return {
    id: item.id,
    type: item.type,
    text: item.text,
    rollNo: isFaculty ? item.rollNo : undefined,
    author: isFaculty ? item.rollNo : (isOwner ? `You (${item.rollNo})` : "Classmate"),
    status: item.status,
    createdAt: item.createdAt,
    votes: item.votes.size,
    voted: clientId ? item.votes.has(clientId) : false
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
  const ids = new Set();
  for (const meta of room.clients.values()) {
    if (!meta.isFaculty && meta.clientId) ids.add(meta.clientId);
  }
  return ids.size;
}

function getRoomStudentsList(room) {
  const onlineRolls = new Set();
  for (const meta of room.clients.values()) {
    if (!meta.isFaculty && meta.rollNo) onlineRolls.add(meta.rollNo);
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
    totalReviews,
    avgRating,
    tagCounts,
    ratingCounts,
    comments
  };
}

function visibleItemsFor(room, clientId, isFaculty) {
  if (isFaculty) return room.items;
  return room.items.filter((it) => it.type === "doubt" || (clientId && it.clientId === clientId));
}

function buildSnapshot(room, clientId, isFaculty, rollNo) {
  return {
    roomCode: room.roomCode,
    className: room.className,
    facultyName: room.facultyName || "",
    pausedMistakes: room.pausedMistakes,
    pausedDoubts: room.pausedDoubts,
    connectedCount: getUniqueStudentCount(room),
    students: isFaculty ? getRoomStudentsList(room) : undefined,
    blockedRolls: isFaculty ? Array.from(room.blockedRolls) : undefined,
    items: visibleItemsFor(room, clientId, isFaculty).map((it) => serializeItem(it, clientId, isFaculty)),
    resources: room.resources.map(serializeResource),
    review: buildReviewSummary(room, rollNo, isFaculty)
  };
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

function broadcastSnapshot(room) {
  broadcast(room, "snapshot", (clientId, isFaculty, rollNo) => buildSnapshot(room, clientId, isFaculty, rollNo));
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

function verifyAdmin(req, bodyToken) {
  const token = bodyToken || req.headers["x-admin-token"];
  return token ? adminTokens.get(token) || null : null;
}

function buildAdminDashboardPayload() {
  return {
    admins: db.admins.map((a) => ({
      id: a.id,
      name: a.name,
      username: a.username,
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

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === "/" ? "/index.html" : reqPath;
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
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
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
      classes: db.classes.filter((c) => c.active !== false).map((c) => ({
        roomCode: c.roomCode,
        name: c.name
      }))
    });
    return;
  }

  // Real-time event stream
  if (req.method === "GET" && pathname === "/api/stream") {
    const reqCode = (reqUrl.searchParams.get("room") || defaultRoomCode).trim().toUpperCase();
    const clientId = (reqUrl.searchParams.get("clientId") || "").slice(0, 64);
    const rollNo = normalizeRollNo(reqUrl.searchParams.get("rollNo"));
    const facultyToken = (reqUrl.searchParams.get("facultyToken") || "").trim();
    const room = getRoom(reqCode);

    if (!room) {
      json(res, 404, { error: "Room code not found. Check the code on the board." });
      return;
    }

    const isFaculty = Boolean(facultyToken && room.facultyTokens.has(facultyToken));
    if (!isFaculty && rollNo && room.blockedRolls.has(rollNo)) {
      json(res, 403, { error: `Roll No ${rollNo} was removed from this session.` });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.write(": connected\n\n");

    room.clients.set(res, { clientId, isFaculty, rollNo });
    sendSse(res, "snapshot", buildSnapshot(room, clientId, isFaculty, rollNo));
    broadcast(room, "presence", (_cid, fac) => ({
      connectedCount: getUniqueStudentCount(room),
      students: fac ? getRoomStudentsList(room) : undefined
    }));

    req.on("close", () => {
      room.clients.delete(res);
      broadcast(room, "presence", (_cid, fac) => ({
        connectedCount: getUniqueStudentCount(room),
        students: fac ? getRoomStudentsList(room) : undefined
      }));
    });
    return;
  }

  // ==================== ADMIN AUTH & MANAGEMENT ====================
  if (req.method === "POST" && pathname === "/api/admin/signup") {
    try {
      const body = await parseJsonBody(req);
      // Lock public admin signup once an initial admin exists unless ADMIN_SETUP_KEY is supplied
      const setupKey = (process.env.ADMIN_SETUP_KEY || "").trim();
      if (db.admins.length > 0 && (!setupKey || String(body.setupKey || "").trim() !== setupKey)) {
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
      const { salt, hash } = hashPassword(password);
      const admin = {
        id: crypto.randomBytes(6).toString("hex"),
        name,
        username,
        salt,
        hash,
        assignedBy: "Sign-up",
        createdAt: Date.now()
      };
      db.admins.push(admin);
      saveDb();

      const token = crypto.randomBytes(20).toString("hex");
      adminTokens.set(token, { adminId: admin.id, username: admin.username, name: admin.name });
      json(res, 201, {
        ok: true,
        token,
        admin: { id: admin.id, name: admin.name, username: admin.username }
      });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/login") {
    try {
      const body = await parseJsonBody(req);
      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");
      const admin = db.admins.find((a) => a.username === username);
      if (!admin || !verifyPassword(password, admin.salt, admin.hash)) {
        json(res, 401, { error: "Invalid username/email or password." });
        return;
      }
      const token = crypto.randomBytes(20).toString("hex");
      adminTokens.set(token, { adminId: admin.id, username: admin.username, name: admin.name });
      json(res, 200, {
        ok: true,
        token,
        admin: { id: admin.id, name: admin.name, username: admin.username }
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

  // Assign another person as Admin
  if (req.method === "POST" && pathname === "/api/admin/assign-admin") {
    try {
      const body = await parseJsonBody(req);
      const currentAdmin = verifyAdmin(req, body.adminToken);
      if (!currentAdmin) {
        json(res, 403, { error: "Admin login required." });
        return;
      }
      const name = String(body.name || "").trim().slice(0, 60);
      const username = String(body.username || "").trim().toLowerCase().slice(0, 60);
      const password = String(body.password || "");
      if (!name || !username || password.trim().length < 4) {
        json(res, 400, { error: "Name, username/email, and non-blank password (4+ chars) required." });
        return;
      }
      if (db.admins.some((a) => a.username === username)) {
        json(res, 409, { error: "Admin with this username already exists." });
        return;
      }
      const { salt, hash } = hashPassword(password);
      db.admins.push({
        id: crypto.randomBytes(6).toString("hex"),
        name,
        username,
        salt,
        hash,
        assignedBy: currentAdmin.name,
        createdAt: Date.now()
      });
      saveDb();
      json(res, 201, { ok: true, dashboard: buildAdminDashboardPayload() });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return;
  }

  // Admin manages Faculties
  if (req.method === "POST" && pathname === "/api/admin/faculties") {
    try {
      const body = await parseJsonBody(req);
      const admin = verifyAdmin(req, body.adminToken);
      if (!admin) {
        json(res, 403, { error: "Admin login required." });
        return;
      }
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
    const admin = verifyAdmin(req);
    if (!admin) {
      json(res, 403, { error: "Admin login required." });
      return;
    }
    db.faculties = db.faculties.filter((f) => f.id !== delFacMatch[1]);
    saveDb();
    json(res, 200, { ok: true, dashboard: buildAdminDashboardPayload() });
    return;
  }

  // Admin creates a Class Session (creates live Room + links Faculty & Students)
  if (req.method === "POST" && pathname === "/api/admin/classes") {
    try {
      const body = await parseJsonBody(req);
      const admin = verifyAdmin(req, body.adminToken);
      if (!admin) {
        json(res, 403, { error: "Admin login required." });
        return;
      }
      const name = String(body.name || "").trim().slice(0, 70);
      if (!name) {
        json(res, 400, { error: "Class name is required (e.g. CSD-301 DBMS)." });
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
    const admin = verifyAdmin(req);
    if (!admin) {
      json(res, 403, { error: "Admin login required." });
      return;
    }
    const code = delClassMatch[1];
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

  // Admin manages Students
  if (req.method === "POST" && pathname === "/api/admin/students") {
    try {
      const body = await parseJsonBody(req);
      const admin = verifyAdmin(req, body.adminToken);
      if (!admin) {
        json(res, 403, { error: "Admin login required." });
        return;
      }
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
    const admin = verifyAdmin(req);
    if (!admin) {
      json(res, 403, { error: "Admin login required." });
      return;
    }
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
      const body = await parseJsonBody(req);
      const room = getRoom(body.roomCode || defaultRoomCode);
      if (!room) {
        json(res, 404, { error: "Room code not found." });
        return;
      }
      const pin = String(body.pin || "").trim();
      const matchedFaculty = db.faculties.find((f) => f.code === pin);
      if (!pin || (pin !== room.facultyPin && !matchedFaculty)) {
        json(res, 403, { error: "Incorrect Faculty Code." });
        return;
      }
      const typedName = String(body.facultyName || "").trim().slice(0, 60);
      const resolvedName = (matchedFaculty && matchedFaculty.name) || room.facultyName || typedName || "";
      if (resolvedName && !room.facultyName) {
        room.facultyName = resolvedName;
      }
      const token = crypto.randomBytes(16).toString("hex");
      room.facultyTokens.add(token);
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
            item: serializeItem(item, meta.clientId, meta.isFaculty),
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
      broadcast(room, "presence", (_cid, fac) => ({
        connectedCount: getUniqueStudentCount(room),
        students: fac ? getRoomStudentsList(room) : undefined
      }));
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
      } else if (action === "start_review") {
        room.reviewOpen = true;
        broadcastSnapshot(room);
        json(res, 200, { ok: true, reviewOpen: true });
      } else if (action === "close_review") {
        room.reviewOpen = false;
        broadcastSnapshot(room);
        json(res, 200, { ok: true, reviewOpen: false });
      } else if (action === "new_room") {
        let code = randomRoomCode();
        while (rooms.has(code)) code = randomRoomCode();
        const nextRoom = createRoomState(code, room.facultyPin, `Class ${code}`);
        for (const t of room.facultyTokens) nextRoom.facultyTokens.add(t);
        rooms.set(code, nextRoom);
        if (room.roomCode === defaultRoomCode) defaultRoomCode = code;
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

  if (pathname.startsWith("/api/")) {
    json(res, 404, { error: "API endpoint not found." });
    return;
  }

  if (req.method === "GET") {
    serveStatic(pathname, res);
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
}

module.exports = { server, rooms, db, getDefaultRoomCode: () => defaultRoomCode };

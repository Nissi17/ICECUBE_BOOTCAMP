const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Configure isolated temporary test environment BEFORE requiring server.js
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spot-qa-auth-"));
process.env.DATA_DIR = tempDataDir;
process.env.SPOT_DISABLE_SUPABASE = "1";
process.env.ADMIN_SETUP_KEY = "QA_TEST_SETUP_KEY";
delete process.env.SINGLE_DEVICE_LOGIN;

const spotDir = path.resolve(__dirname, "..");
const { server } = require(path.join(spotDir, "server.js"));

let base = "";

const QA_ADMIN = {
  name: "QA Admin",
  username: "qa.admin@college.edu",
  password: "QaAdminPass123",
  setupKey: "QA_TEST_SETUP_KEY",
  id: "",
  token: ""
};

// Three fake user accounts (2 students + 1 faculty)
const QA_USER1 = {
  rollNo: "24QA001",
  name: "QA User One",
  username: "qa.user1@college.edu",
  password: "QaUser1Pass123",
  id: "",
  token: ""
};

const QA_USER2 = {
  rollNo: "24QA002",
  name: "QA User Two",
  username: "qa.user2@college.edu",
  password: "QaUser2Pass123",
  id: "",
  token: ""
};

const QA_USER3 = {
  name: "Dr. QA User Three",
  department: "Computer Science",
  username: "qa.user3@college.edu",
  password: "QaUser3Pass123",
  id: "",
  token: "",
  roomCode: "QA01"
};

test.before(async () => {
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // Bootstrap 1 fake admin in safe isolated DATA_DIR
  const adminRes = await (await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-Admin-Browser" },
    body: JSON.stringify({
      name: QA_ADMIN.name,
      username: QA_ADMIN.username,
      password: QA_ADMIN.password,
      setupKey: QA_ADMIN.setupKey
    })
  })).json();
  assert.equal(adminRes.ok, true, "QA Admin bootstrap must succeed");
  QA_ADMIN.id = adminRes.admin.id;
  QA_ADMIN.token = adminRes.token;

  // Create fake Faculty (User 3) and assign live classroom QA01
  const facRes = await (await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-Browser" },
    body: JSON.stringify({
      name: QA_USER3.name,
      department: QA_USER3.department,
      username: QA_USER3.username,
      password: QA_USER3.password
    })
  })).json();
  assert.equal(facRes.ok, true);
  QA_USER3.id = facRes.faculty.id;

  const clsRes = await (await fetch(`${base}/api/admin/classes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-Browser" },
    body: JSON.stringify({
      name: "QA-101 Security Engineering",
      roomCode: QA_USER3.roomCode,
      facultyId: QA_USER3.id
    })
  })).json();
  assert.equal(clsRes.ok, true);

  // Create fake Student 1 (User 1) and Student 2 (User 2) assigned to QA01
  for (const stu of [QA_USER1, QA_USER2]) {
    const sRes = await (await fetch(`${base}/api/admin/students`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-Browser" },
      body: JSON.stringify({
        rollNo: stu.rollNo,
        name: stu.name,
        username: stu.username,
        password: stu.password,
        roomCode: QA_USER3.roomCode
      })
    })).json();
    assert.equal(sRes.ok, true);
    stu.id = sRes.student.id;
  }
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  } catch (_) {}
});

test("QA-01: Valid login for Admin, Student 1, Student 2, and Faculty 3", async () => {
  const admRes = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-Admin-UA" },
    body: JSON.stringify({ username: QA_ADMIN.username, password: QA_ADMIN.password })
  });
  assert.equal(admRes.status, 200);
  const admCookie = admRes.headers.get("set-cookie") || "";
  assert.ok(admCookie.includes("HttpOnly") && admCookie.includes("SameSite=Strict"));
  const admData = await admRes.json();
  assert.equal(admData.ok, true);
  assert.match(admData.token, /^[0-9a-f]{64}$/i);
  assert.equal(admData.admin.role, "admin");
  assert.equal(admData.admin.username, QA_ADMIN.username);
  QA_ADMIN.token = admData.token;

  for (const stu of [QA_USER1, QA_USER2]) {
    const r = await fetch(`${base}/api/student/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": `QA-${stu.rollNo}-UA` },
      body: JSON.stringify({ username: stu.username, password: stu.password, roomCode: QA_USER3.roomCode })
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.match(body.token, /^[0-9a-f]{64}$/i);
    assert.equal(body.student.rollNo, stu.rollNo);
    assert.equal(body.roomCode, QA_USER3.roomCode);
    stu.token = body.token;
  }

  const facRes = await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-Faculty-UA" },
    body: JSON.stringify({ username: QA_USER3.username, password: QA_USER3.password, roomCode: QA_USER3.roomCode })
  });
  assert.equal(facRes.status, 200);
  const facBody = await facRes.json();
  assert.equal(facBody.ok, true);
  assert.match(facBody.token, /^[0-9a-f]{64}$/i);
  assert.equal(facBody.faculty.username, QA_USER3.username);
  assert.equal(facBody.roomCode, QA_USER3.roomCode);
  QA_USER3.token = facBody.token;
});

test("QA-02: Invalid login rejects wrong password & non-existent account with 401 and no token", async () => {
  const attempts = [
    ["/api/admin/login", { username: QA_ADMIN.username, password: "WrongAdminPassword1" }],
    ["/api/student/login", { username: QA_USER1.username, password: "WrongStudentPassword1" }],
    ["/api/faculty/auth", { username: QA_USER3.username, password: "WrongFacultyPassword1" }],
    ["/api/student/login", { username: "nonexistent.qa@college.edu", password: "SomePassword123" }]
  ];
  for (const [endpoint, payload] of attempts) {
    const res = await fetch(`${base}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    assert.equal(res.status, 401, `${endpoint} must return 401 on invalid credentials`);
    assert.equal(res.headers.get("set-cookie"), null, "Must not set auth cookie on failure");
    const body = await res.json();
    assert.equal(body.token, undefined);
  }
});

test("QA-03: Duplicate registration rejected across same-role & cross-role collisions", async () => {
  const dupStuEmail = await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Duplicate Email User",
      rollNo: "24QA999",
      username: QA_USER1.username.toUpperCase(),
      password: "ValidPassword123",
      roomCode: QA_USER3.roomCode
    })
  });
  assert.equal(dupStuEmail.status, 409);

  const dupRoll = await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Duplicate Roll User",
      rollNo: QA_USER2.rollNo,
      username: "fresh.unique@college.edu",
      password: "ValidPassword123",
      roomCode: QA_USER3.roomCode
    })
  });
  assert.equal(dupRoll.status, 409);

  const crossRoleEmail = await fetch(`${base}/api/student/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Cross Role User",
      rollNo: "24QA998",
      username: QA_USER3.username,
      password: "ValidPassword123",
      roomCode: QA_USER3.roomCode
    })
  });
  assert.equal(crossRoleEmail.status, 409);

  const dupAdmin = await fetch(`${base}/api/admin/assign-admin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-UA" },
    body: JSON.stringify({ name: "Dup Admin", username: QA_ADMIN.username, password: "ValidPassword123" })
  });
  assert.equal(dupAdmin.status, 409);

  const dupFaculty = await fetch(`${base}/api/admin/faculties`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-UA" },
    body: JSON.stringify({ name: "Dup Fac", department: "CS", username: QA_USER3.username, password: "ValidPassword123" })
  });
  assert.equal(dupFaculty.status, 409);

  const extraAdminSignup = await fetch(`${base}/api/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Rogue Admin", username: "rogue.admin@college.edu", password: "ValidPassword123", setupKey: QA_ADMIN.setupKey })
  });
  assert.equal(extraAdminSignup.status, 403);
});

test("QA-04: Empty / whitespace credentials rejected with 400 Bad Request", async () => {
  const emptyCases = [
    ["/api/admin/login", { username: "", password: "" }],
    ["/api/admin/login", { username: "   ", password: "   " }],
    ["/api/student/login", { username: "", password: "" }],
    ["/api/faculty/auth", { username: "", password: "" }],
    ["/api/student/signup", { name: "", rollNo: "", username: "", password: "" }]
  ];
  for (const [endpoint, payload] of emptyCases) {
    const res = await fetch(`${base}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    assert.equal(res.status, 400, `${endpoint} must return 400 for empty credentials`);
  }
});

test("QA-05: Role-specific dashboard endpoints & client routing logic direct each user to their own dashboard", async () => {
  // Backend session introspection returns strict role-scoped identity
  const admMe = await (await fetch(`${base}/api/admin/me`, {
    headers: { "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-UA" }
  })).json();
  assert.equal(admMe.role, "admin");
  assert.equal(admMe.admin.username, QA_ADMIN.username);

  const u1Me = await (await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": QA_USER1.token, "User-Agent": `QA-${QA_USER1.rollNo}-UA` }
  })).json();
  assert.equal(u1Me.role, "student");
  assert.equal(u1Me.student.rollNo, QA_USER1.rollNo);

  const u3Me = await (await fetch(`${base}/api/faculty/me?room=${QA_USER3.roomCode}`, {
    headers: { "X-Faculty-Token": QA_USER3.token, "User-Agent": "QA-Faculty-UA" }
  })).json();
  assert.equal(u3Me.role, "faculty");
  assert.equal(u3Me.faculty.username, QA_USER3.username);
  assert.equal(u3Me.roomCode, QA_USER3.roomCode);

  // Verify frontend app.js login/restore routing logic maps each role to its matching dashboard view
  const appJs = fs.readFileSync(path.join(spotDir, "public", "app.js"), "utf8");
  assert.match(appJs, /studentLoginForm\.addEventListener\("submit"[\s\S]*?showScreen\("student"\)/);
  assert.match(appJs, /facultyAuthForm\.addEventListener\("submit"[\s\S]*?showScreen\("faculty"\)/);
  assert.match(appJs, /adminLoginForm\.addEventListener\("submit"[\s\S]*?showScreen\("admin"\)/);
});

test("QA-06: Cross-user access & IDOR parameter tampering blocked", async () => {
  // User 1 posts a private mistake alert
  const postU1 = await fetch(`${base}/api/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Student-Token": QA_USER1.token,
      "User-Agent": `QA-${QA_USER1.rollNo}-UA`
    },
    body: JSON.stringify({
      roomCode: QA_USER3.roomCode,
      type: "mistake",
      text: "Private mistake from QA User 1",
      isPrivate: true
    })
  });
  assert.equal(postU1.status, 201);
  const createdItem = (await postU1.json()).item;

  // User 2 tries accessing User 1's /me profile via query param spoofing
  assert.equal((await fetch(`${base}/api/student/me?studentId=${QA_USER1.id}&rollNo=${QA_USER1.rollNo}`, {
    headers: { "X-Student-Token": QA_USER2.token, "User-Agent": `QA-${QA_USER2.rollNo}-UA` }
  })).status, 403);

  // User 2 tries accessing User 1's snapshot via ?rollNo=24QA001
  assert.equal((await fetch(`${base}/api/snapshot?room=${QA_USER3.roomCode}&role=student&rollNo=${QA_USER1.rollNo}`, {
    headers: { "X-Student-Token": QA_USER2.token, "User-Agent": `QA-${QA_USER2.rollNo}-UA` }
  })).status, 403);

  // User 2 tries impersonating User 1 when posting an item
  assert.equal((await fetch(`${base}/api/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Student-Token": QA_USER2.token,
      "User-Agent": `QA-${QA_USER2.rollNo}-UA`
    },
    body: JSON.stringify({
      roomCode: QA_USER3.roomCode,
      rollNo: QA_USER1.rollNo,
      type: "doubt",
      text: "Impersonation attempt"
    })
  })).status, 403);

  // User 2's legitimate snapshot MUST NOT leak User 1's private alert
  const snapU2 = await (await fetch(`${base}/api/snapshot?room=${QA_USER3.roomCode}&role=student`, {
    headers: { "X-Student-Token": QA_USER2.token, "User-Agent": `QA-${QA_USER2.rollNo}-UA` }
  })).json();
  assert.ok(!snapU2.items.some((i) => i.id === createdItem.id), "User 2 must not see User 1's private alert");
});

test("QA-07: Simultaneous logins isolate distinct users and enforce single-device invalidation for same user", async () => {
  // Part A: Simultaneous active sessions across 4 distinct accounts do not cross-contaminate
  const [rAdm, rU1, rU2, rU3] = await Promise.all([
    fetch(`${base}/api/admin/me`, { headers: { "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-UA" } }),
    fetch(`${base}/api/student/me`, { headers: { "X-Student-Token": QA_USER1.token, "User-Agent": `QA-${QA_USER1.rollNo}-UA` } }),
    fetch(`${base}/api/student/me`, { headers: { "X-Student-Token": QA_USER2.token, "User-Agent": `QA-${QA_USER2.rollNo}-UA` } }),
    fetch(`${base}/api/faculty/me`, { headers: { "X-Faculty-Token": QA_USER3.token, "User-Agent": "QA-Faculty-UA" } })
  ]);
  assert.equal((await rAdm.json()).admin.username, QA_ADMIN.username);
  assert.equal((await rU1.json()).student.rollNo, QA_USER1.rollNo);
  assert.equal((await rU2.json()).student.rollNo, QA_USER2.rollNo);
  assert.equal((await rU3.json()).faculty.username, QA_USER3.username);

  // Part B: Same user (User 2) logs in on a second device -> old token revoked, new token works, other users unaffected
  const oldU2Token = QA_USER2.token;
  const secondDevice = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-24QA002-Device2" },
    body: JSON.stringify({ username: QA_USER2.username, password: QA_USER2.password, roomCode: QA_USER3.roomCode })
  })).json();
  assert.equal(secondDevice.ok, true);
  assert.notEqual(secondDevice.token, oldU2Token);
  QA_USER2.token = secondDevice.token;

  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": oldU2Token, "User-Agent": `QA-${QA_USER2.rollNo}-UA` }
  })).status, 401, "User 2 Device 1 token must expire on new login");
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": QA_USER2.token, "User-Agent": "QA-24QA002-Device2" }
  })).status, 200);
  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": QA_USER1.token, "User-Agent": `QA-${QA_USER1.rollNo}-UA` }
  })).status, 200, "User 1 session must stay active");
});

test("QA-08: Idle session expiry invalidates sessions and rejects further API access", async () => {
  const prevIdle = process.env.SESSION_IDLE_MS;
  process.env.SESSION_IDLE_MS = "100";
  try {
    await new Promise((r) => setTimeout(r, 150));
    assert.equal((await fetch(`${base}/api/student/me`, {
      headers: { "X-Student-Token": QA_USER1.token, "User-Agent": `QA-${QA_USER1.rollNo}-UA` }
    })).status, 401);
    assert.equal((await fetch(`${base}/api/faculty/me`, {
      headers: { "X-Faculty-Token": QA_USER3.token, "User-Agent": "QA-Faculty-UA" }
    })).status, 401);
    assert.equal((await fetch(`${base}/api/admin/me`, {
      headers: { "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-UA" }
    })).status, 401);
  } finally {
    if (prevIdle === undefined) delete process.env.SESSION_IDLE_MS;
    else process.env.SESSION_IDLE_MS = prevIdle;
  }
});

test("QA-09: Logout revokes server token & clears HttpOnly cookie", async () => {
  // Fresh login for User 1 & Admin
  const u1Login = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": `QA-${QA_USER1.rollNo}-UA` },
    body: JSON.stringify({ username: QA_USER1.username, password: QA_USER1.password, roomCode: QA_USER3.roomCode })
  })).json();
  QA_USER1.token = u1Login.token;

  const admLogin = await (await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-Admin-UA" },
    body: JSON.stringify({ username: QA_ADMIN.username, password: QA_ADMIN.password })
  })).json();
  QA_ADMIN.token = admLogin.token;

  const logoutU1 = await fetch(`${base}/api/student/logout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Student-Token": QA_USER1.token, "User-Agent": `QA-${QA_USER1.rollNo}-UA` },
    body: JSON.stringify({})
  });
  assert.equal(logoutU1.status, 200);
  const clearHdr = logoutU1.headers.get("set-cookie") || "";
  assert.ok(clearHdr.includes("Max-Age=0") && clearHdr.includes("HttpOnly") && clearHdr.includes("SameSite=Strict"));

  assert.equal((await fetch(`${base}/api/student/me`, {
    headers: { "X-Student-Token": QA_USER1.token, "User-Agent": `QA-${QA_USER1.rollNo}-UA` }
  })).status, 401, "Logged-out student token must be invalid");

  // Admin session remains active after student logout
  assert.equal((await fetch(`${base}/api/admin/me`, {
    headers: { "X-Admin-Token": QA_ADMIN.token, "User-Agent": "QA-Admin-UA" }
  })).status, 200);
});

test("QA-10: Direct URL access cannot expose protected data or bypass auth", async () => {
  // Direct unauthenticated requests to protected API URLs & query-tampered URLs
  assert.equal((await fetch(`${base}/api/student/me?studentId=${QA_USER2.id}&rollNo=${QA_USER2.rollNo}`)).status, 401);
  assert.equal((await fetch(`${base}/api/faculty/me?room=${QA_USER3.roomCode}&facultyId=${QA_USER3.id}`)).status, 401);
  assert.equal((await fetch(`${base}/api/snapshot?room=${QA_USER3.roomCode}&role=faculty`)).status, 401);
  assert.equal((await fetch(`${base}/api/resources/${QA_USER3.roomCode}/abcdef123456/download`)).status, 401);
  assert.equal((await fetch(`${base}/admin`)).status, 404);

  // Direct HTML access includes strict no-store headers (no sensitive dashboard HTML/data cached or rendered)
  const htmlRes = await fetch(`${base}/?room=${QA_USER3.roomCode}&role=admin&userId=${QA_ADMIN.id}`);
  assert.equal(htmlRes.status, 200);
  const cc = (htmlRes.headers.get("cache-control") || "").toLowerCase();
  assert.ok(cc.includes("no-store") && cc.includes("no-cache") && cc.includes("must-revalidate") && cc.includes("private"));
  const htmlText = await htmlRes.text();
  assert.ok(!htmlText.includes(QA_ADMIN.username) && !htmlText.includes(QA_USER1.rollNo));
});

test("QA-11: Unauthorized admin access blocked for unauthenticated, student, and faculty users", async () => {
  // Re-login User 1 & User 3 with valid non-admin sessions
  const u1 = await (await fetch(`${base}/api/student/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-U1-Final" },
    body: JSON.stringify({ username: QA_USER1.username, password: QA_USER1.password })
  })).json();
  const u3 = await (await fetch(`${base}/api/faculty/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "QA-U3-Final" },
    body: JSON.stringify({ username: QA_USER3.username, password: QA_USER3.password })
  })).json();

  const adminRoutes = [
    ["GET", "/api/admin/dashboard"],
    ["POST", "/api/admin/students"],
    ["POST", "/api/admin/faculties"],
    ["POST", "/api/admin/departments"],
    ["POST", "/api/admin/extract"],
    ["DELETE", `/api/admin/students/${QA_USER2.id}`]
  ];

  for (const [method, url] of adminRoutes) {
    // Unauthenticated
    const r0 = await fetch(`${base}${url}`, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : "{}" });
    assert.equal(r0.status, 403, `Unauthenticated ${method} ${url} must be 403`);

    // Student token
    const r1 = await fetch(`${base}${url}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Student-Token": u1.token, "User-Agent": "QA-U1-Final" },
      body: method === "GET" || method === "DELETE" ? undefined : "{}"
    });
    assert.equal(r1.status, 403, `Student ${method} ${url} must be 403`);

    // Faculty token
    const r3 = await fetch(`${base}${url}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Faculty-Token": u3.token, "User-Agent": "QA-U3-Final" },
      body: method === "GET" || method === "DELETE" ? undefined : "{}"
    });
    assert.equal(r3.status, 403, `Faculty ${method} ${url} must be 403`);
  }

  assert.equal((await fetch(`${base}/api/admin/me`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/me`, { headers: { "X-Student-Token": u1.token, "User-Agent": "QA-U1-Final" } })).status, 401);
  assert.equal((await fetch(`${base}/api/admin/me`, { headers: { "X-Faculty-Token": u3.token, "User-Agent": "QA-U3-Final" } })).status, 401);
});

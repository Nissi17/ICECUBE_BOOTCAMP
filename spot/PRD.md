# Product Requirements Document (PRD): Spot Classroom
**Team Name:** Spotters 
---
**Team Members:** Y.Jitesh Reddy, K.Shiva Kumar , A.Nissi
---
**Version:** 1.1 (v1 Classroom Core Implemented + v2 Production Architecture Spec)  
**Date:** December 2026  
**Repository:** [Spot Classroom](https://github.com/Jiteshreddy123/spot)  

---

## 1. Executive Summary

**Spot** is a real-time classroom micro-interaction web platform built to solve hesitation, noise, and lost feedback inside 60–300+ student college lectures. Instead of interrupting a lecturer loudly or forgetting syllabus doubts, students join in seconds via QR code or short Room Code and can privately alert faculty about board mistakes, upvote shared class doubts, access shared notes/files, complete live PDF-generated AI quizzes, and leave end-of-class ratings.

---

## 2. Target Users & Roles

1. **Student** (Mobile-first, quick entry):
   - Joins via QR scan or Room Code + Roll No.
   - Flags board mistakes privately to faculty without peer visibility.
   - Asks doubts publicly (masked Roll No to peers) or upvotes existing doubts (`+1 Same`).
   - Downloads lecture notes/files, takes live quizzes, and submits end-of-class feedback.
2. **Faculty** (Laptop/tablet podium dashboard):
   - Enters with Room Code + Faculty Code (`PIN`).
   - Sees a live prioritized feed (mistakes highlighted urgently with optional audio chime).
   - Views every sender's Roll No, marks items `Checking` / `Rectified` / `Answered`, toggles per-feed `Pause`, moderates the `Students` roster (live online indicator + instant `Remove`), shares files/text notes, runs **PDF AI Quizzes**, and triggers **End & Review**.
3. **Institutional Admin** (Department/college setup):
   - Authenticated via scrypt-hashed password (`POST /api/admin/login`).
   - Manages **Faculty accounts**, **Classrooms / Room Codes**, **Student Roll No rosters**, and assigns secondary admins.

---

## 3. Implemented Capabilities (Current v1.0)

| Module | Status | Key Details |
| :--- | :---: | :--- |
| **Role Gate & Auth** | Done | 3-card gate (`Student`, `Faculty`, `Admin`), scrypt password hashing, token auth headers |
| **Private Mistake Alerts** | Done | Visible only to sender + Faculty; shows `Rectified · Thanks for spotting!` when resolved |
| **Shared Class Doubts** | Done | Anonymous to peers, Roll No visible to Faculty; `+1 Same` per-Roll-No upvoting |
| **Faculty Controls & Moderation** | Done | Chime toggle, per-panel `Pause` (`Mistakes` / `Doubts`), `Clear Fixed`, `New Room`, `Students` roster & instant kick/block |
| **QR & Join Link Modal** | Done | Clickable `Room <CODE>` badge opens QR SVG, `Room <CODE>`, labeled `Link` + `Copy Link` button |
| **Resource Sharing** | Done | Up to 5 MB attachments (`data/uploads/`) + notes/code snippets pushed live |
| **PDF AI Quiz Generator** | Done | PDF upload / topic notes -> `Easy`/`Medium`/`Hard`, `3/5/10/15` Qs, `Single`/`Multiple`/`True-False`/`Mixed` powered by `GEMINI_API_KEY` |
| **Post-Class Private AI Doubt Answers** | Done | On `End & Review`, Gemini AI privately answers any unresolved student doubts (visible only to the asking student) |
| **End-of-Class Review** | Done | 1–5 stars + quick tags + optional comment (1 per Roll No) aggregated in real time |
| **Bandwidth Optimizations** | Done | `ETag` (`304 Not Modified`), `gzip` static compression, `50ms` SSE snapshot coalescing |

---

## 4. v2.0 Production Deployment Architecture (Recommended Upgrades)

### 4.1 Cloud Database: PostgreSQL (Supabase or Neon)
- **Why PostgreSQL**: Spot relies on relational classroom structures (`admins`, `faculties`, `classes`, `students`, `items`, `votes`, `quizzes`, `quiz_submissions`, `reviews`) and unique constraints (`(room_id, roll_no)` for votes, reviews, and quiz attempts).
- **Recommended Providers**:
  - **Supabase (Managed PostgreSQL)** — best all-in-one fit because it provides Postgres + connection pooling (Supavisor) + built-in S3-compatible **Supabase Storage** in one free tier.
  - **Neon Postgres** — best serverless Postgres choice if deploying files separately to Cloudflare R2 (supports branching, scale-to-zero, and built-in PgBouncer pooling).
- **Core Tables**:
  - `institutions_admins (id, name, username, password_hash, password_salt, assigned_by, created_at)`
  - `faculties (id, name, department, code_hash, created_at)`
  - `classes (room_code PK, name, faculty_id FK, active, created_at)`
  - `rosters (id, class_room_code FK, roll_no, student_name, pin_hash, active_client_id, blocked, UNIQUE(class_room_code, roll_no))`
  - `items (id, room_code FK, type, text, roll_no, client_id, status, created_at)`
  - `item_votes (item_id FK, roll_no, PRIMARY KEY(item_id, roll_no))`
  - `quizzes (id, room_code FK, title, difficulty, question_model, launched, questions_jsonb, created_at)`
  - `quiz_submissions (quiz_id FK, roll_no, answers_jsonb, score, total, submitted_at, PRIMARY KEY(quiz_id, roll_no))`
  - `reviews (room_code FK, roll_no, rating, tags_jsonb, comment, created_at, PRIMARY KEY(room_code, roll_no))`

### 4.2 Heavy Traffic & Bandwidth Spike Prevention
1. **Current Built-In Protections**:
   - `gzip` response compression + `ETag` caching (`304 Not Modified`) for static UI assets (`~70–80%` bandwidth reduction).
   - `50ms` SSE broadcast coalescing so rapid bursts (e.g., 150 students upvoting or submitting a quiz together) merge into one broadcast.
   - Server-side rate limiting (`3.5s` per-student post cooldown).
2. **Production Scaling Upgrade**:
   - **Incremental SSE Delta Events** (`vote_delta`, `item_added`, `quiz_score_tick`) instead of re-sending full room snapshots on every click (drops per-event broadcast size from ~5 KB to ~120 bytes).
   - **Redis (Upstash Redis) Pub/Sub + Rate Limiting**: Enables multiple Node.js instances behind a load balancer to share live room SSE broadcasts, session tokens, and distributed rate limits.
   - **CDN Edge Caching (Cloudflare)**: Cache `index.html`, `app.js`, `style.css`, and `qr.js` at the edge so origin servers only handle lightweight API & SSE traffic.

### 4.3 Host-Agnostic Object Storage
Because hosting is not locked in yet, uploads must **never** stay on container disk (`data/uploads/` wipes on container restarts/deploys).
- **Primary Recommendation — Cloudflare R2**: S3-compatible API (`@aws-sdk/client-s3`), **10 GB free storage**, and **\$0 egress fees** (crucial when 200 students download a 4 MB PDF slide deck simultaneously).
- **Alternative — Supabase Storage**: Great if already using Supabase Postgres; supports signed temporary download URLs directly from CDN without routing 5 MB files through the Node.js process.
- **Upload Flow (Presigned URLs)**: Faculty requests a signed upload URL -> browser uploads PDF/file directly to R2/Supabase -> Spot stores only the object key & metadata in Postgres -> Students download via short-lived CDN/signed URL.

### 4.4 Anti-Impersonation (Stopping Fake Roll Number Use)
Self-entered Roll Nos are vulnerable to a student typing a classmate's Roll No. Spot supports a **3-tier verification model** controlled by Admin & Faculty:
1. **Tier 1 — Roster Lock + Active Device Session Binding (Fastest, zero friction)**:
   - Admin uploads class Roll Nos (`rosters` table). Faculty toggles **Enforce Class Roster Only**.
   - Once `23CSD041` enters from device A, `rosters.active_client_id` binds to their browser session. If someone on device B tries `23CSD041`, Spot blocks it (`409 Active on another device`) unless Faculty clicks **Release Device** in the `Students` roster modal.
2. **Tier 2 — Student Join PIN (Admin/Faculty Controlled)**:
   - Admin generates a unique **4-digit Join PIN** per Roll No (or allows students to set a secret PIN on first entry). Joining requires `Roll No + Personal PIN`. Admin/Faculty can reset a forgotten PIN in one click.
3. **Tier 3 — Institutional SSO / College Email Verification (Real-world gold standard)**:
   - Bind Roll No to `@college.edu` Google/Microsoft OAuth or one-time email OTP during enrollment so identity is cryptographically verified once per semester.

---

## 5. Automated Testing Strategy

All core API, security, PDF parsing, quiz scoring, and real-time SSE contracts are tested via Node's native test runner (`node --test test/spot.test.js`):
- **Syntax & Static Verification**: Validates `server.js`, `public/app.js`, `public/qr.js`, and HTML structural invariants (`#btn-copy-link` inside `#qr-modal`, etc.).
- **Security Regression Tests**: First-admin lock (`403`), weak code rejection (`400`), empty file rejection (`400`), Roll No validation on votes/posts/reviews, XSS HTML escaping checks.
- **Quiz Engine Tests**: Verifies `503` when `GEMINI_API_KEY` is missing, Gemini PDF (`inline_data`) and topic-based generation across `single` / `multiple` / `truefalse` / `mixed` models, SSE draft invisibility, pre-submit answer key secrecy, exact score grading, and `409` duplicate submission block.
- **Bandwidth Tests**: Static asset `ETag` `304` negotiation and `gzip` encoding verification.

---

## 6. Environment Configuration (`.env`)

Required/optional keys (stored in `.env`, excluded from Git):
- `PORT` — HTTP server port (default `3000`)
- `FACULTY_CODE` — Optional fixed faculty passcode
- `GEMINI_API_KEY` — Google Gemini API key for live AI PDF-to-Quiz analysis
- *(Planned v2)* `DATABASE_URL`, `REDIS_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`

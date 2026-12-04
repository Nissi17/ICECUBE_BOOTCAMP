# Spot — Live Classroom Board Alerts, Doubts, Notes & Real Timed AI Quizzes

**Live Demo:** [https://spot-classroom.embarko.app](https://spot-classroom.embarko.app)

**Spot** is a lightweight, real-time classroom web app for **Students**, **Faculty**, **College Session Admins**, and the **App Creator** — built with zero external npm dependencies (pure Node.js + vanilla HTML/CSS/JS).

## Features

- **Workspace Gateway (`Student` / `Faculty` / `Admin`) & `Why Spot?`**: Full-screen pastel experience with quick session entry and an interactive circular overview of Spot capabilities.
- **Student View (Roll No check-in, no password)**:
  - **Private Board Mistake Alerts**: Sent directly to the faculty (hidden from classmates). Shows **`Rectified · Thanks for spotting!`** once fixed.
  - **Class Doubts & Private Post-Class AI Explanations**: Shared feed with `+1 Same` upvoting without exposing Roll Nos to peers, plus private Gemini answers or faculty replies for unanswered doubts after class.
  - **Real Timed AI Quiz (`/quiz`)**: Live timed interactive quiz arena where points decide once each question timer finishes.
  - **Notes & Files from Faculty**: View/copy notes and download files shared during class.
- **Faculty Podium (Faculty Code authenticated)**:
  - Instant spotlight banner & optional chime when a board mistake is flagged.
  - Every item displays the student's **Roll No** with one-click **Checking**, **Rectified / Answered**, **Remove** (instant disconnect + block), and **End Session**.
  - Clickable **Students** roster pill showing online/offline students in the class.
  - **AI Quiz Generator (from PDF / Notes)** & **Share Notes, Text & Files** (`<= 5 MB`) live to the class.
- **Admin Governance (`App Creator` & `College Session Admin`)**:
  - **App Creator** assigns **College Session Admins**.
  - **College Session Admins** create and manage **Sessions** (Room Code, Faculty Code, QR & Join Link), **Faculties**, and **Students**.

## Run Locally

```bash
npm start
# or
node server.js
```

Open `http://localhost:3000` (or double-click `start-spot.bat` on Windows).

## Environment Variables & Hosting

- **Start command**: `node server.js` (or `npm start`)
- **Node version**: `>=18.0.0`
- **Live Hosting**: Deployed on Embarko (`https://spot-classroom.embarko.app`) using `DATA_DIR` persistence.
- **Environment variables**:
  - `GEMINI_API_KEY`: Required for AI Quiz generation and private AI doubt explanations.
  - `GEMINI_MODEL`: Optional (defaults to `gemini-3.1-flash-lite`).
  - `ADMIN_SETUP_KEY`: Optional setup key to restrict App Creator signup on public deployments.
  - `FACULTY_CODE`: Optional default faculty code.
  - `DATA_DIR`: Optional directory for persistent `db.json` and uploaded files.

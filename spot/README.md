# Spot — Live Classroom Board Alerts, Doubts & Notes

**Spot** is a lightweight, real-time classroom web app for **Students**, **Faculty**, and **Admins** — built with zero external npm dependencies (pure Node.js + vanilla HTML/CSS/JS).

## Features

- **Role Gateway (`Student` / `Faculty` / `Admin`)**: Clean pastel interface tailored to each role.
- **Student View (Roll No check-in, no password)**:
  - **Private Board Mistake Alerts**: Sent directly to the faculty (hidden from classmates). Shows **`Rectified · Thanks for spotting!`** once fixed.
  - **Class Doubts**: Shared feed with `+1 Same` upvoting without exposing Roll Nos to peers.
  - **Notes & Files from Faculty**: View/copy notes and download files shared during class.
- **Faculty Podium (Faculty Code authenticated)**:
  - Instant spotlight banner & optional chime when a board mistake is flagged.
  - Every item displays the student's **Roll No** with one-click **Checking**, **Rectified / Answered**, and **Remove** (instant disconnect + block).
  - Clickable **Students** roster pill showing online/offline students in the class.
  - **Share Notes, Text & Files** (`<= 5 MB`) live to the class.
- **Admin Portal (Login, Sign-Up & Assign Admin)**:
  - Create and manage **Class Sessions** (Room Code, Faculty Code, QR & Join Link)  .
  - Manage **Faculty**, **Students**, and assign additional **Admins**.

## Run Locally

```bash
npm start
# or
node server.js
```

Open `http://localhost:3000` (or double-click `start-spot.bat` on Windows).

## Deploy Online (Render / Railway / Fly.io)

- **Start command**: `node server.js` (or `npm start`)
- **Node version**: `>=18.0.0`
- Optional environment variable: `FACULTY_CODE` to fix a default faculty code.

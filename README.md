# Campus Manager — AI Academic Copilot

A responsive, dark-mode student productivity web application that turns messy academic PDFs, screenshots, and CSVs into a live **75% attendance calculator**, a **real-time daily class tracker**, and a **Gemini AI post-class study planner**.

---

## Tech Stack

- **HTML5 & Tailwind CSS (via CDN)** — Zero-build, responsive dark-mode interface
- **Vanilla JavaScript** — Fast offline-first state management in `localStorage`
- **Google Gemini API (`gemini-3.5-flash-lite`)** — Multimodal document parsing (PDF, PNG/JPG, CSV/TXT) with strict `responseSchema` JSON output & context-aware evening study planning
- **Supabase (PostgreSQL + JS SDK v2)** — Optional multi-device cloud persistence across `attendance`, `timetable`, `syllabus`, `exams`, and `todos`

---

## Folder Structure

```text
Campus manager/
├── index.html          # Main responsive UI, Tailwind config, Settings & Editor modals
├── app.js              # State management, attendance math, live timetable & to-do logic
├── gemini-service.js   # Multimodal Gemini API integration & strict JSON schemas
├── supabase-sync.js    # Optional Supabase cloud sync & pull/push helpers
├── schema.sql          # PostgreSQL tables & RLS policies for Supabase SQL Editor
└── README.md           # Project overview & setup checklist
```

---

## Core Features

1. **API & Cloud Settings Modal (Top-Right Gear Icon)**
   - Save your **Google Gemini API Key** (`gemini-3.5-flash-lite` default) and optional **Supabase Project URL + Anon Key** directly into `localStorage`.
   - Includes **Load Demo Sample Data** for instant testing and **Clear All Data** (two-step confirmation).

2. **Tab 1: Smart Academic Document Upload & Extraction**
   - 4 drag-and-drop / click-to-upload dropzones for **Attendance Report**, **Weekly Timetable**, **Course Syllabus**, and **Exam Date Sheet** (`PDF`, `PNG/JPG/WEBP`, `CSV/TXT`).
   - Strictly isolates excluded/omitted syllabus topics so they are never scheduled in study plans.
   - Built-in **Extracted Data Editor** to manually add, edit, or delete any row (including Duty Leave adjustments).

3. **Tab 2: Live Attendance Tracker**
   - Highlights subjects **below 75%** in red/amber and **≥ 75%** in green.
   - Automatically calculates:
     - Below 75%: *"Attend next **X** consecutive classes to reach 75%."*
     - At/above 75%: *"You can safely miss **Y** classes and stay ≥ 75%."*
   - One-click **+1 Present**, **+1 Absent**, and **Edit / Duty Leave** controls.

4. **Tab 3: Everyday Timetable & Live Class Tracker**
   - Auto-detects today's day of the week with a `Mon–Sun` selector bar.
   - Highlights the **LIVE NOW** ongoing class and **UP NEXT** class using your system clock, and shows the exact time your last class ends today.

5. **Tab 4: Post-Class Study Plan & Smart To-Do List**
   - Takes today's last class end time, your commute/break buffer, target sleep time, low-attendance subjects, active syllabus topics, and upcoming exam dates to generate a prioritized evening study plan via Gemini AI.
   - Interactive checklist with checkboxes, priority tags (`High - Exam Soon`, `Medium - Low Attendance`, `Revision`), time slots, and custom task creation.

---

## Quick Setup Guide (No Coding Experience Needed)

### 1. Run Locally
- Option A (Simplest): Double-click `index.html` to open it in any browser, **or**
- Option B (Local Server): Run `python3 -m http.server 8080` inside this folder and open `http://localhost:8080`.

### 2. Paste Your 3 Keys (Click the Gear Icon in the Top-Right)
1. **Google Gemini API Key** — Get a free key from [Google AI Studio](https://aistudio.google.com/apikey) and paste it into **Gemini API Key**.
2. **Supabase Project URL** *(Optional, for cloud sync)* — From Supabase **Project Settings → API**.
3. **Supabase Anon Key** *(Optional, for cloud sync)* — From Supabase **Project Settings → API** (`anon` / `public` key).

> **Note for Supabase:** Before testing cloud sync, open your Supabase dashboard → **SQL Editor → New Query**, paste the contents of `schema.sql`, and click **Run**.

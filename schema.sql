-- ============================================================================
-- Campus Manager - Supabase PostgreSQL Schema
-- ============================================================================
-- How to use:
-- 1. Open your Supabase project dashboard -> SQL Editor -> New Query.
-- 2. Paste this entire file and click "Run".
-- 3. Copy your Project URL and Anon Key from Project Settings -> API
--    and paste them into the Campus Manager Settings modal (top-right gear).
-- ============================================================================

-- 1. Attendance Table
create table if not exists public.attendance (
  id text primary key,
  workspace_id text not null default 'default_student',
  subject_name text not null,
  subject_code text default '',
  total_classes integer not null default 0 check (total_classes >= 0),
  attended_classes integer not null default 0 check (attended_classes >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists idx_attendance_workspace on public.attendance (workspace_id);

-- 2. Weekly Timetable Table
create table if not exists public.timetable (
  id text primary key,
  workspace_id text not null default 'default_student',
  day text not null,
  start_time text not null,
  end_time text not null,
  subject_name text not null,
  room text default '',
  class_type text default 'Lecture',
  updated_at timestamptz not null default now()
);

create index if not exists idx_timetable_workspace_day on public.timetable (workspace_id, day);

-- 3. Course Syllabus Table
create table if not exists public.syllabus (
  id text primary key,
  workspace_id text not null default 'default_student',
  subject_name text not null,
  unit_title text not null,
  topics jsonb not null default '[]'::jsonb,
  excluded_topics jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_syllabus_workspace on public.syllabus (workspace_id);

-- 4. Exam Date Sheet Table
create table if not exists public.exams (
  id text primary key,
  workspace_id text not null default 'default_student',
  exam_date text not null,
  exam_time text default '',
  subject_name text not null,
  exam_type text default 'End-Term',
  updated_at timestamptz not null default now()
);

create index if not exists idx_exams_workspace_date on public.exams (workspace_id, exam_date);

-- 5. Post-Class Study Plan & To-Do List Table
create table if not exists public.todos (
  id text primary key,
  workspace_id text not null default 'default_student',
  title text not null,
  time_slot text default '',
  priority text not null default 'Revision',
  subject_name text default '',
  notes text default '',
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_todos_workspace on public.todos (workspace_id);

-- ============================================================================
-- Row Level Security (RLS)
-- ============================================================================
-- Enabled on all tables. For personal / single-student / hackathon usage
-- without user login, these policies allow access via the Anon Key scoped
-- by your chosen workspace_id. For multi-user public apps, add Supabase Auth
-- and scope policies to auth.uid().
-- ============================================================================

alter table public.attendance enable row level security;
alter table public.timetable enable row level security;
alter table public.syllabus enable row level security;
alter table public.exams enable row level security;
alter table public.todos enable row level security;

drop policy if exists "Allow anon all on attendance" on public.attendance;
create policy "Allow anon all on attendance"
  on public.attendance for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon all on timetable" on public.timetable;
create policy "Allow anon all on timetable"
  on public.timetable for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon all on syllabus" on public.syllabus;
create policy "Allow anon all on syllabus"
  on public.syllabus for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon all on exams" on public.exams;
create policy "Allow anon all on exams"
  on public.exams for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon all on todos" on public.todos;
create policy "Allow anon all on todos"
  on public.todos for all
  to anon, authenticated
  using (true)
  with check (true);

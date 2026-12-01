-- Optional Supabase PostgreSQL schema for MedTrace AI / Clinical Notes Lab
-- Run this in your Supabase SQL Editor to enable cloud audit persistence.

create table if not exists public.clinical_analyses (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  case_title text not null,
  engine text not null,
  document_count integer not null,
  event_count integer not null,
  code_count integer not null,
  codes jsonb not null default '[]'::jsonb,
  alerts jsonb not null default '[]'::jsonb,
  result jsonb not null
);

alter table public.clinical_analyses enable row level security;

create policy "Allow anon read and insert for demo"
  on public.clinical_analyses
  for all
  using (true)
  with check (true);

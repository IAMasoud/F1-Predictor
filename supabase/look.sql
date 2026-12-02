-- The daily look at the live site in a real browser (.github/look/look.mjs, run by GitHub Actions).
-- Private: no public read or write. GitHub reports through look_report, which checks the same key as
-- the ML model (ml_key_ok); the 06:00 UTC scan (ops function) reads the last row with the server key.
create table if not exists public.look_runs (
  id        bigint generated always as identity primary key,
  ts        timestamptz not null default now(),
  ok        boolean not null,
  version   text,
  problems  jsonb not null default '[]'      -- ["Season on a phone: ...", ...]
);
alter table public.look_runs enable row level security;
revoke all on public.look_runs from anon, authenticated;

create or replace function public.look_report(p_key text, p_version text, p_problems jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.ml_key_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p_problems) <> 'array' or jsonb_array_length(p_problems) > 40 or length(p_problems::text) > 12000 then raise exception 'bad report'; end if;
  insert into public.look_runs (ok, version, problems) values (jsonb_array_length(p_problems) = 0, left(p_version, 30), p_problems);
  delete from public.look_runs where ts < now() - interval '60 days';
end $$;
revoke all on function public.look_report(text, text, jsonb) from public;
grant execute on function public.look_report(text, text, jsonb) to anon;

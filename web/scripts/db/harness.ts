/**
 * Offline database harness: a real PostgreSQL (PGlite, in-process WASM) with the small part of the
 * Supabase platform our migrations rely on (auth.users / auth.uid() / auth.jwt(), storage.buckets /
 * objects / foldername(), the anon / authenticated / service_role roles, an `extensions` schema).
 *
 * It applies web/supabase/migrations/*.sql exactly as `npm run db:migrate` does, so database tests
 * (RLS, SECURITY DEFINER functions, transactions, constraints) run with no Supabase project and
 * never touch real data. Each test file gets a fresh database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

export const PLATFORM_STUBS = `
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  raw_app_meta_data jsonb default '{}'::jsonb,
  raw_user_meta_data jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user::text)
$$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select jsonb_build_object('sub', auth.uid(), 'role', auth.role())
$$;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create schema if not exists storage;
grant usage on schema storage to anon, authenticated, service_role;
create table if not exists storage.buckets (
  id text primary key, name text, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text, owner uuid, created_at timestamptz default now()
);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql immutable as $$
  select string_to_array(regexp_replace(name, '/[^/]*$', ''), '/')
$$;
grant execute on all functions in schema storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to authenticated, service_role;
grant all on storage.buckets to service_role;
`;

export interface TestDb {
  db: PGlite;
  /** Run SQL as the service role (what web/server does with the secret key). */
  service<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run SQL as a signed-in browser user (role authenticated, auth.uid() = userId). */
  as<T = any>(userId: string, sql: string, params?: unknown[]): Promise<T[]>;
  /** Run SQL as an anonymous browser (anon key, no sign-in). */
  anon<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Creates auth user + profile (+ coach profile for coaches). Returns the id. */
  createAccount(opts: { role: 'super_admin' | 'admin' | 'coach'; username?: string; fullName?: string; coach?: boolean }): Promise<string>;
  close(): Promise<void>;
}

export const MIGRATIONS_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../../supabase/migrations');

export async function createTestDb(): Promise<TestDb> {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PLATFORM_STUBS);
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    try {
      await db.exec(sql);
    } catch (err: any) {
      throw new Error(`Migration ${f} failed: ${err.message}`);
    }
  }
  // Supabase grants service_role everything on objects created by migrations.
  await db.exec(`
    grant all on all tables in schema public to service_role;
    grant all on all sequences in schema public to service_role;
    grant execute on all functions in schema public to service_role;
    do $$ begin
      if exists (select 1 from pg_namespace where nspname = 'scheduler') then
        execute 'grant usage on schema scheduler to service_role';
        execute 'grant all on all tables in schema scheduler to service_role';
        execute 'grant all on all sequences in schema scheduler to service_role';
      end if;
    end $$;
  `);

  // One statement batch at a time: reset role/claims, set them, run, reset. PGlite is single-connection.
  const run = async <T>(prelude: string, sql: string, params?: unknown[]): Promise<T[]> => {
    await db.exec(`reset role; ${prelude}`);
    try {
      const r = await db.query<T>(sql, params as any[]);
      return r.rows;
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claim.role', '', false);`);
    }
  };

  const t: TestDb = {
    db,
    service: (sql, params) => run(`set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`, sql, params),
    as: (userId, sql, params) =>
      run(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false); select set_config('request.jwt.claim.role', 'authenticated', false);`, sql, params),
    anon: (sql, params) => run(`set role anon; select set_config('request.jwt.claim.role', 'anon', false);`, sql, params),
    async createAccount({ role, username, fullName, coach }) {
      const id = randomUUID();
      const uname = username || `t_${id.slice(0, 8)}`;
      await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${uname}@accounts.clevermate.invalid`]);
      await db.query(
        `insert into public.profiles (id, username, full_name, role, account_status, must_change_password) values ($1, $2, $3, $4, 'active', false)`,
        [id, uname, fullName || `Test ${role} ${uname}`, role]
      );
      if (coach || role === 'coach') {
        await db.query(`insert into public.coach_profiles (user_id, coach_status) values ($1, 'active') on conflict (user_id) do update set coach_status = 'active'`, [id]);
      }
      return id;
    },
    close: () => db.close(),
  };
  return t;
}

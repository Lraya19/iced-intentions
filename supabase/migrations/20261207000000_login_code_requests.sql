-- Login codes are emailed by the `send-login-code` Edge Function (via Resend)
-- instead of Supabase's built-in mailer, which is capped at ~2 emails/hour
-- for the whole project and was blocking new sign-ups.
--
-- That function can be called without a login, so it rate-limits itself
-- from this table: per email, per IP, and site-wide. Service role only —
-- RLS is on with no policies, so the browser can't read or write it.

create table if not exists public.login_code_requests (
  id         bigint generated always as identity primary key,
  email      text        not null,
  ip         text,
  created_at timestamptz not null default now()
);

create index if not exists login_code_requests_email_time
  on public.login_code_requests (email, created_at desc);
create index if not exists login_code_requests_ip_time
  on public.login_code_requests (ip, created_at desc);
create index if not exists login_code_requests_time
  on public.login_code_requests (created_at desc);

alter table public.login_code_requests enable row level security;

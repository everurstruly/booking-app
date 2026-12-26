-- Booking app tables. All times are stored in UTC (timestamptz).
-- The app serves one business, whose owner sees one customer at a time.

create table public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  description text not null default '',
  duration_minutes integer not null check (duration_minutes between 5 and 720),
  break_after_minutes integer not null default 0 check (break_after_minutes between 0 and 240),
  price_cents integer not null check (price_cents >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Weekly opening hours, in the owner's time zone. 0 is Sunday, 6 is Saturday.
create table public.availability_rules (
  id uuid primary key default gen_random_uuid(),
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  check (end_time > start_time)
);

create table public.blocked_times (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  check (ends_at > starts_at)
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.services (id),
  customer_name text not null check (length(trim(customer_name)) > 0),
  customer_email text not null check (position('@' in customer_email) > 1),
  customer_time_zone text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- The end time plus the break after the service.
  blocked_until timestamptz not null,
  status text not null default 'held'
    check (status in ('held', 'confirmed', 'cancelled', 'expired')),
  hold_expires_at timestamptz,
  -- Only a hash of the customer's private link is stored, never the link.
  manage_token_hash text not null unique,
  calendar_event_id text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (blocked_until >= ends_at),
  check (status <> 'held' or hold_expires_at is not null),

  -- The database refuses a second live booking for the same time, even when
  -- two people press the button at the same moment.
  constraint no_overlap exclude using gist (
    tstzrange(starts_at, blocked_until) with &&
  ) where (status in ('held', 'confirmed'))
);

create index bookings_service_id_idx on public.bookings (service_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id),
  provider_session_id text not null unique,
  provider_payment_id text unique,
  amount_cents integer not null check (amount_cents >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'refunded')),
  created_at timestamptz not null default now()
);

create index payments_booking_id_idx on public.payments (booking_id);

-- The provider may send the same message twice. The primary key lets the app
-- record each message once and ignore repeats.
create table public.payment_events (
  id text primary key,
  type text not null,
  processed_at timestamptz not null default now()
);

create table public.page_content (
  section text primary key,
  title text not null default '',
  body text not null default '',
  image_url text
);

-- One row only.
create table public.settings (
  id boolean primary key default true check (id),
  business_name text not null,
  owner_time_zone text not null default 'Africa/Lagos',
  minimum_notice_minutes integer not null default 120 check (minimum_notice_minutes >= 0),
  cancellation_limit_minutes integer not null default 1440 check (cancellation_limit_minutes >= 0)
);

-- Access rules. With row level security on, nobody can read or change a row
-- unless a policy allows it. The server's secret key is the only exception.
alter table public.services enable row level security;
alter table public.availability_rules enable row level security;
alter table public.blocked_times enable row level security;
alter table public.bookings enable row level security;
alter table public.payments enable row level security;
alter table public.payment_events enable row level security;
alter table public.page_content enable row level security;
alter table public.settings enable row level security;

revoke all on public.services, public.availability_rules, public.blocked_times,
  public.bookings, public.payments, public.payment_events, public.page_content,
  public.settings from anon, authenticated;

grant select, insert, update, delete on public.services, public.availability_rules,
  public.blocked_times, public.bookings, public.payments, public.payment_events,
  public.page_content, public.settings to service_role;

-- Visitors may read only what the public page shows.
grant select on public.services, public.page_content, public.settings to anon, authenticated;

create policy "Anyone can read active services" on public.services
  for select to anon, authenticated using (active);
create policy "Anyone can read page content" on public.page_content
  for select to anon, authenticated using (true);
create policy "Anyone can read settings" on public.settings
  for select to anon, authenticated using (true);

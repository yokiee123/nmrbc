-- Install after operations-briefer.sql. Keep the shared Auth signup setting unchanged.
-- The only public report projection is the latest submitted version for each day.
begin;

create table briefer_private.accounts (
  id uuid primary key default gen_random_uuid(),
  username text not null check (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  full_name text not null check (length(full_name) between 2 and 90),
  status text not null default 'pending'
    check (status in ('pending','invited','active','suspended','declined')),
  requested_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  version integer not null default 1,
  invite_hash bytea unique,
  expires_at timestamptz,
  claim_id uuid,
  claim_until timestamptz,
  user_id uuid unique references auth.users(id) on delete cascade,
  check ((status in ('active','suspended')) = (user_id is not null)),
  check ((status='invited') = (invite_hash is not null)),
  check ((status='invited') = (expires_at is not null)),
  check (claim_until is null or status='invited')
);
create unique index briefer_username on briefer_private.accounts(username) where status <> 'declined';
create index briefer_requested on briefer_private.accounts(requested_at);
alter table briefer_private.accounts enable row level security;
create policy briefer_no_direct_account_access on briefer_private.accounts
  as restrictive for all to anon,authenticated using (false) with check (false);
revoke all on briefer_private.accounts from public, anon, authenticated;
-- Only the narrow routines below can use the private table. The public API consists
-- of invoker functions with statically bound calls, not general private schema access.

create function briefer_private.live_rows(p_start date, p_end date)
returns table(report_date date, revision integer, report jsonb, recorded_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_start is null or p_end is null or p_end - p_start not between 0 and 365 then
    raise exception using errcode='22023',message='Invalid reporting period.';
  end if;
  return query
    select distinct on (b.report_date) b.report_date, b.revision, b.report, b.recorded_at
    from public.briefer_reports b where b.report_date between p_start and p_end
      and b.report_date <= (now() at time zone 'Asia/Manila')::date
    order by b.report_date, b.revision desc;
end;
$$;

create function public.briefer_live(p_start date,p_end date)
returns table(report_date date, revision integer, report jsonb, recorded_at timestamptz)
language sql stable security invoker set search_path=''
begin atomic
  select * from briefer_private.live_rows(p_start,p_end);
end;

create function briefer_private.request_account(p_username text,p_full_name text)
returns void language plpgsql security definer set search_path=''
as $$
declare
  u text := lower(btrim(p_username));
  n text := btrim(regexp_replace(p_full_name,'[[:space:]]+',' ','g'));
begin
  if u is null or u !~ '^[a-z0-9][a-z0-9_.-]{2,31}$'
     or n is null or length(n) not between 2 and 90 or n ~ '[[:cntrl:]]' then
    raise exception using errcode='22023',message='Check your full name and username.';
  end if;
  -- A bound on intake for this small office keeps scripted submissions from
  -- filling the review queue. No password, address, or access role is accepted.
  perform pg_advisory_xact_lock(831105,1);
  if (select count(*) from briefer_private.accounts where requested_at > now()-interval '1 hour') >= 60
    or (select count(*) from briefer_private.accounts where requested_at > now()-interval '1 minute') >= 12 then
    raise exception using errcode='P0001',message='Please wait before requesting another account.';
  end if;
  insert into briefer_private.accounts(username,full_name) values(u,n);
exception when unique_violation then
  raise sqlstate 'PT409' using message='That username is already in use or awaiting review.';
end;
$$;

create function public.briefer_request_account(p_username text,p_full_name text)
returns void language sql security invoker set search_path=''
begin atomic
  select briefer_private.request_account(p_username,p_full_name);
end;

-- No personal emails are used for Briefer-only logins. The login alias is an
-- opaque identifier, never the setup credential, an Auth user ID or a contact.
create function briefer_private.login_alias(p_username text)
returns text language sql stable security definer set search_path=''
as $$
  select a.claim_id::text || '@briefer.nmrbc.invalid' from briefer_private.accounts a
    where a.username=lower(btrim(p_username)) and a.status in ('active','suspended')
$$;
create function public.briefer_login(p_username text)
returns text language sql stable security invoker set search_path=''
begin atomic
  select briefer_private.login_alias(p_username);
end;

create function briefer_private.access_level()
returns text language sql stable security definer set search_path=''
as $$
  select case when auth.uid() is null then 'none'
    when public.scheduler_is_admin() then 'admin'
    else coalesce((select a.status from briefer_private.accounts a
      where a.user_id=auth.uid() and a.status in ('active','suspended')), 'none') end
$$;
create function public.briefer_access()
returns text language sql stable security invoker set search_path=''
begin atomic
  select briefer_private.access_level();
end;

create function briefer_private.list_accounts()
returns table(id uuid, username text, full_name text, status text, requested_at timestamptz,
              reviewed_at timestamptz, expires_at timestamptz, version integer)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or public.scheduler_is_admin() is not true then
    raise insufficient_privilege using message='Administrator access required.';
  end if;
  return query select a.id,a.username,a.full_name,a.status,a.requested_at,a.reviewed_at,a.expires_at,a.version
    from briefer_private.accounts a
    order by (a.status='pending') desc, a.requested_at desc;
end;
$$;
create function public.briefer_accounts()
returns table(id uuid, username text, full_name text, status text, requested_at timestamptz,
              reviewed_at timestamptz, expires_at timestamptz, version integer)
language sql stable security invoker set search_path=''
begin atomic
  select * from briefer_private.list_accounts();
end;

create function briefer_private.review_account(p_id uuid,p_version integer,p_action text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  a briefer_private.accounts%rowtype;
  target text;
  code text;
  expiry timestamptz;
begin
  if auth.uid() is null or public.scheduler_is_admin() is not true then
    raise insufficient_privilege using message='Administrator access required.';
  end if;
  select * into a from briefer_private.accounts where id=p_id for update;
  if not found or a.version is distinct from p_version or a.claim_until > now() then
    raise exception using errcode='40001',message='Request changed or setup in progress. Refresh and retry.';
  end if;
  target := case
    when p_action='approve' and a.status='pending' then 'invited'
    when p_action='replace' and a.status='invited' then 'invited'
    when p_action='decline' and a.status in ('pending','invited') then 'declined'
    when p_action='suspend' and a.status='active' then 'suspended'
    when p_action='restore' and a.status='suspended' then 'active'
  end;
  if target is null then
    raise exception using errcode='22023', message='Invalid review action.';
  end if;
  if target='invited' then
    code := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
    expiry := now() + interval '24 hours';
  end if;
  update briefer_private.accounts set status=target, version=version+1,
    reviewed_at=now(), reviewed_by=auth.uid(), invite_hash=sha256(convert_to(code,'UTF8')),
    expires_at=expiry, claim_until=null, claim_id=case when user_id is not null then claim_id end
    where id=p_id;
  return jsonb_build_object('status',target,'setup_code',code,'expires_at',expiry);
end;
$$;
create function public.briefer_review(p_id uuid,p_version integer,p_action text)
returns jsonb language sql security invoker set search_path=''
begin atomic
  select briefer_private.review_account(p_id,p_version,p_action);
end;

-- The person holding the single-use link can see only its username. Visiting
-- the link does not consume it, so link previews cannot activate accounts.
create function briefer_private.invited_name(p_code text)
returns text language sql stable security definer set search_path=''
as $$
  select a.username from briefer_private.accounts a
  where length(p_code)=64 and a.invite_hash=sha256(convert_to(p_code,'UTF8'))
    and a.status='invited' and a.expires_at > now()
$$;
create function public.briefer_invitation(p_code text)
returns text language sql stable security invoker set search_path=''
begin atomic
  select briefer_private.invited_name(p_code);
end;

-- Only the activation function's server identity can reserve and finish setup.
-- A fresh alias per attempt prevents a partial Auth failure from taking over a
-- future attempt. Unlinked Auth users never acquire a role.
grant usage on schema briefer_private to service_role;
grant select,update on briefer_private.accounts to service_role;
create function public.briefer_claim_setup(p_code text)
returns uuid language plpgsql security invoker set search_path=''
as $$
declare claim uuid;
begin
  update briefer_private.accounts a set claim_id=gen_random_uuid(),claim_until=now()+interval '2 minutes'
    where a.invite_hash=sha256(convert_to(p_code,'UTF8')) and a.expires_at > now()
      and a.status='invited' and (a.claim_until is null or a.claim_until <= now())
    returning a.claim_id into claim;
  return claim;
end;
$$;
-- The service role cannot select from auth.users. Match only this pair, without
-- granting an Auth table read or exposing an identity lookup to the client.
create function briefer_private.matches_alias(p_user uuid,p_claim uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select 1 from auth.users u where u.id=p_user
    and u.email=p_claim::text||'@briefer.nmrbc.invalid' and u.email_confirmed_at is not null)
$$;
revoke all on function briefer_private.matches_alias(uuid,uuid) from public,anon,authenticated;
grant execute on function briefer_private.matches_alias(uuid,uuid) to service_role;
create function public.briefer_finish_setup(p_code text,p_claim uuid,p_user uuid)
returns boolean language plpgsql security invoker set search_path=''
as $$
begin
  if p_user is null then
    update briefer_private.accounts a set claim_id=null,claim_until=null
      where a.status='invited' and a.claim_id=p_claim and a.invite_hash=sha256(convert_to(p_code,'UTF8'));
    return false;
  end if;
  update briefer_private.accounts a set status='active', user_id=p_user,version=version+1,
      invite_hash=null,expires_at=null,claim_until=null
    where a.status='invited' and a.claim_id=p_claim and a.claim_until>now()
      and a.invite_hash=sha256(convert_to(p_code,'UTF8')) and a.expires_at>now()
      and briefer_private.matches_alias(p_user,p_claim);
  return found;
end;
$$;

revoke execute on function briefer_private.live_rows(date,date),briefer_private.request_account(text,text),
  briefer_private.login_alias(text),briefer_private.invited_name(text),briefer_private.access_level(),
  briefer_private.list_accounts(),briefer_private.review_account(uuid,integer,text),
  public.briefer_live(date,date),public.briefer_request_account(text,text),public.briefer_login(text),
  public.briefer_invitation(text),public.briefer_access(),public.briefer_accounts(),
  public.briefer_review(uuid,integer,text),public.briefer_claim_setup(text),
  public.briefer_finish_setup(text,uuid,uuid) from public,anon,authenticated;
grant execute on function briefer_private.live_rows(date,date),briefer_private.request_account(text,text),
  briefer_private.login_alias(text),briefer_private.invited_name(text),
  public.briefer_live(date,date),public.briefer_request_account(text,text),public.briefer_login(text),
  public.briefer_invitation(text) to anon,authenticated;
grant execute on function briefer_private.access_level(),briefer_private.list_accounts(),
  briefer_private.review_account(uuid,integer,text),public.briefer_access(),public.briefer_accounts(),
  public.briefer_review(uuid,integer,text) to authenticated;
grant execute on function public.briefer_claim_setup(text),public.briefer_finish_setup(text,uuid,uuid)
  to service_role;

alter policy briefer_read on public.briefer_reports
  using ((select public.briefer_access()) in ('admin','active'));
alter policy briefer_append on public.briefer_reports
  with check ((select public.briefer_access()) in ('admin','active')
    and recorded_by=(select auth.uid()) and report_date <= (now() at time zone 'Asia/Manila')::date);

-- Keep all existing report validation and change only the two Briefer guards.
do $$
declare
  target regprocedure;
  definition text;
  previous constant text := 'auth.uid() is null or not public.scheduler_is_admin()';
  guard constant text := 'auth.uid() is null or public.briefer_access() not in (''admin'',''active'')';
begin
  foreach target in array array['briefer_private.validate_submission()'::regprocedure,
                                 'public.briefer_period(date,date)'::regprocedure] loop
    definition := pg_get_functiondef(target);
    if position(previous in definition)=0 then raise exception 'Unexpected Briefer guard in %',target; end if;
    execute replace(definition,previous,guard);
  end loop;
end;
$$;
commit;

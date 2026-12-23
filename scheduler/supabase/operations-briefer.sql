-- Apply once to the NMRBC Scheduler project. Existing Scheduler tables are read only.
begin;

create schema briefer_private;
revoke all on schema briefer_private from public, anon, authenticated;

-- A correction is a new immutable revision. No client can backdate its timestamp,
-- supply another user's ID or overwrite a report that another desk just saved.
create table public.briefer_reports (
  report_date date not null check (report_date >= date '1900-01-01'),
  revision integer not null check (revision >= 1),
  report jsonb not null check (octet_length(report::text) <= 131072),
  recorded_by uuid not null default auth.uid(),
  recorded_at timestamptz not null default now(),
  primary key (report_date, revision)
);

alter table public.briefer_reports enable row level security;
revoke all on table public.briefer_reports from public, anon, authenticated;
grant select on table public.briefer_reports to authenticated;
grant insert (report_date, revision, report) on public.briefer_reports to authenticated;

create policy briefer_read on public.briefer_reports for select to authenticated
using ((select public.scheduler_is_admin()));
create policy briefer_append on public.briefer_reports for insert to authenticated
with check (
  (select public.scheduler_is_admin()) and recorded_by = (select auth.uid())
  and report_date <= (now() at time zone 'Asia/Manila')::date
);

create function briefer_private.validate_submission() returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare
  doc jsonb := new.report;
  section text;
  fields text[];
  labels text[];
  field text;
  item jsonb;
  items jsonb;
  val jsonb;
  previous integer;
  sections constant text[] := array[
    'collection','components','testing','nat','labelling','inventory','distribution'
  ];
begin
  if auth.uid() is null or not public.scheduler_is_admin() then
    raise insufficient_privilege using message = 'Briefer access requires an approved account.';
  end if;
  select max(r.revision) into previous from public.briefer_reports r
    where r.report_date = new.report_date;
  if new.revision is distinct from coalesce(previous,0) + 1 then
    raise exception using errcode = '40001', message = 'Report changed. Reload before editing.';
  end if;
  if jsonb_typeof(doc) is distinct from 'object' or not (doc ?& sections)
     or doc - sections <> '{}'::jsonb or jsonb_strip_nulls(doc) = '{}'::jsonb then
    raise check_violation using message = 'A daily report must contain at least one section.';
  end if;
  foreach section in array sections loop
    if doc -> section = 'null'::jsonb then continue; end if;
    labels := array[]::text[];
    case section
      when 'collection' then
        fields := array['collected','deferred','unsuccessful'];
        labels := array['venue','agency','address','team'];
      when 'components' then fields := array['prbc','plasma','platelets'];
      when 'testing' then fields := array['tested','ready'];
      when 'nat' then fields := array['processed','validated'];
      when 'labelling' then fields := array['labelled','ready'];
      when 'inventory' then fields := array['A+','B+','O+','AB+','A-','B-','O-','AB-'];
      when 'distribution' then
        fields := array['released','endorsed'];
        labels := array['facility'];
    end case;
    if section in ('collection','distribution') then
      items := doc -> section;
      if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 200 then
        raise check_violation using message = 'Use a list with at most 200 entries.';
      end if;
    else
      items := jsonb_build_array(doc -> section);
    end if;
    for item in select value from jsonb_array_elements(items) loop
      if jsonb_typeof(item) <> 'object' or not (item ?& (fields || labels))
         or item - (fields || labels) <> '{}'::jsonb then
        raise check_violation using message = 'Incomplete or unexpected fields in ' || section;
      end if;
      foreach field in array fields loop
        val := item -> field;
        if jsonb_typeof(val) <> 'number' or val::text !~ '^(0|[1-9][0-9]{0,5})$' then
          raise check_violation using message = 'Invalid count in ' || section;
        end if;
      end loop;
      foreach field in array labels loop
        if jsonb_typeof(item -> field) <> 'string'
           or (item ->> field) !~ '[^[:space:]]'
           or length(item ->> field) > (case when field='team' then 1000 else 240 end) then
          raise check_violation using message = 'Invalid or missing ' || field;
        end if;
      end loop;
    end loop;
  end loop;
  return new;
end;
$$;
revoke all on function briefer_private.validate_submission() from public, anon, authenticated;
create trigger briefer_validate before insert on public.briefer_reports
for each row execute function briefer_private.validate_submission();

-- The range is inclusive, so one request covers even a leap year.
create function public.briefer_period(p_start date, p_end date)
returns table(report_date date, revision integer, report jsonb, recorded_at timestamptz)
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if auth.uid() is null or not public.scheduler_is_admin() then
    raise insufficient_privilege using message = 'Briefer access requires an approved account.';
  end if;
  if p_start is null or p_end is null or p_end - p_start not between 0 and 365 then
    raise exception using errcode = '22023', message = 'Invalid reporting period.';
  end if;
  return query
    select distinct on (b.report_date) b.report_date, b.revision, b.report, b.recorded_at
    from public.briefer_reports b where b.report_date between p_start and p_end
    order by b.report_date, b.revision desc;
end;
$$;
revoke all on function public.briefer_period(date,date) from public, anon, authenticated;
grant execute on function public.briefer_period(date,date) to authenticated;
commit;

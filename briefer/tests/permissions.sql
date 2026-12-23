-- Run as project owner on a test copy with at least one Scheduler admin.
-- No records, permission changes or user IDs are retained.
begin;
do $$
begin
  if has_table_privilege('anon','public.briefer_reports','select')
    or has_any_column_privilege('anon','public.briefer_reports','insert')
    or has_function_privilege('anon','public.briefer_period(date,date)','execute')
    or has_column_privilege('authenticated','public.briefer_reports','recorded_by','insert')
    or has_any_column_privilege('authenticated','public.briefer_reports','update')
    or has_table_privilege('authenticated','public.briefer_reports','delete')
    or not (select relrowsecurity from pg_class where oid = 'public.briefer_reports'::regclass)
  then raise exception 'Invalid permissions'; end if;
  perform set_config('request.jwt.claim.sub',(select user_id::text from scheduler_private.admins limit 1),true);
end;
$$;

set local role authenticated;
do $$
declare
  d date := date '1904-02-29';
  v jsonb := '{
    "collection":[{"venue":"Test venue","address":"Test area","agency":"Sample","team":"Team A","collected":10,"deferred":3,"unsuccessful":1}],
    "components":{"prbc":9,"plasma":7,"platelets":3},"testing":{"tested":10,"ready":8},
    "nat":{"processed":8,"validated":7},"labelling":{"labelled":6,"ready":4},
    "inventory":{"O+":9,"A+":7,"B+":1,"AB+":2,"O-":0,"A-":0,"B-":0,"AB-":1},
    "distribution":[{"facility":"Example","released":2,"endorsed":3}]
  }';
  invalid jsonb;
  saved record;
begin
  if not public.scheduler_is_admin() then raise exception 'Requires a Scheduler admin fixture'; end if;
  insert into public.briefer_reports (report_date,revision,report) values (d,1,v);
  begin
    insert into public.briefer_reports (report_date,revision,report) values (d,1,v);
    raise exception 'Duplicate save accepted';
  exception when serialization_failure or unique_violation then null; end;
  foreach invalid in array array[
    v #- '{inventory,O+}', jsonb_set(v,'{inventory,O+}','-1'), jsonb_set(v,'{nat,validated}','1.2'),
    jsonb_set(v,'{collection,0,venue}','"  "'), jsonb_set(v,'{testing,ready}','"2"'),
    jsonb_set(v,'{distribution,0,facility}','null'), v || '{"extra":"x"}'::jsonb
  ] loop
    begin
      insert into public.briefer_reports (report_date,revision,report) values (d,2,invalid);
      raise exception 'Invalid report accepted';
    exception when check_violation then null; end;
  end loop;
  begin
    insert into public.briefer_reports (report_date,revision,report) values (current_date + 3,1,v);
    raise exception 'Future report accepted';
  exception when insufficient_privilege then null; end;
  insert into public.briefer_reports (report_date,revision,report)
    values (d,2,v || '{"nat":null,"collection":[]}'::jsonb);
  select * into strict saved from public.briefer_period('1904-01-01','1904-12-31');
  if saved.revision <> 2 or saved.report -> 'nat' <> 'null'::jsonb
    or saved.report -> 'collection' <> '[]'::jsonb or saved.report_date <> d
    or (select count(*) from public.briefer_reports where report_date=d and recorded_by=auth.uid()) <> 2
  then raise exception 'Latest revision, attribution or partial report failed'; end if;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  if exists(select from public.briefer_reports where report_date = d) then
    raise exception 'Unapproved account could read a report'; end if;
  begin
    perform * from public.briefer_period(d,d);
    raise exception 'Unapproved account could call report function';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.briefer_reports (report_date,revision,report) values (d+1,1,v);
    raise exception 'Unapproved account could save';
  exception when insufficient_privilege then null; end;
end;
$$;
reset role;
select 'Permission, validation and revision checks passed' as result;
rollback;

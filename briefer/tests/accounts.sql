-- Disposable database only. The test harness supplies an in-memory auth.users fixture.
begin;
do $$
begin
  if has_function_privilege('anon','public.briefer_accounts()','execute')
     or has_function_privilege('anon','public.briefer_review(uuid,integer,text)','execute')
     or has_function_privilege('anon','public.briefer_claim_setup(text)','execute')
     or has_function_privilege('authenticated','public.briefer_claim_setup(text)','execute')
     or has_function_privilege('authenticated','public.briefer_finish_setup(text,uuid,uuid)','execute')
     or has_table_privilege('anon','briefer_private.accounts','select')
     or has_table_privilege('authenticated','briefer_private.accounts','update')
     or has_table_privilege('authenticated','briefer_private.accounts','select')
  then raise exception 'Unexpected account grants'; end if;
end;
$$;
set local role anon;
select public.briefer_request_account('Test.User','Test Operator');
select public.briefer_request_account('Other_1','Other Operator');
do $$
begin
  if public.briefer_login('test.user') is not null then raise exception 'Unapproved login'; end if;
  begin
    perform public.briefer_request_account('test.user','Other User');
    raise exception 'Duplicate username';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.briefer_request_account('staff@example.org','Test Name');
    raise exception 'Real email accepted as username';
  exception when invalid_parameter_value then null; end;
  begin
    perform * from public.briefer_live('2023-01-01','2024-02-01');
    raise exception 'Overlong public query';
  exception when invalid_parameter_value then null; end;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub',(select user_id::text from scheduler_private.admins limit 1),true);
set local role authenticated;
do $$
declare
  entry record;
  first_code text;
  code text;
begin
  select * into strict entry from public.briefer_accounts() where username='other_1';
  perform public.briefer_review(entry.id,entry.version,'decline');
  select * into strict entry from public.briefer_accounts() where username='test.user';
  first_code := public.briefer_review(entry.id,entry.version,'approve')->>'setup_code';
  begin
    perform public.briefer_review(entry.id,entry.version,'approve');
    raise exception 'Stale review accepted';
  exception when serialization_failure then null; end;
  code := public.briefer_review(entry.id,entry.version+1,'replace')->>'setup_code';
  if public.briefer_invitation(first_code) is not null or public.briefer_invitation(code) is distinct from 'test.user' then
    raise exception 'Link replacement failed'; end if;
  perform set_config('fixture.code',code,true);
  perform set_config('fixture.id',entry.id::text,true);
end;
$$;
reset role;
update briefer_private.accounts set expires_at = now()-interval '1 day' where username='test.user';
set local role service_role;
do $$
begin
  if public.briefer_claim_setup(current_setting('fixture.code')) is not null then
    raise exception 'Expired link accepted'; end if;
end;
$$;
reset role;
update briefer_private.accounts set expires_at=now()+interval '1 day' where username='test.user';
set local role service_role;
do $$
declare
  code text := current_setting('fixture.code');
  claim uuid := public.briefer_claim_setup(code);
begin
  if claim is null or public.briefer_claim_setup(code) is not null then
    raise exception 'Setup race'; end if;
  if public.briefer_finish_setup(code,claim,gen_random_uuid()) is not false then
    raise exception 'Unknown identity accepted'; end if;
  perform set_config('fixture.claim',claim::text,true);
end;
$$;
reset role;
insert into auth.users(id,email,email_confirmed_at)
  values('00000000-0000-4000-8000-000000000077',current_setting('fixture.claim')||'@briefer.nmrbc.invalid',now());
set local role service_role;
do $$
declare
  code text := current_setting('fixture.code');
  claim uuid := current_setting('fixture.claim')::uuid;
  person uuid := '00000000-0000-4000-8000-000000000077';
begin
  if public.briefer_finish_setup(code,claim,person) is not true
    or public.briefer_finish_setup(code,claim,person) is not false
    or public.briefer_claim_setup(code) is not null then
    raise exception 'Setup link must work only once'; end if;
end;
$$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000077';
do $$
declare
  draft jsonb := '{"collection":[{"venue":"Venue","team":"Team B","agency":"Site","address":"Here","collected":7,"deferred":1,"unsuccessful":0}],"testing":null,"nat":null,"labelling":null,"inventory":null,"distribution":null,"components":null}';
begin
  if public.briefer_access()<>'active' or public.scheduler_is_admin() then
    raise exception 'Incorrect role boundary'; end if;
  begin
    perform * from public.briefer_accounts();
    raise exception 'Private list exposed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.briefer_review(current_setting('fixture.id')::uuid,4,'suspend');
    raise exception 'Review permitted for editor';
  exception when insufficient_privilege then null; end;
  insert into public.briefer_reports(report_date,revision,report) values('1903-01-01',1,draft);
  insert into public.briefer_reports(report_date,revision,report) values('1903-01-01',2,jsonb_set(draft,'{collection,0,collected}','8'));
end;
$$;
reset role;
set local role anon;
do $$
declare result jsonb;
begin
  select to_jsonb(r) into strict result from public.briefer_live('1903-01-01','1903-01-01') r;
  if result ? 'recorded_by' or result->>'revision'<>'2'
    or result#>>'{report,collection,0,team}'<>'Team B' or result#>>'{report,collection,0,collected}'<>'8'
    or public.briefer_invitation(current_setting('fixture.code')) is not null
    or public.briefer_login('Test.User') is distinct from current_setting('fixture.claim')||'@briefer.nmrbc.invalid'
    then raise exception 'Public projection failed'; end if;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub',(select user_id::text from scheduler_private.admins limit 1),true);
set local role authenticated;
select public.briefer_review(current_setting('fixture.id')::uuid,4,'suspend');
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000077';
do $$
begin
  if public.briefer_access()<>'suspended' or exists(select from public.briefer_reports) then
    raise exception 'Suspension did not take effect'; end if;
  begin
    insert into public.briefer_reports(report_date,revision,report) values('1903-01-01',3,'{}');
    raise exception 'Suspended member could save';
  exception when insufficient_privilege then null; end;
end;
$$;
reset role;
select set_config('request.jwt.claim.sub',(select user_id::text from scheduler_private.admins limit 1),true);
set local role authenticated;
select public.briefer_review(current_setting('fixture.id')::uuid,5,'restore');
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000077';
do $$
begin
  if public.briefer_access()<>'active' or public.scheduler_is_admin() then
    raise exception 'Restore failed'; end if;
end;
$$;
rollback;

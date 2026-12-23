// Local only. Run from the repo with the Scheduler dev dependencies installed.
import test from 'node:test';
import { activate } from '../supabase/functions/briefer-activate/activate.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { PGlite } = require('@electric-sql/pglite');
const root = fileURLToPath(new URL('../../', import.meta.url));
const get = (path) => readFile(resolve(root, path), 'utf8');
const user = '00000000-0000-4000-8000-000000000002';
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
};
async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    grant usage on schema auth to authenticated, service_role;
    create table auth.users (id uuid primary key default gen_random_uuid(),email text unique,email_confirmed_at timestamptz);
    create schema scheduler_private;
    create table scheduler_private.admins (user_id uuid primary key);
    insert into scheduler_private.admins values ('${user}');
    create function auth.uid() returns uuid language sql stable as $$
       select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    create function public.scheduler_is_admin() returns boolean language sql stable security definer
      set search_path='' as $$ select exists(select from scheduler_private.admins where user_id=auth.uid()) $$;
  `);
  await db.exec(await get('scheduler/supabase/operations-briefer.sql'));
  await db.exec(await get('scheduler/supabase/operations-briefer-accounts.sql'));
  await db.exec(await get('briefer/tests/permissions.sql'));
  await db.exec(await get('briefer/tests/accounts.sql'));
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${user}'`);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let path = resolve(root, '.' + url.pathname);
    if (url.pathname.endsWith('/')) path += '/index.html';
    try {
      if (!path.startsWith(root) || !(extname(path) in mime)) throw new Error();
      const bytes = await readFile(path);
      res.writeHead(200, { 'Content-Type': mime[extname(path)] });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const page = await context.newPage(),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(8500);
  await page.clock.setFixedTime(new Date('2024-03-01T02:00:00Z'));
  const base = 'http://127.0.0.1:' + server.address().port;
  const settings = { db, page, base, errors, failRead: false, allow: true, api: 0, writes: 0 };
  const staff = '00000000-0000-4000-8000-000000000088';
  const identities = new Map([['example@example.test', { id: user, password: 'fixture' }]]);
  async function runAs(role, id, query, args = []) {
    return db.transaction(async (tx) => {
      await tx.exec('set local role ' + role);
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [id || '']);
      return (await tx.query(query, args)).rows;
    });
  }
  const service = {
    async rpc(fn, p) {
      const args = fn === 'briefer_claim_setup' ? [p.p_code] : [p.p_code, p.p_claim, p.p_user];
      const rows = await runAs(
        'service_role',
        null,
        'select public.' + fn + '(' + args.map((_, i) => '$' + (i + 1)).join(',') + ') as value',
        args,
      );
      return { data: rows[0].value };
    },
    auth: {
      admin: {
        async createUser({ email, password, email_confirm }) {
          assert.match(email, /^[a-f0-9-]+@briefer\.nmrbc\.invalid$/);
          assert.equal(email_confirm, true);
          await runAs(
            'postgres',
            null,
            'insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',
            [staff, email],
          );
          identities.set(email, { id: staff, password });
          return { data: { user: { id: staff } } };
        },
      },
    },
  };
  // Exercise the bundled Supabase JS SDK. Every external request is intercepted.
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin === base) return route.continue();
    settings.api++;
    const headers = {
      'Access-Control-Allow-Origin': base,
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': req.headers()['access-control-request-headers'] || '*',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const send = (json, status = 200) => route.fulfill({ headers, json, status });
    try {
      const body = req.postData() ? req.postDataJSON() : {};
      const name = url.pathname.split('/').pop();
      const jwt = req.headers().authorization?.split('.')[1];
      const who = jwt ? JSON.parse(Buffer.from(jwt, 'base64url').toString()).sub : null;
      const sql = (q, args) => runAs(who ? 'authenticated' : 'anon', who, q, args);
      if (name === 'briefer-activate') {
        const response = await activate(
          new Request('https://example.test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', origin: 'https://nmrbc-briefer.vercel.app' },
            body: JSON.stringify(body),
          }),
          service,
        );
        return send(await response.json(), response.status);
      }
      if (name === 'token') {
        const entry = identities.get(body.email);
        if (!entry || entry.password !== body.password) return send({ msg: 'Bad credentials' }, 400);
        const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
        const simulated = [b64({ typ: 'JWT' }), b64({ sub: entry.id, exp: 2200000000 }), 'test'].join(
          '.',
        );
        return send({
          access_token: simulated,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'test',
          user: { id: entry.id, email: body.email, aud: 'authenticated', role: 'authenticated' },
        });
      }
      if (name === 'logout') return route.fulfill({ headers, status: 204 });
      if (name === 'briefer_access' && !settings.allow) return send('none');
      if (name === 'briefer_accounts') return send(await sql('select * from public.briefer_accounts()'));
      const routines = {
        briefer_request_account: [body.p_username, body.p_full_name],
        briefer_review: [body.p_id, body.p_version, body.p_action],
        briefer_invitation: [body.p_code],
        briefer_login: [body.p_username],
        briefer_access: [],
      };
      if (Object.hasOwn(routines, name)) {
        const args = routines[name];
        const rows = await sql(
          'select public.' + name + '(' + args.map((_, i) => '$' + (i + 1)).join(',') + ') as result',
          args,
        );
        return send(rows[0].result ?? null);
      }
      if (name === 'scheduler_events') {
        for (const [k, v] of Object.entries({
          status: 'eq.confirmed',
          assignment_code: 'eq.MBD',
          event_date: 'eq.2024-03-01',
        })) {
          assert.equal(url.searchParams.get(k), v);
        }
        return send([
          {
            id: 'a',
            title: 'Community hall',
            location: 'Sample location',
            driver_personnel_id: 'driver',
          },
        ]);
      }
      if (name === 'scheduler_assignments')
        return send([
          { event_id: 'a', personnel_id: 'mt' },
          { event_id: 'a', personnel_id: 'driver' },
        ]);
      if (name === 'scheduler_personnel')
        return send([
          { id: 'mt', name: 'Assigned MT' },
          { id: 'driver', name: 'Assigned driver' },
        ]);
      if (name === 'briefer_period' || name === 'briefer_live') {
        if (settings.failRead) return send({ code: 'test', message: 'Read failed' }, 400);
        const result = await sql(
          'select report_date::text,revision,report,recorded_at from public.' + name + '($1,$2)',
          [body.p_start, body.p_end],
        );
        return send(result);
      }
      if (name === 'briefer_reports') {
        settings.writes++;
        const result = await sql(
          'insert into public.briefer_reports(report_date,revision,report) values($1,$2,$3) returning report_date::text,revision,report,recorded_at',
          [body.report_date, body.revision, JSON.stringify(body.report)],
        );
        return send(result[0], 201);
      }
      errors.push(name);
      return route.abort();
    } catch (err) {
      if (err.code !== '40001') errors.push(err.message);
      return send({ message: err.message, code: err.code }, 400);
    }
  });
  await page.goto(base + '/briefer/');
  return settings;
}
async function login(p) {
  if (!(await p.locator('#login').isVisible())) await p.click('#open-login');
  await p.fill('[name=login]', 'example@example.test');
  await p.fill('[name=password]', 'fixture');
  await p.click('#submit');
}
test('Local sign-in, entry, database revisions, authorization and refresh', async (t) => {
  const state = await setup(t),
    { page: p, db, errors } = state;
  state.allow = false;
  await login(p);
  await p.waitForSelector('#auth-error:visible');
  assert.match(await p.innerText('#auth-error'), /approved/);
  assert.equal(await p.locator('#report').isVisible(), true);
  state.allow = true;
  await login(p);
  await p.click('#enter');
  await p.click('#entry [type=submit]');
  assert.match(await p.innerText('#entry .error'), /at least one/);
  await p.click('#scheduled');
  await p.click('[data-import="0"]');
  const field = (name) => p.locator('[data-field="' + name + '"]').first();
  assert.equal(await field('team').inputValue(), 'Assigned MT, Assigned driver');
  assert.equal(await field('address').inputValue(), 'Sample location');
  assert.equal(await field('collected').inputValue(), '');
  await field('agency').fill('Sample group');
  await field('collected').fill('29');
  await field('deferred').fill('2');
  await field('unsuccessful').fill('1');
  await field('prbc').fill('25');
  await p.click('[data-section=components] [data-zero]');
  await field('tested').fill('28');
  await field('ready').fill('26');
  await field('processed').fill('27');
  await field('validated').fill('25');
  await field('labelled').fill('32');
  await p.fill('[data-section=labelling] [data-field=ready]', '30');
  await field('O+').fill('18');
  await p.click('[data-section=inventory] [data-zero]');
  await p.click('[data-add=distribution]');
  await field('facility').fill('Test hospital');
  await field('released').fill('6');
  await field('endorsed').fill('4');
  await p.click('#entry [type=submit]');
  await p.waitForSelector('#drives');
  assert.equal(await p.innerText('#drives'), '29');
  await p.reload();
  await p.click('#drives');
  assert.match(await p.innerText('#dialog'), /Sample group/);
  await p.keyboard.press('Escape');
  await p.click('#enter');
  await field('collected').fill('30');
  await p.click('#entry [type=submit]');
  await p.waitForSelector('#dialog', { state: 'hidden' });
  assert.equal(await p.innerText('#drives'), '30');
  await p.click('#prev');
  await p.click('#enter');
  await p.check('[data-section=collection] input[type=checkbox]');
  await field('tested').fill('10');
  await field('ready').fill('9');
  await p.click('#entry [type=submit]');
  await p.waitForSelector('#dialog', { state: 'hidden' });
  assert.match(await p.innerText('.report-status'), /2 of 7/);
  await p.click('[data-kind=weekly]');
  await p.waitForSelector('#drives');
  assert.equal(await p.innerText('#drives'), '30');
  assert.equal(await p.innerText('.available b'), '18');
  assert.match(await p.innerText('#report'), /38\s*Samples tested/);
  await p.click('[data-kind=yearly]');
  await p.click('[data-open-date="2024-03-01"]');
  await p.click('[data-open-date="2024-03-01"]');
  await p.click('#enter');
  await field('collected').fill('31');
  await db.query(
    'insert into public.briefer_reports(report_date,revision,report) select report_date,3,report from public.briefer_reports where revision=2',
  );
  await p.click('#entry [type=submit]');
  await p.waitForSelector('#entry .error:visible');
  assert.match(await p.innerText('#entry .error'), /Another revision/);
  assert.equal(await field('collected').inputValue(), '31');
  p.once('dialog', (d) => d.accept());
  await p.click('button[data-close]');
  state.failRead = true;
  await p.click('#reload');
  await p.getByText(/could not be loaded/).waitFor();
  assert.ok(await p.locator('#enter').isDisabled());
  state.failRead = false;
  await p.click('#reload');
  await p.waitForSelector('#drives');
  await db.query(
    'insert into public.briefer_reports(report_date,revision,report) select report_date,4,report from public.briefer_reports where revision=3',
  );
  await p.clock.setFixedTime(new Date('2024-03-01T02:04:00Z'));
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p.getByText(/Revision 4/).waitFor();
  await p.click('#logout');
  await p.waitForSelector('#open-login:visible');
  await p.waitForSelector('#drives');
  assert.equal(await p.innerText('#drives'), '30');
  assert.equal(await p.locator('#enter').isVisible(), false);
  assert.equal(await p.locator('#login').isVisible(), false);
  assert.deepEqual(errors, []);
});
test('Sample mode, phone layout, period pickers, editing and reset never save reports', async (t) => {
  const state = await setup(t),
    { page: p } = state;
  await p.setViewportSize({ width: 375, height: 810 });
  const fits = async () =>
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await fits();
  await p.click('#open-login');
  await p.click('#sample');
  await p.click('[data-kind=weekly]');
  await p.click('#pick');
  await p.click('[data-step="-1"]');
  await p.click('[data-day="2024-02-20"]');
  assert.equal(await p.innerText('#selected'), 'Feb 19 – 25, 2024');
  await p.click('[data-kind=monthly]');
  await p.click('#pick');
  await p.click('[data-day="2024-01-01"]');
  assert.equal(await p.innerText('#selected'), 'January 2024');
  await p.click('[data-kind=yearly]');
  await p.click('#pick');
  await p.click('[data-day="2023-01-01"]');
  assert.equal(await p.innerText('#selected'), '2023');
  await p.click('[data-kind=daily]');
  await p.click('#current');
  await p.click('#pick');
  await p.click('[data-day="2024-02-29"]');
  assert.equal(await p.innerText('#selected'), 'February 29, 2024');
  await p.click('#current');
  await p.click('#enter');
  await p.locator('[data-field=collected]').first().fill('12');
  await p.click('#entry [type=submit]');
  assert.equal(await p.innerText('#drives'), '68');
  for (const w of [320, 375, 600, 768, 1024, 1440]) {
    await p.setViewportSize({ width: w, height: 810 });
    await fits();
  }
  await p.click('#exit');
  await p.click('#open-login');
  await p.click('#sample');
  assert.equal(await p.innerText('#drives'), '128');
  assert.equal(state.writes, 0);
  assert.deepEqual(state.errors, []);
});
test('Public sheet, request, approval, single-use setup, and Briefer-only staff entry', async (t) => {
  const { page: p, base, errors, db } = await setup(t);
  await p.waitForSelector('#report .no-data');
  assert.equal(await p.innerText('#portal'), 'Back to dashboard');
  assert.equal(await p.locator('#login').isVisible(), false);
  assert.equal(await p.locator('#enter').isVisible(), false);
  assert.equal(await p.locator('.figures > div').count(), 4);
  assert.equal(await p.locator('.sheet section').count(), 5);
  await p.setViewportSize({ width: 360, height: 800 });
  await p.click('#open-login');
  await p.click('#request');
  await p.fill('[name=fullname]', 'Example Tester');
  await p.fill('[name=username]', 'Example.staff');
  await p.click('#request-form button');
  await p.getByText('Waiting for approval').waitFor();
  await p.click('#done');
  await p.click('#open-login');
  await p.fill('[name=login]', 'example.staff');
  await p.fill('[name=password]', 'not active');
  await p.click('#submit');
  await p.locator('#auth-error').waitFor();
  assert.equal(await p.locator('#enter').isVisible(), false);
  await login(p);
  await p.click('#accounts');
  await p.getByText('Example Tester', { exact: true }).waitFor();
  p.once('dialog', (d) => d.accept());
  await p.click('[data-action=approve]');
  const link = await p.inputValue('#private-link');
  assert.ok(link.startsWith(base + '/briefer/#setup='));
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await p.click('#dismiss');
  await p.click('#logout');
  await p.waitForSelector('#open-login:enabled');
  await p.goto(link);
  await p.waitForSelector('#setup-form');
  assert.equal(p.url(), base + '/briefer/');
  const password = 'Local demo pass 310';
  await p.fill('[name=password]', password);
  await p.fill('[name=repeat]', password);
  await p.click('#setup-form .primary');
  await p.waitForSelector('#signin');
  assert.equal(await p.inputValue('[name=login]'), 'example.staff');
  await p.fill('[name=password]', password);
  await p.click('#submit');
  await p.waitForSelector('#enter:visible');
  assert.equal(await p.locator('#accounts').isVisible(), false);
  await p.click('#enter');
  assert.equal(await p.locator('#scheduled').count(), 0);
  await p.fill('[data-section=testing] [data-field=tested]', '22');
  await p.fill('[data-section=testing] [data-field=ready]', '21');
  await p.click('#entry [type=submit]');
  await p.getByText('Edit daily report').waitFor();
  assert.match(await p.innerText('.sheet'), /22\s*Samples tested/);
  assert.equal(
    (
      await db.query(
        "select count(*)::int as n from public.briefer_reports where recorded_by='00000000-0000-4000-8000-000000000088'",
      )
    ).rows[0].n,
    1,
  );
  await p.click('#logout');
  await p.waitForSelector('#open-login:enabled');
  await p.goto(link);
  await p.getByText(/already been used/).waitFor();
  assert.equal(await p.locator('#setup-form').count(), 0);
  await p.click('#dismiss');
  await p.waitForSelector('.sheet');
  assert.match(await p.innerText('.sheet'), /22\s*Samples tested/);
  assert.deepEqual(errors, []);
});

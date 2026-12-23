// Local only. Run from the repo with the Scheduler dev dependencies installed.
import test from 'node:test';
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
    create schema auth;
    grant usage on schema auth to authenticated;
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
  await db.exec(await get('briefer/tests/permissions.sql'));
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
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date('2024-03-01T02:00:00Z'));
  const base = 'http://127.0.0.1:' + server.address().port;
  const settings = { db, page, base, errors, failRead: false, allow: true, api: 0 };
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
      if (name === 'token') {
        const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
        const simulated = [b64({ typ: 'JWT' }), b64({ sub: user, exp: 2200000000 }), 'test'].join('.');
        return send({
          access_token: simulated,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'test',
          user: { id: user, email: 'example@example.test', aud: 'authenticated', role: 'authenticated' },
        });
      }
      if (name === 'logout') return route.fulfill({ headers, status: 204 });
      if (name === 'scheduler_is_admin') return send(settings.allow);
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
      if (name === 'briefer_period') {
        if (settings.failRead) return send({ code: 'test', message: 'Read failed' }, 400);
        const result = await db.query(
          'select report_date::text,revision,report,recorded_at from public.briefer_period($1,$2)',
          [body.p_start, body.p_end],
        );
        return send(result.rows);
      }
      if (name === 'briefer_reports') {
        const result = await db.query(
          'insert into public.briefer_reports(report_date,revision,report) values($1,$2,$3) returning report_date::text,revision,report,recorded_at',
          [body.report_date, body.revision, JSON.stringify(body.report)],
        );
        return send(result.rows[0], 201);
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
  await p.fill('[name=email]', 'example@example.test');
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
  assert.equal(await p.locator('#report').isVisible(), false);
  state.allow = true;
  await login(p);
  await p.click('#first');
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
  assert.match(await p.innerText('dialog'), /Sample group/);
  await p.keyboard.press('Escape');
  await p.click('#enter');
  await field('collected').fill('30');
  await p.click('#entry [type=submit]');
  await p.waitForSelector('dialog', { state: 'hidden' });
  assert.equal(await p.innerText('#drives'), '30');
  await p.click('#prev');
  await p.click('#first');
  await p.check('[data-section=collection] input[type=checkbox]');
  await field('tested').fill('10');
  await field('ready').fill('9');
  await p.click('#entry [type=submit]');
  await p.waitForSelector('dialog', { state: 'hidden' });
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
  await p.waitForSelector('#login:visible');
  assert.equal(await p.innerHTML('#report'), '');
  assert.deepEqual(errors, []);
});
test('Sample mode, phone layout, period pickers, editing and reset never send reports', async (t) => {
  const state = await setup(t),
    { page: p } = state;
  await p.setViewportSize({ width: 375, height: 810 });
  const fits = async () =>
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await fits();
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
  await p.click('#sample');
  assert.equal(await p.innerText('#drives'), '128');
  assert.equal(state.api, 0);
  assert.deepEqual(state.errors, []);
});

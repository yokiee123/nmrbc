import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { chromium } from "playwright";

const root = new URL("../../", import.meta.url);
const admin = "11111111-1111-4111-8111-111111111111";
const site = "https://nvbsp.test";

async function setup(db) {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${admin}'::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    INSERT INTO auth.users VALUES ('${admin}', 'admin@example.test');
  `);
  for (const file of ["schema.sql", "nvbsp-print-tracker.sql", "nvbsp-series-inventory.sql"]) {
    await db.exec(await readFile(new URL("scheduler/supabase/" + file, root), "utf8"));
  }
  await db.exec(`
    INSERT INTO scheduler_private.admins(user_id, display_name) VALUES ('${admin}', 'Test admin');
    SET ROLE authenticated;
  `);
}

// Keep the bundled client, but send its requests only to the disposable database.
async function respond(route, db) {
  const request = route.request();
  const { origin, pathname, searchParams } = new URL(request.url());
  if (origin !== site) return route.abort();
  const send = (json, status = 200) => route.fulfill({ json, status });
  if (pathname === "/scheduler/public/config.js") {
    return route.fulfill({ contentType: "text/javascript", body:
      'window.SCHEDULER_CONFIG = {supabaseUrl: location.origin, supabasePublishableKey: "test"}' });
  }
  if (pathname === "/auth/v1/token") {
    return send({ access_token: "test", refresh_token: "test", token_type: "bearer", expires_in: 3600, user: { id: admin } });
  }
  if (!pathname.startsWith("/rest/v1/")) {
    const file = pathname.endsWith("/") ? pathname + "index.html" : pathname;
    const type = { html: "text/html", js: "text/javascript", css: "text/css" }[file.split(".").at(-1)];
    if (!type) return route.abort();
    return route.fulfill({ contentType: type, body: await readFile(new URL("." + file, root)) });
  }
  const body = request.postDataJSON();
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  try {
    switch (pathname.slice("/rest/v1/".length)) {
      case "rpc/scheduler_is_admin":
        return send((await rows("SELECT scheduler_is_admin() AS allowed"))[0].allowed);
      case "rpc/nvbsp_print_snapshot":
        return send((await rows("SELECT nvbsp_print_snapshot($1,$2) AS snapshot", [body.p_allocation, body.p_before]))[0].snapshot);
      case "nvbsp_print_allocations":
        if (request.method() === "GET") return send(await rows("SELECT * FROM nvbsp_print_allocations ORDER BY first_serial DESC"));
        await rows("INSERT INTO nvbsp_print_allocations VALUES ($1,$2)", [body.first_serial, body.last_serial]);
        return send(null, 201);
      case "nvbsp_print_records":
        if (request.method() === "GET") {
          const first = searchParams.get("allocation_first").replace(/^eq\./, "");
          return send(await rows("SELECT * FROM nvbsp_print_records WHERE allocation_first=$1 ORDER BY first_serial", [first]));
        }
        await rows(`INSERT INTO nvbsp_print_records
          (first_serial,last_serial,allocation_first,allocation_last,printed_on,printed_by,received_by,remarks)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
          body.first_serial, body.last_serial, body.allocation_first, body.allocation_last,
          body.printed_on, body.printed_by, body.received_by, body.remarks,
        ]);
        return send(null, 201);
      default: throw new Error("Unexpected API path " + pathname);
    }
  } catch (error) {
    if (!error.code) throw error;
    return send({ code: error.code, message: error.message }, 400);
  }
}

test("create a barcode series, record partial runs, switch series and check QA totals", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await setup(db);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ timezoneId: "Asia/Manila" });
  await context.route("**/*", (route) => respond(route, db));
  const errors = [];
  context.on("page", (tab) => tab.on("pageerror", (err) => errors.push(err.message)));
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(site + "/nvbsp-print-tracker/");
  await page.fill("[name=email]", "admin@example.test");
  await page.fill("[name=password]", "test");
  await page.click("#login-form button");
  await page.locator("#printed").getByText("1,960").waitFor();

  const series = page.locator("#series-form");
  const record = page.locator("#record-form");
  const field = (form, name) => form.locator(`[name=${name}]`);
  const submit = (form) => form.locator("button[type=submit]");
  await page.click("#add-series");
  await field(series, "first").fill("NVBSP20269252950");
  await field(series, "quantity").fill("100");
  assert.match(await series.locator("output").innerText(), /overlapping/);
  assert.ok(await submit(series).isDisabled());
  await field(series, "first").fill("99999999999");
  assert.ok(await submit(series).isDisabled());
  await field(series, "first").fill("NVBSP123");
  assert.ok(await submit(series).isDisabled());
  await field(series, "first").fill("nvbsp20270000001");
  for (const bad of ["", "-1", "2.5", "0", "1e2"]) {
    await field(series, "quantity").fill(bad);
    assert.ok(await submit(series).isDisabled());
  }
  await field(series, "quantity").fill("100");
  await field(series, "last").fill("20270000100");
  assert.ok(await submit(series).isDisabled());
  await field(series, "last").fill("");
  assert.match(await series.locator("output").innerText(), /NVBSP20270000001 to NVBSP20270000100 · 100 barcodes/);
  await submit(series).click();
  await page.locator("#remaining").getByText("100", { exact: true }).waitFor();
  assert.equal(await page.inputValue("#allocation"), "20270000001");
  assert.equal(await page.innerText("#printed"), "0");
  assert.equal(await field(record, "first").inputValue(), "NVBSP20270000001");
  assert.match(await page.innerText("#history"), /No printed/);

  await field(record, "quantity").fill("101");
  assert.ok(await submit(record).isDisabled());
  await field(record, "quantity").fill("25");
  await field(record, "printedBy").fill("Test printer");
  await field(record, "receivedBy").fill("Test recipient");
  await submit(record).click();
  await page.getByText("NVBSP20270000026", { exact: true }).waitFor();
  assert.equal(await page.innerText("#remaining"), "75");
  assert.match(await page.innerText("#history"), /Test printer.*Test recipient/);
  await field(record, "first").fill("20270000014");
  assert.ok(await submit(record).isDisabled());
  await page.click("#use-next");
  await field(record, "printedBy").fill("Test printer");
  await submit(record).click();
  await page.locator("#next").getByText("NVBSP20270000027").waitFor();

  await page.reload();
  await page.locator("#remaining").getByText("74").waitFor();

  // A second workstation records the same ID after this page last refreshed.
  await page.click("#use-next");
  await field(record, "printedBy").fill("Test printer");
  await db.query(`INSERT INTO nvbsp_print_records
    (first_serial,last_serial,allocation_first,allocation_last,printed_on,printed_by)
    VALUES (20270000027,20270000027,20270000001,20270000100,current_date,'Other operator')`);
  await submit(record).click();
  await page.locator("#status[data-error]").getByText(/overlaps/).waitFor();
  assert.equal(await page.innerText("#remaining"), "73");
  assert.equal(await page.innerText("#next"), "NVBSP20270000028");
  assert.ok(await submit(record).isDisabled());

  await page.click("#inventory button");
  await page.locator("#printed").getByText("1,960").waitFor();
  assert.doesNotMatch(await page.innerText("#history"), /Test printer/);
  const reportPromise = context.waitForEvent("page");
  await page.click("#qa-report-link");
  const report = await reportPromise;
  await report.locator(".live-report").waitFor({ timeout: 5000 });
  assert.equal(await report.inputValue("#qa-allocation"), "20269249951");
  assert.equal(await report.innerText('[data-qa="printed"]'), "1,960");
  await report.selectOption("#qa-allocation", "20270000001");
  await report.locator('[data-qa="remaining"]').getByText("73", { exact: true }).waitFor({ timeout: 5000 });
  await report.close();

  await page.setViewportSize({ width: 375, height: 810 });
  await page.click("#add-series");
  await field(series, "first").fill("20270000101");
  await field(series, "first").press("Enter");
  await field(series, "last").fill("20270000100");
  assert.ok(await submit(series).isDisabled());
  await field(series, "last").fill("20270000102");
  await field(series, "last").press("Enter");
  assert.ok(await series.isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.locator(".inventory-panel .table-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await submit(series).click();
  await page.locator("#remaining").getByText("2", { exact: true }).waitFor();
  await field(record, "last").fill("NVBSP20270000102");
  await field(record, "printedBy").fill("Test printer");
  await submit(record).click();
  await page.getByText("Allocation fully printed.").waitFor();
  assert.ok(await page.isDisabled("#use-next"));
  assert.equal(await page.innerText("#remaining"), "0");
  assert.deepEqual(errors, []);
});

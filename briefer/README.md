# NMRBC Reporting Briefer

Open **NMRBC Reporting Briefer** on the Files Dashboard, or go to `/briefer/` on the same site. The application records daily operational counts. It does not change any blood unit, authorize a release or update V4.

## Staff workflow

1. Select **Daily**, **Weekly**, **Monthly** or **Yearly**. The calendar defaults to today in the Philippines. Use the date button, Previous, Next or the current-period shortcut to navigate. A reporting week runs Monday through Sunday.
2. Sign in with an approved NMRBC Scheduler administrator account. **View a sample report** uses fictional entries that disappear on exit or refresh. Keep real information out of the sample.
3. Select **Enter daily report**. A longer view will ask for the day. Enter the available sections. Each section is either complete or blank. Enter **0** for a known zero. The checkboxes for no collections and no releases or endorsements also record confirmed zeros. A dash in a report means the section is missing.
4. Add one row per collection session. **From Scheduler** offers confirmed MBD events for the date. It suggests the event title, location and assigned staff. Confirm the actual venue, agency, address, members and counts. Expected donors are never counted as actual collections. Omit donor and patient identifiers.
5. Enter daily throughput at each stage. Use the inventory fields for available units at the time of the count. Enter units released and units endorsed separately for each receiving facility.
6. Save, or open **Edit daily report** to complete or correct an existing day. Saving creates a new revision. If another staff member has already saved a change, keep a copy of your pending edits, close the editor, refresh and reapply them to the latest report.
7. Click the collected number to inspect the individual sessions and teams. In period breakdowns, click a month or date for more detail. **Print A4** prints the one-page summary in portrait orientation. Site and team details, full lists and daily or monthly breakdowns stay on screen. The offline preview uses sample numbers and resets when reloaded.

## Reading the sheet

- The four boxes show units collected, samples tested, units released and units in stock. The stock count has its own date. Other figures count work recorded in the selected period.
- Collection rows combine repeated sessions at the same venue and address. The number of blood drives still counts individual sessions.
- Long lists show the leading locations and a combined row for the rest. The total includes every row. Open the full list on screen for any shortened names or combined rows.
- The testing and labelling table covers three of the seven reporting categories. A missing section stays distinct from a confirmed zero.

## How totals work

- Each date contributes only its latest saved revision. A partially entered report contributes only completed sections. Counts are summed across reported dates and may cover different work cohorts at each stage.
- Available stock comes from the most recent inventory snapshot **within the selected period**. Its date is displayed. Missing snapshots are never converted into zero stock.
- The facility table combines names that differ only by capitalization or extra spaces. Released and endorsed quantities stay separate.
- Today's daily report checks for changes every three minutes while visible and outside a dialog. The refresh button reloads any period. Automatic polling skips historical and longer views.

## Standalone deployment

The dedicated Vercel project builds from the repository root. Set the framework to Other, skip dependency installation, run `node briefer/build-standalone.mjs`, and serve `briefer/dist`. Both `/` and `/briefer/` open the same report. The Dashboard button returns to the existing NMRBC site. The build copies the report modules and the browser SDK, and writes only the public Supabase URL and publishable key. It excludes the other applications, SQL, and tests.

## Integration with the original dashboard

The static site uses the existing `scheduler/public/config.js` and bundled Supabase client. Serve the repository root as the site root so the dashboard, `/briefer/` and `/scheduler/public/` remain siblings. The existing Vercel project can serve these files without a new build command. No separate project, new client key or administrator list is needed.

The NMRBC Supabase project has the briefer schema installed. For a separate test project with the Scheduler schema, apply [operations-briefer.sql](../scheduler/supabase/operations-briefer.sql) once. If moving to another project, update the permitted Supabase origin in the briefer HTML along with the Scheduler configuration.

The database restricts reads and inserts to approved Scheduler administrators. The report date and revision form a unique key. PostgreSQL assigns the editor and timestamp, checks the fields, rejects future dates and preserves earlier revisions. The client has no update or delete permission. The period function runs with the caller's privileges.

## Checks

From the repository root, run `node --test briefer/tests/report.test.mjs` for date handling, totals and input checks. With the Scheduler development dependencies and Chromium installed, run `node --test scheduler/tests/briefer.browser.mjs`. Set `CHROMIUM_PATH` if needed. The browser tests use a disposable local PostgreSQL-compatible database, run [the permission checks](tests/permissions.sql) and intercept all outbound API requests.

For a local preview, serve the repository root with `python -m http.server 8000 --bind 127.0.0.1` and open [the briefer](http://127.0.0.1:8000/briefer/). Use sample mode for practice. A real Scheduler sign-in uses the configured database.

The report uses local system fonts. It requires no external images, icon libraries or font files.

import { todayPH, shift, bounds, periodLabel, formatDate, examples, summarize } from './report.mjs';
import { periodButtons, dialogHead, donationDetails, reportView } from './views.mjs';
import { openCalendar } from './calendar.mjs';
import { openEditor } from './entry.mjs';
import { setupAccounts } from './accounts.mjs';

const $ = (id) => document.getElementById(id);
const dialog = $('dialog'),
  login = $('login');
let nextPoll = 0;

const busyButtons = ['enter', 'print', 'reload'];
let client,
  access = null,
  today = todayPH(),
  anchor = today,
  kind = 'daily',
  data = null;
let sample = false,
  sampleRows = [],
  requestId = 0,
  toastTimer;
function showText(el, text = '') {
  el.textContent = text;
  el.hidden = !text;
}
function toast(text) {
  showText($('toast'), text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => showText($('toast')), 4000);
}
function closeDialog() {
  dialog.token = null;
  dialog.close();
  dialog.replaceChildren();
  dialog.oncancel = null;
}
function setControls() {
  today = todayPH();
  $('sample-note').hidden = !sample;
  $('logout').hidden = !access || sample;
  $('accounts').hidden = access?.role !== 'admin' || sample;
  $('open-login').hidden = !!access || sample;
  $('enter').hidden = !access && !sample;
  const [a, b] = bounds(kind, anchor);
  $('periods').innerHTML = periodButtons(kind, anchor);
  $('selected').textContent = periodLabel(kind, anchor);
  $('pick').setAttribute('aria-label', 'Choose reporting period, ' + periodLabel(kind, anchor));
  $('prev').disabled = a <= '1900-01-01';
  $('next').disabled = b >= today;
  $('current').textContent = {
    daily: 'Today',
    weekly: 'This week',
    monthly: 'This month',
    yearly: 'This year',
  }[kind];
  $('current').disabled = a <= today && b >= today;
}
function getPeriod(a, b) {
  return client.rpc(access ? 'briefer_period' : 'briefer_live', { p_start: a, p_end: b });
}
function showReport(rows) {
  nextPoll = Date.now() + 180000;
  data = summarize(rows);
  $('report').innerHTML = reportView(kind, anchor, today, data, sample);
  const editing = kind === 'daily' && data.days.length > 0;
  $('enter').textContent = editing ? 'Edit daily report' : 'Enter daily report';
  $('enter').disabled = !access && !sample;
  $('print').disabled = !data.days.length;
  $('reload').disabled = false;
  showText($('status'));
}
async function refresh() {
  const id = ++requestId;
  setControls();
  data = null;
  $('report').replaceChildren();
  showText($('status'));
  if (!sample && !client) return;
  busyButtons.forEach((b) => ($(b).disabled = true));
  const [a, b] = bounds(kind, anchor);
  try {
    if (sample) return showReport(sampleRows.filter((r) => r.report_date >= a && r.report_date <= b));
    showText($('status'), 'Loading reports…');
    const response = await getPeriod(a, b);
    if (id !== requestId) return;
    if (response.error) throw response.error;
    if (!Array.isArray(response.data)) throw new Error('Missing response');
    showReport(response.data);
  } catch (err) {
    if (id !== requestId) return;
    if (access && (err.code === '42501' || err.code === 'PGRST301')) {
      accounts.endSession('Your access has changed. Sign in again to check your account.');
      return;
    }
    $('reload').disabled = false;
    showText($('status'), 'Reports could not be loaded. Check your connection and press Refresh.');
  }
}
function openPeriod(newKind, day) {
  kind = newKind;
  today = todayPH();
  anchor = day > today ? today : day;
  return refresh();
}
$('periods').onclick = (e) => {
  const btn = e.target.closest('[data-kind]');
  if (btn) openPeriod(btn.dataset.kind, anchor);
};
$('prev').onclick = () => openPeriod(kind, shift(bounds(kind, anchor)[0], -1));
$('next').onclick = () => openPeriod(kind, shift(bounds(kind, anchor)[1], 1));
$('current').onclick = () => openPeriod(kind, todayPH());
$('pick').onclick = () =>
  openCalendar(dialog, { kind, anchor, today: todayPH(), choose: (day) => openPeriod(kind, day) });
$('reload').onclick = refresh;
$('print').onclick = () => window.print();
$('report').onclick = (e) => {
  const open = e.target.closest('[data-open-date]');
  if (open) {
    openPeriod(kind === 'yearly' ? 'monthly' : 'daily', open.dataset.openDate);
    window.scrollTo({ top: 0 });
  } else if (e.target.closest('#drives,#details-link')) {
    dialog.className = 'details';
    dialog.oncancel = null;
    dialog.innerHTML =
      dialogHead('Donation sites and teams', periodLabel(kind, anchor)) +
      '<div class="dialog-content">' +
      donationDetails(data.drives) +
      '</div>';
    dialog.querySelector('[data-close]').onclick = closeDialog;
    dialog.showModal();
    dialog.querySelector('.dialog-content').scrollTop = 0;
  }
};

async function queryRows(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}
// Only confirmed MBD events are candidates. Never convert estimated donors,
// cancelled events or other duty codes into a reported collection.
async function fetchDrives(date) {
  const events = await queryRows(
    client
      .from('scheduler_events')
      .select('id,title,location,driver_personnel_id,other_driver_name')
      .eq('event_date', date)
      .eq('assignment_code', 'MBD')
      .eq('status', 'confirmed')
      .order('title'),
  );
  if (!events.length) return [];
  const crew = await queryRows(
    client
      .from('scheduler_assignments')
      .select('event_id,personnel_id')
      .eq('work_date', date)
      .eq('code', 'MBD')
      .in(
        'event_id',
        events.map((e) => e.id),
      ),
  );
  const ids = [
    ...new Set(
      [...crew.map((c) => c.personnel_id), ...events.map((e) => e.driver_personnel_id)].filter(Boolean),
    ),
  ];
  const people = ids.length
    ? await queryRows(client.from('scheduler_personnel').select('id,name').in('id', ids))
    : [];
  const names = new Map(people.map((p) => [p.id, p.name]));
  return events.map((e) => {
    const team = crew.filter((c) => c.event_id === e.id).map((c) => names.get(c.personnel_id));
    team.push(names.get(e.driver_personnel_id) || e.other_driver_name);
    return { venue: e.title, address: e.location, team: [...new Set(team.filter(Boolean))].join(', ') };
  });
}
async function save(input) {
  if (sample) {
    const row = { ...input, recorded_at: new Date().toISOString() };
    sampleRows = sampleRows.filter((r) => r.report_date !== input.report_date);
    sampleRows.push(row);
    return row;
  }
  if (!access) throw new Error('Session expired');
  return queryRows(
    client
      .from('briefer_reports')
      .insert(input)
      .select('report_date,revision,report,recorded_at')
      .single(),
  );
}
function edit(date) {
  const existing = data.days.find((d) => d.report_date === date);
  openEditor({
    dialog,
    date,
    existing,
    sample,
    fetchDrives: access?.role === 'admin' ? fetchDrives : null,
    save,
    onCancel: closeDialog,
    onDone: (row) => {
      closeDialog();
      showReport([...data.days, row]);
      toast((sample ? 'Sample updated for ' : 'Daily report saved for ') + formatDate(date));
    },
  });
}
function selectEntry() {
  if (!data || (!access && !sample)) return;
  if (kind === 'daily') return edit(anchor);
  const [min, end] = bounds(kind, anchor),
    max = end > today ? today : end;
  openCalendar(dialog, {
    title: 'Choose a daily report to enter or edit',
    kind: 'daily',
    anchor: max,
    today,
    min,
    max,
    choose: edit,
  });
}
$('enter').onclick = selectEntry;
function showSample() {
  if (access) return;
  sample = true;
  sampleRows = examples(todayPH());
  if (
    !sampleRows.some(
      (r) => r.report_date >= bounds(kind, anchor)[0] && r.report_date <= bounds(kind, anchor)[1],
    )
  ) {
    sampleRows = examples(anchor);
  }
  refresh();
}
$('exit').onclick = () => {
  sample = false;
  sampleRows = [];
  closeDialog();
  openPeriod('daily', todayPH());
};
let accounts;
async function connect() {
  try {
    const { createClient } = await import('../scheduler/public/vendor/supabase.js');
    const config = window.SCHEDULER_CONFIG;
    client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { detectSessionInUrl: false, storageKey: 'nmrbc-briefer-auth-v1' },
    });
    accounts = setupAccounts({
      client,
      showSample,
      toast,
      showText,
      onAccess(next) {
        if (access === next) return;
        access = next;
        if (!sample) {
          closeDialog();
          refresh();
        }
      },
    });
    $('open-login').disabled = false;
    refresh();
    window.addEventListener('hashchange', () => {
      if (location.hash.startsWith('#setup=')) accounts.restore();
    });
    accounts.restore();
  } catch {
    showText($('status'), 'Could not connect to the Briefer. Reload the page to try again.');
  }
}
setControls();
$('open-login').disabled = true;
connect();
// Recheck the open day every three minutes while the page is visible.
// Ignore a response if the operator has started editing or navigating.
async function checkCurrentDay() {
  if (document.hidden || dialog.open || login.open || !client) return;
  const now = todayPH();
  if (now !== today && !dialog.open) {
    const follow = anchor === today;
    today = now;
    if (follow) anchor = now;
    return refresh();
  }
  if (sample || !data || kind !== 'daily' || anchor !== now || Date.now() < nextPoll) return;
  nextPoll = Date.now() + 180000;
  const before = data;
  const id = requestId;
  const response = await getPeriod(now, now);
  if (id !== requestId || data !== before || dialog.open) return;
  if (access && (response.error?.code === '42501' || response.error?.code === 'PGRST301')) {
    accounts.endSession('Your access has changed. Sign in again to check your account.');
  } else if (response.error || !Array.isArray(response.data)) {
    showText($('status'), 'Automatic refresh failed. Showing the last loaded report.');
  } else if (response.data[0]?.revision !== before.days[0]?.revision) {
    showReport(response.data);
    toast('Updated to the latest saved revision.');
  } else showText($('status'));
}
setInterval(checkCurrentDay, 30000);
document.addEventListener('visibilitychange', checkCurrentDay);

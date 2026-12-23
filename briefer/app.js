import { todayPH, shift, bounds, periodLabel, formatDate, examples, summarize } from './report.mjs';
import { icon, periodButtons, dialogHead, donationDetails, reportView } from './views.mjs';
import { openCalendar } from './calendar.mjs';
import { openEditor } from './entry.mjs';

const $ = (id) => document.getElementById(id);
const dialog = $('dialog'),
  form = $('signin');
let nextPoll = 0;
document.querySelectorAll('[data-icon]').forEach((el) => (el.outerHTML = icon(el.dataset.icon)));
const busyButtons = ['enter', 'print', 'reload'];
let client,
  adminId = null,
  today = todayPH(),
  anchor = today,
  kind = 'daily',
  data = null;
let sample = false,
  sampleRows = [],
  requestId = 0,
  authId = 0,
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
  const opened = !!adminId || sample;
  $('today').textContent = formatDate(today, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  $('layout').classList.toggle('welcome', !opened);
  document.body.classList.toggle('signed', opened);
  $('login').hidden = opened;
  $('report').hidden = !opened;
  $('sample-note').hidden = !sample;
  $('logout').hidden = !adminId || sample;
  document.querySelector('.actions').hidden = !opened;
  const [a, b] = bounds(kind, anchor);
  $('periods').innerHTML = periodButtons(kind, anchor);
  $('selected').textContent = periodLabel(kind, anchor);
  $('pick').setAttribute('aria-label', 'Choose reporting period, ' + periodLabel(kind, anchor));
  $('prev').disabled = a <= '1900-01-01';
  $('next').disabled = b >= today;
  $('current').hidden = !opened;
  $('reset').hidden = opened;
  for (const btn of [$('reset'), $('current')]) {
    btn.textContent = { daily: 'Today', weekly: 'This week', monthly: 'This month', yearly: 'This year' }[
      kind
    ];
    btn.disabled = a <= today && b >= today;
  }
}
function showReport(rows) {
  nextPoll = Date.now() + 180000;
  data = summarize(rows);
  $('report').innerHTML = reportView(kind, anchor, today, data, sample);
  const editing = kind === 'daily' && data.days.length > 0;
  $('enter').innerHTML = editing
    ? icon('Pencil') + 'Edit daily report'
    : icon('Plus') + 'Enter daily report';
  $('enter').disabled = false;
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
  if (!sample && !adminId) return;
  busyButtons.forEach((b) => ($(b).disabled = true));
  const [a, b] = bounds(kind, anchor);
  try {
    if (sample) return showReport(sampleRows.filter((r) => r.report_date >= a && r.report_date <= b));
    showText($('status'), 'Loading reports…');
    const response = await client.rpc('briefer_period', { p_start: a, p_end: b });
    if (id !== requestId) return;
    if (response.error) throw response.error;
    if (!Array.isArray(response.data)) throw new Error('Missing response');
    showReport(response.data);
  } catch (err) {
    if (id !== requestId) return;
    if (err.code === '42501' || err.code === 'PGRST301') {
      signedOut('Your access has changed. Sign in again with an approved account.');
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
$('reset').onclick = $('current').onclick = () => openPeriod(kind, todayPH());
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
      dialogHead('Blood donation details', periodLabel(kind, anchor)) +
      '<div class="dialog-content">' +
      donationDetails(data.drives) +
      '</div>';
    dialog.querySelector('[data-close]').onclick = closeDialog;
    dialog.showModal();
    dialog.querySelector('.dialog-content').scrollTop = 0;
  } else if (e.target.closest('#first')) selectEntry();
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
  if (!adminId) throw new Error('Session expired');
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
    fetchDrives,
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
  if (!data) return;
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
$('sample').onclick = () => {
  if (adminId) return;
  form.reset();
  if (form.elements.password.type === 'text') $('reveal').click();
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
};
$('exit').onclick = () => {
  sample = false;
  sampleRows = [];
  closeDialog();
  openPeriod('daily', todayPH());
};
$('reveal').onclick = () => {
  const pass = form.elements.password,
    visible = pass.type === 'password';
  pass.type = visible ? 'text' : 'password';
  $('reveal').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  $('reveal').innerHTML = icon(visible ? 'EyeOff' : 'Eye');
};
function signedOut(message = '') {
  authId++;
  adminId = null;
  if (!sample) {
    closeDialog();
    refresh();
  }
  showText($('auth-error'), message);
  form.reset();
  if (form.elements.password.type === 'text') $('reveal').click();
}
async function verify(session) {
  const seq = ++authId;
  if (!session) {
    signedOut();
    return;
  }
  try {
    const { data: ok, error } = await client.rpc('scheduler_is_admin');
    if (seq !== authId) return;
    if (error) throw error;
    if (!ok) {
      signedOut('Only approved Scheduler administrators can access these reports.');
      return;
    }
    adminId = session.user.id;
    showText($('auth-error'));
    if (!sample) await refresh();
  } catch {
    if (seq === authId)
      signedOut('Unable to verify your account. Check your connection and sign in again.');
  }
}
form.onsubmit = async (e) => {
  e.preventDefault();
  if (!client || $('submit').disabled) return;
  $('submit').disabled = true;
  $('sample').disabled = true;
  showText($('auth-error'));
  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: form.elements.email.value.trim(),
      password: form.elements.password.value,
    });
    if (error) throw error;
    await verify(data.session);
    if (form.elements.password.type === 'text') $('reveal').click();
  } catch (err) {
    showText(
      $('auth-error'),
      err.status === 400
        ? 'Sign-in failed. Check your email and password.'
        : 'Unable to sign in. Check your connection and try again.',
    );
  } finally {
    form.elements.password.value = '';
    $('submit').disabled = false;
    $('sample').disabled = false;
  }
};
$('logout').onclick = async () => {
  signedOut();
  $('submit').disabled = true;
  try {
    const { error } = await client.auth.signOut({ scope: 'local' });
    if (error) throw error;
  } catch {
    showText(
      $('auth-error'),
      'Sign-out could not be confirmed. Reconnect and reload to check your session.',
    );
  } finally {
    $('submit').disabled = false;
  }
};
async function connect() {
  try {
    const { createClient } = await import('../scheduler/public/vendor/supabase.js');
    const config = window.SCHEDULER_CONFIG;
    client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { detectSessionInUrl: false },
    });
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') signedOut();
      if (event === 'SIGNED_IN' && session && adminId && session.user.id !== adminId)
        signedOut('The signed-in account changed. Reload to continue.');
    });
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session) await verify(data.session);
    $('submit').disabled = false;
  } catch {
    showText(
      $('auth-error'),
      'Could not connect to the NMRBC sign-in service. Reload the page to retry.',
    );
  }
}
setControls();
connect();
// Recheck the open day every three minutes while the page is visible.
// Ignore a response if the operator has started editing or navigating.
async function checkCurrentDay() {
  if (document.hidden || dialog.open) return;
  const now = todayPH();
  if (now !== today && !dialog.open) {
    const follow = anchor === today;
    today = now;
    if (follow) anchor = now;
    return refresh();
  }
  if (!adminId || sample || !data || kind !== 'daily' || anchor !== now || Date.now() < nextPoll) return;
  nextPoll = Date.now() + 180000;
  const before = data;
  const id = requestId;
  const response = await client.rpc('briefer_period', { p_start: now, p_end: now });
  if (id !== requestId || data !== before || dialog.open) return;
  if (response.error?.code === '42501' || response.error?.code === 'PGRST301') {
    signedOut('Your access has changed. Sign in again with an approved account.');
  } else if (response.error || !Array.isArray(response.data)) {
    showText($('status'), 'Automatic refresh failed. Showing the last loaded report.');
  } else if (response.data[0]?.revision !== before.days[0]?.revision) {
    showReport(response.data);
    toast('Updated to the latest saved revision.');
  } else showText($('status'));
}
setInterval(checkCurrentDay, 30000);
document.addEventListener('visibilitychange', checkCurrentDay);

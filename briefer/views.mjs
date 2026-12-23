import {
  periods,
  formatDate,
  periodLabel,
  sectionCount,
  summarize,
  total,
  sum,
  bounds,
  dates,
} from './report.mjs';

export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c],
  );
const format = new Intl.NumberFormat('en-US');
const num = (n) => (n == null ? '&mdash;' : format.format(n));
const quantity = (n, noun, plural = noun + 's') => `${num(n)} ${n === 1 ? noun : plural}`;
const briefDate = (iso) =>
  new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
const shortDate = (iso) =>
  new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
function stamp(time) {
  return new Date(time).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function periodButtons(kind) {
  return Object.entries(periods)
    .map(
      ([key, [label]]) =>
        `<button data-kind="${key}" aria-pressed="${kind === key}" aria-label="${label} report">${label}</button>`,
    )
    .join('');
}
export function dialogHead(title, sub = '') {
  return `<header class="dialog-head flex between"><div>
    <h2 id="dialog-heading">${esc(title)}</h2>${sub ? `<p class="hint">${esc(sub)}</p>` : ''}</div>
    <button data-close type="button">Close</button></header>`;
}
export function donationDetails(drives) {
  return drives
    .map(
      (d) => `<article class="drive">
    <div class="flex between"><h3>${esc(d.venue)}</h3><span>${shortDate(d.date)}</span></div>
    <dl>
      <dt>Organizer</dt><dd>${esc(d.agency)}</dd>
      <dt>Address</dt><dd>${esc(d.address)}</dd>
      <dt>Collection team</dt><dd>${esc(d.team)}</dd>
    </dl>
    <p>${quantity(d.collected, 'unit')} collected, ${quantity(d.deferred, 'donor')} deferred,
    ${quantity(d.unsuccessful, 'unsuccessful attempt')}</p>
  </article>`,
    )
    .join('');
}

function keyFigures({ report: r, drives, stockDate }, last) {
  const values = [
    [r.collection?.collected, 'Units collected'],
    [r.testing?.tested, 'Samples tested'],
    [r.distribution?.released, 'Units released'],
    [total(r.inventory), 'Units in stock'],
  ];
  const digits = Math.max(...values.map(([n]) => String(n ?? '').length));
  return `<div class="figures ${digits > 10 ? 'huge' : digits > 7 ? 'large' : ''}" role="group" aria-label="Key figures">
    ${values
      .map(
        ([value, label], i) => `<div class="${i === 3 ? 'available' : ''}">
      ${
        i === 0 && drives.length
          ? `<button id="drives" aria-haspopup="dialog" title="View donation sites and teams" aria-label="${num(value)} units collected. View donation sites and teams">${num(value)}</button>`
          : `<b>${num(value)}</b>`
      }
      <span>${label}</span>
      ${i === 3 && stockDate && stockDate < last ? `<small>as of ${shortDate(stockDate)}</small>` : ''}
    </div>`,
      )
      .join('')}
  </div>`;
}

function title(text, detail = '') {
  return `<div class="heading"><h2>${text}</h2>${detail ? `<span>${detail}</span>` : ''}</div>`;
}
function note(text) {
  return text ? `<p class="note">${text}</p>` : '';
}
function coverage(n, expected) {
  return n && n < expected ? `${n} of ${expected} days reported` : '';
}
function bySite(drives) {
  const sites = new Map();
  for (const drive of drives) {
    const place = [drive.venue, drive.address].map((v) => v.trim().replace(/\s+/g, ' '));
    const key = JSON.stringify(place).toLowerCase();
    const row = sites.get(key) ?? {
      name: place[0],
      address: place[1],
      collected: 0,
      deferred: 0,
      unsuccessful: 0,
    };
    for (const k of ['collected', 'deferred', 'unsuccessful']) row[k] += drive[k];
    sites.set(key, row);
  }
  return [...sites.values()].sort((a, b) => b.collected - a.collected || a.name.localeCompare(b.name));
}

// A long list is summarized on the sheet. The rows being combined are summed,
// never discarded. Staff can see every original name and count in the file.
function shortList(rows, fields, noun, limit) {
  const shown = [],
    remainder = [];
  const cap = rows.length > limit ? limit - 1 : limit;
  for (const row of rows) {
    if (shown.length < cap) shown.push(row);
    else remainder.push(row);
  }
  if (remainder.length) {
    shown.push({
      name: shown.length
        ? `Other ${noun} (${num(remainder.length)})`
        : `All ${noun} (${num(rows.length)})`,
      ...Object.fromEntries(fields.map((k) => [k, sum(remainder, k)])),
    });
  }
  return { shown, combined: remainder.length > 0 || shown.some((r) => r.name.length > 42) };
}

function locationTable(rows, values, fields, labels, noun, limit) {
  const { shown, combined } = shortList(rows, fields, noun, limit);
  function table(items, full) {
    const figures = (r) => fields.map((k) => `<td>${num(r[k])}</td>`).join('');
    const name = (r) => {
      const letters = Array.from(r.name);
      const parts = [
        !full && letters.length > 42 ? letters.slice(0, 41).join('').trimEnd() + '…' : r.name,
      ];
      if (r.address && r.name !== r.address && (full || r.name.length + r.address.length <= 34))
        parts.push(r.address);
      return esc(parts.join(', '));
    };
    return `<table class="places cols-${labels.length}" aria-label="${labels[0]}">
      <thead><tr>${labels.map((l) => `<th scope="col">${l}</th>`).join('')}</tr></thead>
      <tbody>${items.map((r) => `<tr><th scope="row">${name(r)}</th>${figures(r)}</tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">Total</th>${figures(values)}</tr></tfoot></table>`;
  }
  const expand = combined
    ? `<details class="screen more"><summary>View all ${noun} (${num(rows.length)})</summary>
    ${table(rows, true)}</details>`
    : '';
  return table(shown, false) + expand;
}

function collection({ report: r, drives, coverage: c }, expected, limit, sites) {
  const headline = 'Blood collection';
  if (!r.collection) return title(headline) + note('No collection figures reported.');
  const info = [
    quantity(drives.length, 'blood drive'),
    coverage(c.collection, expected),
    drives.length
      ? '<button id="details-link" aria-haspopup="dialog" class="text screen">Site details</button>'
      : '',
  ]
    .filter(Boolean)
    .map((s) => `<span>${s}</span>`)
    .join('');
  if (!drives.length)
    return title(headline, info) + note('No blood drives recorded on the reported dates.');
  return (
    title(headline, info) +
    locationTable(
      sites,
      r.collection,
      ['collected', 'deferred', 'unsuccessful'],
      ['Collection site', 'Units collected', 'Donors deferred', 'Unsuccessful attempts'],
      'sites',
      limit,
    ) +
    note(
      'Deferred donors could not give blood that day. An unsuccessful attempt did not yield a full donation.',
    )
  );
}
function preparation({ report: r, coverage: c }, expected, blank) {
  const v = r.components;
  const h = title('Blood components prepared', coverage(c.components, expected));
  if (!v && !blank) return h + note('No figures reported for blood preparation.');
  return (
    h +
    `<table class="components" aria-label="Units of blood components prepared">
    <thead><tr><th scope="col">Packed red blood cells</th><th scope="col">Plasma</th><th scope="col">Platelet concentrates</th><th scope="col">Total units</th></tr></thead>
    <tbody><tr><td>${num(v?.prbc)}</td><td>${num(v?.plasma)}</td><td>${num(v?.platelets)}</td><td><b>${num(total(v))}</b></td></tr></tbody></table>` +
    note('One donation can provide red blood cells, plasma and platelets.')
  );
}

function laboratory({ report: r, coverage: c }, expected, blank) {
  const t = r.testing,
    n = r.nat,
    l = r.labelling;
  const same = c.testing === c.nat && c.testing === c.labelling;
  const h = title('Testing and labelling', same ? coverage(c.testing, expected) : '');
  if (!blank && !t && !n && !l) return h + note('No testing or labelling figures reported.');
  function row(label, key, first, second) {
    const partial = !same && coverage(c[key], expected);
    return `<tr><th scope="row">${label}${partial ? `<small>${partial}</small>` : ''}</th>${
      r[key]
        ? `<td><b>${num(first[0])}</b> ${first[1]}</td><td><b>${num(second[0])}</b> ${second[1]}</td>`
        : '<td colspan="2">No figures reported</td>'
    }</tr>`;
  }
  return (
    h +
    `<table class="lab" aria-label="Testing and labelling">
    <thead><tr><th scope="col">Activity</th><th scope="col">Work completed</th><th scope="col">Status</th></tr></thead>
    <tbody>
    ${row('Blood screening', 'testing', [t?.tested, t?.tested === 1 ? 'sample tested' : 'samples tested'], [t?.ready, 'ready for the next step'])}
    ${row('Nucleic acid testing', 'nat', [n?.processed, n?.processed === 1 ? 'test processed' : 'tests processed'], [n?.validated, n?.validated === 1 ? 'result verified' : 'results verified'])}
    ${row('Labelling', 'labelling', [l?.labelled, l?.labelled === 1 ? 'unit labelled' : 'units labelled'], [l?.ready, 'ready for storage and distribution'])}
    </tbody></table>` +
    note('Nucleic acid testing checks for genetic material from viruses.')
  );
}

function inventory({ report: r, stockDate }, blank) {
  const v = r.inventory;
  const h = title('Available blood by type', v ? 'Stock count on ' + shortDate(stockDate) : '');
  if (!v && !blank) return h + note('No stock count reported for this period.');
  const groups = ['O', 'A', 'B', 'AB'];
  function line(sign, label) {
    const counts = groups.map((g) => v?.[g + sign]);
    return `<tr><th scope="row">${label}</th>${counts.map((v) => `<td>${num(v)}</td>`).join('')}
      <td><b>${num(v ? total(counts) : null)}</b></td></tr>`;
  }
  return (
    h +
    `<table class="stock" aria-label="Available units by blood type">
    <thead><tr><th scope="col">Blood type</th>${groups.map((g) => `<th scope="col">${g}</th>`).join('')}<th scope="col">Total units</th></tr></thead>
    <tbody>${line('+', 'Positive (+)')}${line('-', 'Negative (-)')}</tbody>
    <tfoot><tr><th scope="row">Total</th>${groups.map((g) => `<td>${num(v ? v[g + '+'] + v[g + '-'] : null)}</td>`).join('')}<td>${num(total(v))}</td></tr></tfoot></table>`
  );
}
function distribution({ report: r, facilities, coverage: c }, expected, limit) {
  const h = title('Distribution to facilities', coverage(c.distribution, expected));
  if (!r.distribution) return h + note('No distribution figures reported.');
  if (!facilities.length) return h + note('No releases or endorsements recorded on the reported dates.');
  return (
    h +
    locationTable(
      facilities.map((f) => ({ ...f, name: f.facility })),
      r.distribution,
      ['released', 'endorsed'],
      ['Receiving facility', 'Units released', 'Units endorsed'],
      'facilities',
      limit,
    ) +
    note('Released units are those issued to facilities. The center counts endorsements separately.')
  );
}

function calendarTable(kind, days, data) {
  const yearly = kind === 'yearly';
  const keys = yearly ? [...new Set(days.map((d) => d.slice(0, 7) + '-01'))] : days;
  const rows = keys
    .map((key) => {
      const source = data.days.filter((r) =>
        yearly ? r.report_date.slice(0, 7) === key.slice(0, 7) : r.report_date === key,
      );
      const r = summarize(source).report;
      const label = formatDate(
        key,
        yearly ? { month: 'long' } : { month: 'short', day: 'numeric', weekday: 'short' },
      );
      const status = yearly
        ? quantity(source.length, 'day')
        : source.length
          ? sectionCount(source[0].report) + '/7 sections'
          : 'No report';
      return `<tr><th scope="row"><button class="text" data-open-date="${key}">${label}</button></th><td>${status}</td>
      ${[r.collection?.collected, total(r.components), r.testing?.tested, r.nat?.validated, r.labelling?.labelled, r.distribution?.released].map((n) => `<td>${num(n)}</td>`).join('')}</tr>`;
    })
    .join('');
  return `<section class="screen breakdown">
    <h2>${yearly ? 'Monthly' : 'Daily'} breakdown</h2>
    <div class="table-scroll" tabindex="0"><table>
    <thead><tr><th>${yearly ? 'Month' : 'Date'}</th><th>Reported</th><th>Collected</th><th>Components</th>
      <th>Samples tested</th><th>Nucleic acid results verified</th><th>Labelled</th><th>Released</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`;
}

export function reportView(kind, anchor, today, data, sample) {
  const [start, end] = bounds(kind, anchor);
  const last = end < today ? end : today;
  const days = dates(start, last),
    expected = days.length;
  const day = data.days[0],
    daily = kind === 'daily';
  const complete = data.days.filter((d) => sectionCount(d.report) === 7).length;
  const status =
    daily && day
      ? `${sectionCount(day.report)} of 7 categories reported`
      : `${complete} of ${data.days.length} daily reports complete`;
  const meta =
    daily && day
      ? `Revision ${day.revision}${day.recorded_at ? ', saved ' + stamp(day.recorded_at) : ''}`
      : '';
  const when = daily ? briefDate(anchor) : periodLabel(kind, anchor);
  const head = `<header class="sheet-title">
    <div class="line"><span>Northern Mindanao Regional Blood Center (NMRBC)</span>${sample ? '<b class="sample">SAMPLE DATA</b>' : ''}</div>
    <div class="line"><h1>${periods[kind][0]} blood supply briefer</h1><strong>${when}</strong></div>
    ${!daily && day ? `<p class="scope">Figures cover ${data.days.length} of ${expected} days through ${shortDate(last)}.</p>` : ''}
  </header>`;
  const breakdown = daily ? '' : calendarTable(kind, days, data);
  if (!day) {
    const empty = { name: '—' };
    return `<article class="sheet">${head}
      <p class="no-data">No report saved for this period. Dashes mean figures are unavailable.</p>
      ${keyFigures(data, last)}
      <section>${title('Blood collection')}${locationTable(
        [empty],
        {},
        ['collected', 'deferred', 'unsuccessful'],
        ['Collection site', 'Units collected', 'Donors deferred', 'Unsuccessful attempts'],
        'sites',
        1,
      )}</section>
      <section>${preparation(data, expected, true)}</section>
      <section>${laboratory(data, expected, true)}</section>
      <section>${inventory(data, true)}</section>
      <section>${title('Distribution to facilities')}${locationTable(
        [empty],
        {},
        ['released', 'endorsed'],
        ['Receiving facility', 'Units released', 'Units endorsed'],
        'facilities',
        1,
      )}</section>
    </article>${breakdown}`;
  }
  const maximum = Math.max(...Object.values(data.report).flatMap((r) => Object.values(r ?? {})));
  const wide = maximum >= 10000000;
  const sites = bySite(data.drives);
  const locations = sites.length + data.facilities.length;
  const partial = complete < data.days.length;
  const longNames =
    sites.some((r) => r.name.length > 26) || data.facilities.some((r) => r.facility.length > 29);
  const older = data.stockDate && data.stockDate < last;
  const perSectionDays = partial ? expected : 0;
  const limit = wide ? 2 : 3;
  const compact = locations > 4 || wide || partial || older || longNames;
  const tight = (partial && (locations > 4 || longNames || older)) || (longNames && locations > 4);
  const missing = Object.values(data.report).some((v) => v === null);
  const context = daily
    ? 'Testing, labelling and releases may include blood collected on earlier dates.'
    : 'Stock shows the latest count for this period. All other figures are totals for the days reported.';
  return `<article class="sheet${compact ? ' compact' : ''}${tight ? ' tight' : ''}${wide ? ' wide-numbers' : ''}">
    ${head}
    ${keyFigures(data, last)}
    <section>${collection(data, perSectionDays, limit, sites)}</section>
    <section>${preparation(data, perSectionDays)}</section>
    <section>${laboratory(data, perSectionDays)}</section>
    <section>${inventory(data)}</section>
    <section>${distribution(data, perSectionDays, limit)}</section>
    <footer class="report-footer">
      <p>${context}${missing ? ' A dash means unreported. A zero is a confirmed count.' : ''}</p>
      <div class="line report-status"><span>${status}</span>${daily ? `<span>${meta}</span>` : ''}</div>
    </footer>
  </article>${breakdown}`;
}

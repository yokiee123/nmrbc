import {
  sections,
  counts,
  types,
  periods,
  formatDate,
  periodLabel,
  sectionCount,
  summarize,
  total,
  bounds,
  dates,
} from './report.mjs';

export const esc = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (k) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[k],
  );
export const icon = (name) =>
  `<svg class="icon" aria-hidden="true" focusable="false"><use href="./assets/icons.svg#${name}"></use></svg>`;
const fmt = new Intl.NumberFormat('en-US');
const num = (n) => (n == null ? '—' : fmt.format(n));
const active = (v, b) => (v === b ? 'true' : 'false');
export const stamp = (value) =>
  value &&
  new Date(value).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

export function periodButtons(kind, anchor) {
  return Object.entries(periods)
    .map(
      ([key, [label, symbol]]) => `
    <button data-kind="${key}" aria-pressed="${active(kind, key)}" aria-label="${label} report">
      <span class="badge">${icon(symbol)}</span><span class="radio">${kind === key ? icon('Check') : ''}</span>
      <b>${label}<span class="suffix"> report</span></b>
      <span class="range">${periodLabel(key, anchor)}</span>
    </button>`,
    )
    .join('');
}
export function dialogHead(title, sub = '') {
  return `<header class="dialog-head flex between"><div>
    <h2 id="dialog-heading">${esc(title)}</h2>${sub ? `<p class="hint">${esc(sub)}</p>` : ''}</div>
    <button class="icon-only ghost" data-close type="button" aria-label="Close">${icon('X')}</button></header>`;
}
export function donationDetails(drives) {
  return `<div class="drives">${drives
    .map(
      (d) => `
    <article class="drive">
      <div class="between flex"><h3>${esc(d.venue)}</h3><span class="chip">${formatDate(d.date)}</span></div>
      <dl>
        <dt>Agency</dt><dd>${esc(d.agency)}</dd>
        <dt>Address</dt><dd>${esc(d.address)}</dd>
        <dt>MBD team members</dt><dd>${esc(d.team)}</dd>
      </dl>
      <div class="triple">
        ${[
          ['Total collection', d.collected],
          ['Deferred', d.deferred],
          ['Unsuccessful', d.unsuccessful],
        ]
          .map(([label, n]) => `<div><b>${num(n)}</b><span>${label}</span></div>`)
          .join('')}
      </div>
    </article>`,
    )
    .join('')}</div>`;
}
function heading(key) {
  const [label, symbol] = sections[key];
  return `<h3 class="flex"><span class="badge ${key}">${icon(symbol)}</span>${esc(label)}</h3>`;
}
function coverageLine(n, expected) {
  if (!n) return '<span class="unreported">Unreported</span>';
  if (expected === 1) return '';
  return `<span class="coverage">${n} of ${expected} days reported</span>`;
}
function collectionPanel({ report: r, drives, coverage }, expected) {
  const c = r.collection;
  return `<section class="panel collection-panel">
    ${heading('collection')}
    <div class="hero-stat">
      ${drives.length ? `<button id="drives" aria-haspopup="dialog" aria-label="${num(c.collected)} units collected. View donation details">${num(c.collected)}${icon('ArrowUpRight')}</button>` : `<b>${num(c?.collected)}</b>`}
      <span>Units collected</span>
    </div>
    <div class="triple">${[
      ['Sessions', c ? drives.length : null],
      ['Deferred', c?.deferred],
      ['Unsuccessful', c?.unsuccessful],
    ]
      .map(([l, v]) => `<div><b>${num(v)}</b><span>${l}</span></div>`)
      .join('')}</div>
    <div class="collection-foot flex between">${drives.length ? `<button id="details-link" class="text small">Donation details ${icon('ArrowRight')}</button>` : ''}
    ${coverageLine(coverage.collection, expected)}</div>
  </section>`;
}
function inventoryPanel({ report: r, stockDate }, last) {
  const stock = r.inventory,
    peak = stock ? Math.max(1, ...Object.values(stock)) : 1;
  return `<section class="panel inventory-panel">
    <div class="flex between">${heading('inventory')}${stock ? `<span class="asof ${stockDate < last ? 'older' : ''}">As of ${formatDate(stockDate)}</span>` : ''}</div>
    <div class="available"><b>${num(total(stock))}</b> ${stock ? 'units available' : 'No inventory reported'}</div>
    <div class="stocks">${types
      .map(
        (k) => `<div class="bloodtype"><span>${k}</span>
      <progress value="${stock?.[k] ?? 0}" max="${peak}" aria-label="${k} stock"></progress>
      <b>${num(stock?.[k])}</b></div>`,
      )
      .join('')}</div>
    <p class="hint">${stock ? 'Latest inventory count in the selected period.' : 'A stock count has yet to be entered for this period.'}</p>
  </section>`;
}
function processPanel(key, { report, coverage }, expected) {
  const obj = report[key],
    items = Object.entries(counts[key]);
  let main = total(obj),
    unit = 'Components prepared';
  if (key !== 'components') {
    const [field, title] = items.shift();
    main = obj?.[field];
    unit = title;
  }
  return `<section class="panel metric">${heading(key)}
    <div class="metric-number"><b>${num(main)}</b><span>${unit}</span></div>
    <div class="lines">${items.map(([field, title]) => `<p class="flex between"><span>${title}</span><b>${num(obj?.[field])}</b></p>`).join('')}</div>
    ${coverageLine(coverage[key], expected)}</section>`;
}
function distributionPanel({ report, facilities, coverage }, expected) {
  const data = report.distribution;
  return `<section class="panel distribution-panel">
    <div class="flex between">${heading('distribution')}${coverageLine(coverage.distribution, expected)}</div>
    ${
      data
        ? `<table><thead><tr><th>Facility</th><th>Released</th><th>Endorsed</th></tr></thead>
      <tbody>${facilities.map((f) => `<tr><th scope="row">${esc(f.facility)}</th><td>${num(f.released)}</td><td>${num(f.endorsed)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>Total units</th><td>${num(data.released)}</td><td>${num(data.endorsed)}</td></tr></tfoot></table>`
        : '<p class="hint">No distribution figures reported for this period.</p>'
    }
    </section>`;
}
function calendarTable(kind, days, data) {
  const yearly = kind === 'yearly';
  const keys = yearly ? [...new Set(days.map((d) => d.slice(0, 7) + '-01'))] : days;
  const rows = keys
    .map((key) => {
      const rows = data.days.filter((r) =>
        yearly ? r.report_date.slice(0, 7) === key.slice(0, 7) : r.report_date === key,
      );
      const r = summarize(rows).report;
      const label = formatDate(
        key,
        yearly ? { month: 'long' } : { month: 'short', day: 'numeric', weekday: 'short' },
      );
      const cnt = yearly
        ? rows.length + (rows.length === 1 ? ' day' : ' days')
        : rows.length
          ? sectionCount(rows[0].report) + '/7 sections'
          : 'Missing';
      return `<tr><th scope="row"><button data-open-date="${key}" class="text small">${label} ${icon('ArrowRight')}</button></th>
      <td><span class="chip ${!rows.length ? 'muted' : ''}">${cnt}</span></td>
      ${[r.collection?.collected, total(r.components), r.testing?.tested, r.nat?.validated, r.labelling?.labelled, r.distribution?.released].map((n) => `<td>${num(n)}</td>`).join('')}</tr>`;
    })
    .join('');
  return `<section class="panel breakdown">
    <h3>${yearly ? 'Monthly' : 'Daily'} breakdown</h3>
    <div class="table-scroll"><table>
    <thead><tr><th>${yearly ? 'Month' : 'Date'}</th><th>Reported</th><th>Collected</th><th>Prepared</th>
      <th>Tested</th><th>NAT validated</th><th>Labelled</th><th>Released</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`;
}
export function reportView(kind, anchor, today, data, sample) {
  const [start, end] = bounds(kind, anchor),
    last = end < today ? end : today;
  const days = dates(start, last),
    expected = days.length;
  const day = data.days[0],
    daily = kind === 'daily';
  const complete = data.days.filter((d) => sectionCount(d.report) === 7).length;
  const status = daily
    ? day
      ? `${sectionCount(day.report)} of 7 sections reported`
      : 'No report entered'
    : `${data.days.length} of ${expected} days reported · ${complete} complete`;
  const revision =
    day && daily
      ? `Revision ${day.revision}${day.recorded_at ? ' · Saved ' + stamp(day.recorded_at) : ''}`
      : '';
  return `<div class="print-only"><h2>${sample ? 'SAMPLE · ' : ''}${periods[kind][0]} report · ${periodLabel(kind, anchor)}</h2></div>
    <div class="report-status flex between">
      <span class="flex">${icon(complete === expected ? 'CircleCheck' : 'ClipboardList')}${status}</span>
      <span>${revision || (!daily ? 'Totals cover reported dates through ' + formatDate(last) : '')}</span>
    </div>
    ${
      day
        ? `<div class="summary-grid">
      ${collectionPanel(data, expected)}${inventoryPanel(data, last)}
      ${['components', 'testing', 'nat', 'labelling'].map((key) => processPanel(key, data, expected)).join('')}
    </div>${distributionPanel(data, expected)}
    <p class="hint legend">A dash (—) means unreported. Zero is a confirmed count.</p>`
        : `<section class="panel empty"><span class="badge">${icon('ClipboardPenLine')}</span>
      <h2>No reports for ${periodLabel(kind, anchor)}</h2>
      <p>Enter a daily report to start tracking activity for this period.</p>
      <button id="first" class="primary">${icon('Plus')}Enter daily report</button></section>`
    }
    ${daily ? '' : calendarTable(kind, days, data)}
    ${data.drives.length ? `<section class="print-only"><h2>Donation details</h2>${donationDetails(data.drives)}</section>` : ''}`;
}

// All report keys are calendar dates in Manila. Use UTC for arithmetic on
// those dates so that a viewer's local time zone cannot shift a reporting day.
export const periods = {
  daily: ['Daily', 'Calendar1'],
  weekly: ['Weekly', 'CalendarRange'],
  monthly: ['Monthly', 'CalendarDays'],
  yearly: ['Yearly', 'ChartNoAxesColumn'],
};
export const types = ['O+', 'A+', 'B+', 'AB+', 'O-', 'A-', 'B-', 'AB-'];
export const sections = {
  collection: ['Blood collection', 'Droplet'],
  components: ['Blood component preparation', 'Layers3'],
  testing: ['Blood testing', 'TestTubes'],
  nat: ['Nucleic acid testing', 'Dna'],
  labelling: ['Blood labelling', 'Tags'],
  inventory: ['Inventory & storage', 'Warehouse'],
  distribution: ['Releasing & distribution', 'Truck'],
};
export const counts = {
  components: { prbc: 'PRBC', plasma: 'Plasma', platelets: 'Platelet concentrate' },
  testing: { tested: 'Samples tested', ready: 'Ready for next stage' },
  nat: { processed: 'NAT processed', validated: 'NAT validated' },
  labelling: { labelled: 'Units labelled', ready: 'Ready for storage & distribution' },
  inventory: Object.fromEntries(types.map((t) => [t, t])),
};
export const dateOf = (iso) => new Date(iso + 'T00:00:00Z');
export const isoOf = (d) => d.toISOString().slice(0, 10);
export function todayPH(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila' }).format(now);
}
export function shift(iso, days) {
  const d = dateOf(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return isoOf(d);
}
export function bounds(kind, anchor) {
  const d = dateOf(anchor);
  const year = d.getUTCFullYear(),
    month = d.getUTCMonth();
  if (kind === 'yearly') return [year + '-01-01', year + '-12-31'];
  if (kind === 'monthly')
    return [anchor.slice(0, 7) + '-01', isoOf(new Date(Date.UTC(year, month + 1, 0)))];
  if (kind === 'weekly') {
    const monday = shift(anchor, -((d.getUTCDay() + 6) % 7));
    return [monday, shift(monday, 6)];
  }
  return [anchor, anchor];
}
export function dates(start, end) {
  const out = [];
  for (let day = start; day <= end; day = shift(day, 1)) out.push(day);
  return out;
}
export function formatDate(iso, options = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return dateOf(iso).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
}
export function periodLabel(kind, anchor) {
  const [a, b] = bounds(kind, anchor);
  if (kind === 'yearly') return a.slice(0, 4);
  if (kind === 'monthly') return formatDate(a, { month: 'long', year: 'numeric' });
  if (kind === 'daily') return formatDate(a, { month: 'long', day: 'numeric', year: 'numeric' });
  const left =
    a.slice(0, 4) === b.slice(0, 4) ? formatDate(a, { month: 'short', day: 'numeric' }) : formatDate(a);
  const right =
    a.slice(0, 7) === b.slice(0, 7) ? b.slice(8).replace(/^0/, '') + ', ' + b.slice(0, 4) : formatDate(b);
  return left + ' – ' + right;
}
export function emptyReport() {
  return Object.fromEntries(Object.keys(sections).map((key) => [key, null]));
}
export function sectionCount(report) {
  return Object.values(report).filter((v) => v !== null).length;
}
export function sum(items, key) {
  return items.reduce((n, item) => n + item[key], 0);
}
export const total = (obj) => (obj == null ? null : Object.values(obj).reduce((n, v) => n + v, 0));

// Rows come from briefer_period. Corrections supersede prior revisions even
// when the corrected value is explicitly zero or unreported.
export function summarize(rows) {
  const latest = new Map();
  for (const r of rows) {
    if (!latest.has(r.report_date) || latest.get(r.report_date).revision < r.revision) {
      latest.set(r.report_date, r);
    }
  }
  const days = [...latest.values()].sort((a, b) => a.report_date.localeCompare(b.report_date));
  const report = emptyReport(),
    coverage = {},
    drives = [],
    facilities = new Map();
  let stockDate = null;
  for (const key of Object.keys(sections)) {
    const included = days.filter((d) => d.report[key] != null);
    coverage[key] = included.length;
    if (!included.length) continue;
    if (key === 'inventory') {
      const last = included.at(-1);
      stockDate = last.report_date;
      report.inventory = last.report.inventory;
    } else if (key === 'collection') {
      for (const d of included)
        for (const drive of d.report.collection) {
          drives.push({ ...drive, date: d.report_date });
        }
      report.collection = {
        collected: sum(drives, 'collected'),
        deferred: sum(drives, 'deferred'),
        unsuccessful: sum(drives, 'unsuccessful'),
      };
    } else if (key === 'distribution') {
      for (const d of included)
        for (const row of d.report.distribution) {
          const name = row.facility.trim().replace(/\s+/g, ' ');
          const id = name.toLowerCase();
          const agg = facilities.get(id) || { facility: name, released: 0, endorsed: 0 };
          agg.released += row.released;
          agg.endorsed += row.endorsed;
          facilities.set(id, agg);
        }
      const all = [...facilities.values()];
      report.distribution = { released: sum(all, 'released'), endorsed: sum(all, 'endorsed') };
    } else {
      const entries = included.map((d) => d.report[key]);
      report[key] = Object.fromEntries(
        Object.keys(counts[key]).map((field) => [field, sum(entries, field)]),
      );
    }
  }
  return {
    days,
    report,
    drives,
    stockDate,
    coverage,
    facilities: [...facilities.values()].sort(
      (a, b) => b.released - a.released || a.facility.localeCompare(b.facility),
    ),
  };
}

// A blank section has no observation. A filled section has explicit integers,
// including zeros. Individual rows are always complete.
export function readCount(raw) {
  const value = String(raw).trim();
  if (!/^\d{1,6}$/.test(value)) throw new Error('Enter a whole number from 0 to 999,999.');
  return Number(value);
}
export function readSection(values) {
  if (Object.values(values).every((s) => s.trim() === '')) return null;
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, readCount(v)]));
}

// Fictional, in-memory data used exclusively in sample mode.
export function examples(day) {
  return [0, 1, 2, 4, 5, 8].map((n, i) => ({
    report_date: shift(day, -n),
    revision: 1,
    recorded_at: null,
    report: {
      collection: [
        {
          venue: 'Community Hall',
          agency: 'Sample District Office',
          address: 'North District',
          team: 'Team A · Team B · Driver 1',
          collected: 72 - i * 5,
          deferred: 7,
          unsuccessful: 2,
        },
        {
          venue: 'Civic Center',
          agency: 'Example Volunteers',
          address: 'Central District',
          team: 'Team C · Team D · Driver 2',
          collected: 56 - i * 2,
          deferred: 5,
          unsuccessful: 1,
        },
      ],
      components: { prbc: 108 - 3 * i, plasma: 96 - 2 * i, platelets: 42 + i },
      testing: { tested: 124 - 3 * i, ready: 118 - 3 * i },
      nat: { processed: 116 - 3 * i, validated: 110 - 3 * i },
      labelling: { labelled: 168 + i, ready: 162 + i },
      inventory: {
        'O+': 148 - i * 4,
        'A+': 102 - i,
        'B+': 84 + i,
        'AB+': 38 + i,
        'O-': 18,
        'A-': 12,
        'B-': 9,
        'AB-': 5,
      },
      distribution: [
        { facility: 'Sample Regional Hospital', released: 42 + i, endorsed: 8 },
        { facility: 'Example Medical Center', released: 28 + i, endorsed: 6 },
      ],
    },
  }));
}

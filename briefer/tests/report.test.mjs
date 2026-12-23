import test from 'node:test';
import assert from 'node:assert/strict';
import {
  todayPH,
  bounds,
  shift,
  periodLabel,
  dates,
  summarize,
  sectionCount,
  examples,
  emptyReport,
  readSection,
  total,
} from '../report.mjs';
import { donationDetails, reportView } from '../views.mjs';

test('The report date changes at midnight in the Philippines', () => {
  assert.equal(todayPH(new Date('2026-12-31T15:59:59Z')), '2026-12-31');
  assert.equal(todayPH(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
});
test('A week starts Monday, includes Sunday and may cross a year boundary', () => {
  for (const day of ['2026-12-28', '2027-01-01', '2027-01-03']) {
    assert.deepEqual(bounds('weekly', day), ['2026-12-28', '2027-01-03']);
    assert.equal(periodLabel('weekly', day), 'Dec 28, 2026 – Jan 3, 2027');
  }
  assert.equal(shift('2027-01-01', -1), '2026-12-31');
});
test('Leap dates and month ends are inclusive', () => {
  assert.deepEqual(bounds('monthly', '2024-02-02'), ['2024-02-01', '2024-02-29']);
  assert.equal(dates(...bounds('yearly', '2024-02-29')).length, 366);
  assert.equal(dates(...bounds('yearly', '2026-01-15')).length, 365);
  assert.deepEqual(bounds('daily', '2024-02-29'), ['2024-02-29', '2024-02-29']);
});
test('Entries must be blank or complete groups of nonnegative integers', () => {
  assert.equal(readSection({ a: '', b: ' ' }), null);
  assert.deepEqual(readSection({ a: '0', b: '021' }), { a: 0, b: 21 });
  for (const b of ['', '-1', '+1', '1.5', '1e2', '1,234', '1000000'])
    assert.throws(() => readSection({ a: '1', b }));
});
test('Empty days, unreported sections and explicit zero are distinct', () => {
  const blank = emptyReport();
  assert.equal(sectionCount(blank), 0);
  assert.equal(summarize([]).report.collection, null);
  const d = summarize([
    { report_date: '2026-10-05', revision: 1, report: { ...blank, collection: [], distribution: [] } },
  ]);
  assert.equal(d.report.collection.collected, 0);
  assert.equal(d.report.distribution.endorsed, 0);
  assert.equal(d.report.testing, null);
  assert.equal(d.coverage.distribution, 1);
  assert.equal(d.coverage.components, 0);
  assert.equal(total(d.report.inventory), null);
});
test('Corrections replace the old day and never add duplicate activity', () => {
  const [a, b] = examples('2026-12-23');
  const correction = structuredClone(a);
  correction.revision = 2;
  correction.report.collection[0].collected = 2;
  correction.report.nat = null;
  const agg = summarize([correction, b, a]);
  assert.equal(agg.days.length, 2);
  assert.equal(agg.report.collection.collected, 179);
  assert.equal(agg.report.components.platelets, 85);
  assert.equal(agg.report.testing.ready, 233);
  assert.equal(agg.report.nat.validated, 107);
  assert.equal(agg.coverage.nat, 1);
  assert.equal(agg.report.labelling.ready, 325);
  assert.equal(agg.report.distribution.released, 142);
  assert.equal(agg.report.distribution.endorsed, 28);
});
test('Inventory uses the latest reported snapshot even if a newer report is partial', () => {
  const [a, b, c] = examples('2026-12-23');
  a.report.inventory = null;
  const agg = summarize([a, b, c]);
  assert.deepEqual(agg.report.inventory, b.report.inventory);
  assert.equal(agg.stockDate, b.report_date);
  assert.equal(total(agg.report.inventory), 413);
  assert.equal(agg.coverage.inventory, 2);
});
test('Facility totals ignore simple case and spacing differences', () => {
  const [a, b] = examples('2026-12-23');
  a.report.distribution[0].facility = ' SAMPLE   regional Hospital  ';
  const { facilities } = summarize([a, b]);
  assert.equal(facilities.length, 2);
  assert.equal(facilities[0].released, 85);
  assert.equal(facilities[0].endorsed, 16);
});
test('User text in details and print output stays text', () => {
  const day = '2026-12-23',
    rows = examples(day).slice(0, 1);
  rows[0].report.collection[0].venue = '<b>Example & Company</b>';
  rows[0].report.distribution[0].facility = '<i>Example</i>';
  const agg = summarize(rows);
  assert.match(donationDetails(agg.drives), /&lt;b&gt;Example &amp; Company&lt;\/b&gt;/);
  const out = reportView('daily', day, day, agg, true);
  assert.match(out, /&lt;i&gt;Example&lt;\/i&gt;/);
  assert.match(out, /SAMPLE/);
});

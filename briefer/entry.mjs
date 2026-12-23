import {
  sections,
  counts,
  readCount,
  readSection,
  emptyReport,
  sectionCount,
  periodLabel,
} from './report.mjs';
import { esc, dialogHead } from './views.mjs';

const repeated = {
  collection: {
    title: 'Donation site',
    add: 'Add donation site',
    none: 'No blood drives',
    strings: { venue: 'Venue', agency: 'Agency', address: 'Address', team: 'Collection team members' },
    numbers: {
      collected: 'Units collected',
      deferred: 'Donors deferred',
      unsuccessful: 'Unsuccessful attempts',
    },
  },
  distribution: {
    title: 'Facility',
    add: 'Add facility',
    none: 'No releases or endorsements',
    strings: { facility: 'Facility' },
    numbers: { released: 'Units released', endorsed: 'Units endorsed' },
  },
};
const numberField = (key, label, value, required = false) => `<label>${esc(label)}
    <input autocomplete="off" data-field="${key}" inputmode="numeric" pattern="[0-9]{1,6}" maxlength="6"
      title="Use a whole number from 0 to 999,999" placeholder="—" value="${esc(value)}" ${required ? 'required' : ''}></label>`;
function rowForm(key, values = {}) {
  const { title, strings, numbers } = repeated[key];
  return `<fieldset class="entry-row">
    <div class="flex between"><b>${title}</b><button type="button" class="small text remove" data-remove>Remove</button></div>
    <div class="fields two">
    ${Object.entries(strings)
      .map(
        ([
          field,
          label,
        ]) => `<label class="${['team', 'address', 'facility'].includes(field) ? 'wide' : ''}">${label}
      ${
        field === 'team'
          ? `<textarea data-field="team" maxlength="1000" rows="2" required placeholder="Separate names with commas">${esc(values.team)}</textarea>`
          : `<input type="text" data-field="${field}" maxlength="240" required value="${esc(values[field])}">`
      }</label>`,
      )
      .join('')}
    </div>
    <div class="fields ${key === 'collection' ? 'three' : 'two'}">
    ${Object.entries(numbers)
      .map(([f, l]) => numberField(f, l, values[f], true))
      .join('')}</div></fieldset>`;
}
function group(key, value, allowImport) {
  if (repeated[key]) {
    const r = repeated[key];
    return `<div class="rows">${(value ?? []).map((row) => rowForm(key, row)).join('')}</div>
      <div class="flex row-tools">
        <button type="button" data-add="${key}" class="small">${r.add}</button>
        ${key === 'collection' && allowImport ? ' <button type="button" id="scheduled" class="small">From Scheduler</button>' : ''}
        <label class="check" ${value?.length ? 'hidden' : ''}><input type="checkbox" ${value?.length === 0 ? 'checked' : ''}>${r.none}</label>
      </div>
      ${key === 'collection' ? '<div id="scheduled-events" hidden></div>' : ''}`;
  }
  const keys = Object.entries(counts[key]);
  return `${key === 'inventory' ? '<p class="hint">Enter the latest count of available units for each blood type.</p>' : ''}
    <div class="fields ${keys.length === 8 ? 'four' : keys.length === 3 ? 'three' : 'two'}">
    ${keys.map(([name, label]) => numberField(name, label, value?.[name])).join('')}</div>`;
}
function fieldValues(root) {
  return Object.fromEntries(
    [...root.querySelectorAll('[data-field]')].map((el) => [el.dataset.field, el.value.trim()]),
  );
}
function readGroup(key, el) {
  if (!repeated[key]) return readSection(fieldValues(el));
  const rows = [...el.querySelectorAll('.entry-row')];
  if (!rows.length) return el.querySelector('input[type=checkbox]').checked ? [] : null;
  return rows.map((row) => {
    const values = fieldValues(row);
    for (const k of Object.keys(repeated[key].numbers)) values[k] = readCount(values[k]);
    return values;
  });
}
export function openEditor({ dialog, date, existing, sample, fetchDrives, save, onDone, onCancel }) {
  const prev = existing?.report ?? emptyReport();
  const editing = !!existing;
  const token = Symbol();
  dialog.token = token;
  dialog.className = 'editor';
  dialog.innerHTML = `<form id="entry" autocomplete="off">
    ${dialogHead((sample ? 'Sample | ' : '') + (editing ? 'Edit' : 'Enter') + ' daily report', periodLabel('daily', date))}
    <div class="dialog-content">
      <p class="help">Leave an entire section blank if it hasn’t been reported. Enter 0 for a confirmed zero. ${sample ? 'Use fictional details only.' : '<b>Saving publishes this report, including sites and teams, to anyone with the link.</b>'} Keep donor and patient information out of the report.</p>
      ${Object.entries(sections)
        .map(
          ([key, [title]], i) => `<section class="group" data-section="${key}">
        <div class="flex between group-title"><h3 class="flex">${i + 1}. ${esc(title)}</h3>
        ${repeated[key] ? '' : '<button type="button" class="small text zeros" data-zero>Fill blanks with 0</button>'}</div>
        ${group(key, prev[key], !sample && !!fetchDrives)}</section>`,
        )
        .join('')}
    </div>
    <div class="dialog-bottom"><p role="alert" class="error" hidden></p>
      <div class="flex between"><span class="hint" id="entry-state"></span>
        <div class="flex"><button type="button" data-close>Cancel</button>
        <button type="submit" class="primary">${sample ? 'Save sample' : editing ? 'Save changes' : 'Save report'}</button></div>
      </div>
    </div></form>`;
  const form = dialog.querySelector('form'),
    error = form.querySelector('.error');
  const groups = [...form.querySelectorAll('.group')];
  let dirty = false,
    saving = false,
    events = [],
    conflict = false;
  function warn(message) {
    error.textContent = message;
    error.hidden = !message;
  }
  function changed(initial = false) {
    if (!initial) {
      dirty = true;
      if (!conflict) warn('');
    }
    let filled = 0;
    for (const el of groups) {
      const key = el.dataset.section;
      if (repeated[key]) {
        const any = !!el.querySelector('.entry-row'),
          none = el.querySelector('.check');
        if (any) none.querySelector('input').checked = false;
        none.hidden = any;
        if (any || none.querySelector('input').checked) filled++;
      } else {
        const nums = [...el.querySelectorAll('input')];
        const any = nums.some((field) => field.value.trim());
        nums.forEach((field) => (field.required = any));
        if (any) filled++;
      }
    }
    form.querySelector('#entry-state').textContent = filled + ' of 7 sections started';
  }
  function addRow(el, values) {
    const rows = el.querySelector('.rows');
    if (rows.children.length >= 200) return warn('A section can contain up to 200 entries.');
    rows.insertAdjacentHTML('beforeend', rowForm(el.dataset.section, values));
    changed();
    const row = rows.lastElementChild;
    row.querySelector('input').focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }
  function cancel() {
    if (saving || (dirty && !confirm('Discard unsaved changes to this daily report?'))) return;
    onCancel();
  }
  async function schedule(button) {
    const box = form.querySelector('#scheduled-events');
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.textContent = 'Checking the Scheduler…';
    button.disabled = true;
    try {
      events = await fetchDrives(date);
      if (dialog.token !== token) return;
      if (!events.length)
        box.textContent = 'No confirmed blood drives on this day. You can add a site manually.';
      else
        box.innerHTML = `<p>Choose a scheduled drive. Confirm the venue, address and actual team, then enter the counts.</p>
        ${events.map((event, i) => `<button type="button" data-import="${i}" class="small">${esc(event.venue)} · ${esc(event.address)}</button>`).join('')}`;
    } catch {
      box.textContent = 'Scheduler unavailable. You can still add a site manually.';
    } finally {
      button.disabled = false;
    }
  }
  form.oninput = (e) => {
    e.target.setCustomValidity?.('');
    changed();
  };
  form.onclick = (e) => {
    const button = e.target.closest('button');
    if (!button || button.type === 'submit' || saving) return;
    const el = button.closest('.group');
    if (button.hasAttribute('data-close')) cancel();
    else if (button.id === 'scheduled') schedule(button);
    else if (button.hasAttribute('data-import')) {
      addRow(el, events[Number(button.dataset.import)]);
      button.disabled = true;
    } else if (button.dataset.add) addRow(el);
    else if (button.hasAttribute('data-remove')) {
      const row = button.closest('.entry-row');
      if (
        Object.values(fieldValues(row)).some(Boolean) &&
        !confirm('Remove this entry from this report?')
      )
        return;
      row.remove();
      changed();
    } else if (button.hasAttribute('data-zero')) {
      el.querySelectorAll('input').forEach((n) => {
        if (!n.value.trim()) {
          n.value = '0';
          n.setCustomValidity('');
        }
      });
      changed();
    }
  };
  const guard = (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = true;
    }
  };
  window.addEventListener('beforeunload', guard);
  function cleanup() {
    if (dialog.token === token && dialog.open) return;
    window.removeEventListener('beforeunload', guard);
    dialog.removeEventListener('close', cleanup);
  }
  dialog.addEventListener('close', cleanup);
  dialog.oncancel = (e) => {
    e.preventDefault();
    cancel();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (saving || conflict) return;
    for (const field of form.querySelectorAll('[data-field][required]')) {
      if (!field.value.trim()) {
        field.setCustomValidity('Enter a value.');
        field.reportValidity();
        return;
      }
    }
    const value = emptyReport();
    try {
      for (const el of groups) value[el.dataset.section] = readGroup(el.dataset.section, el);
    } catch (err) {
      warn(err.message);
      return;
    }
    if (!sectionCount(value)) return warn('Fill at least one section before saving.');
    if (editing) {
      const cleared = Object.keys(prev).filter((key) => prev[key] != null && value[key] == null);
      if (
        cleared.length &&
        !confirm('Mark these sections as unreported?\n' + cleared.map((k) => sections[k][0]).join(', '))
      )
        return;
    }
    const submit = form.querySelector('[type=submit]'),
      title = submit.innerHTML;
    const controls = [...form.elements].filter((f) => !f.disabled);
    saving = true;
    warn('');
    controls.forEach((f) => (f.disabled = true));
    submit.textContent = 'Saving…';
    try {
      const row = await save({
        report_date: date,
        revision: (existing?.revision || 0) + 1,
        report: value,
      });
      if (dialog.token !== token) return;
      dirty = false;
      onDone(row);
    } catch (err) {
      conflict = ['23505', '40001'].includes(err.code);
      warn(
        conflict
          ? 'Another revision has been saved. Keep a copy of your changes, then close and refresh before editing again.'
          : err.code === '42501'
            ? 'Your account cannot save this report. Check your access and the reporting date.'
            : err.code === '23514'
              ? 'Review the entry lengths and counts. The report could not be saved.'
              : 'Save could not be confirmed. Your entries are still here. Check your connection and try again.',
      );
    } finally {
      saving = false;
      controls.forEach((f) => (f.disabled = false));
      submit.disabled = conflict;
      submit.innerHTML = title;
    }
  };
  changed(true);
  dialog.showModal();
  form.querySelector('.dialog-content').scrollTop = 0;
}

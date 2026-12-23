import { periods, bounds, shift, dateOf, dates, formatDate, periodLabel } from './report.mjs';
import { dialogHead, icon } from './views.mjs';

export function openCalendar(
  dialog,
  { kind, anchor, today, min = '1900-01-01', max = today, choose, title },
) {
  const label =
    title || 'Select ' + { daily: 'date', weekly: 'week', monthly: 'month', yearly: 'year' }[kind];
  let page = anchor;
  const [first, last] = bounds(kind, anchor);
  dialog.className = 'calendar-dialog';
  dialog.oncancel = null;
  function render() {
    const year = Number(page.slice(0, 4));
    const years = kind === 'yearly',
      months = kind === 'monthly';
    const base = year - (year % 12);
    const [start, end] = years
      ? [base + '-01-01', base + 11 + '-12-31']
      : bounds(months ? 'yearly' : 'monthly', page);
    const heading = years
      ? `${base} – ${base + 11}`
      : months
        ? String(year)
        : periodLabel('monthly', page);
    const cell = (date, text, other = false) => {
      const [a, b] = bounds(kind, date);
      const current = date >= first && date <= last;
      const disabled = b < min || a > max;
      return `<button type="button" class="${other ? 'other ' : ''}${a <= today && today <= b ? 'is-today' : ''}" data-day="${date}" aria-pressed="${current}" aria-label="${periodLabel(months || years ? kind : 'daily', date)}" ${disabled ? 'disabled' : ''}>${text}</button>`;
    };
    let content;
    if (years || months) {
      content = Array.from({ length: 12 }, (_, i) => {
        const date = years ? base + i + '-01-01' : year + '-' + String(i + 1).padStart(2, '0') + '-01';
        return cell(date, years ? base + i : formatDate(date, { month: 'short' }));
      }).join('');
    } else {
      const monday = shift(start, -((dateOf(start).getUTCDay() + 6) % 7));
      const sunday = shift(end, (7 - dateOf(end).getUTCDay()) % 7);
      content = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<b>${d}</b>`).join('');
      for (const date of dates(monday, sunday)) {
        content += cell(date, Number(date.slice(-2)), date < start || date > end);
      }
    }
    dialog.innerHTML =
      dialogHead(label, kind === 'weekly' ? 'Select any date in a Monday–Sunday week.' : '') +
      `
      <div class="calendar-body">
      <div class="flex between"><button data-step="-1" aria-label="Earlier" class="icon-only" ${start <= min ? 'disabled' : ''}>${icon('ChevronLeft')}</button>
      <h3>${heading}</h3><button data-step="1" aria-label="Later" class="icon-only" ${end >= max ? 'disabled' : ''}>${icon('ChevronRight')}</button></div>
      <div class="cal-grid ${years || months ? 'broad' : ''}">${content}</div>
      <div class="flex between"><button type="button" class="text small" data-day="${today}" ${max < today ? 'hidden' : ''}>${kind === 'daily' ? 'Today' : 'Current ' + periods[kind][0].toLowerCase().replace(/ly$/, '')}</button>
      <label class="jump">Jump to <input type="number" min="${min.slice(0, 4)}" max="${max.slice(0, 4)}" step="1" aria-label="Jump to year" value="${year}"></label></div></div>`;
    dialog.querySelector('.jump input').onchange = (e) => {
      const value = e.target.value;
      if (value.length !== 4 || !e.target.checkValidity()) return;
      page = value + '-01-01';
      render();
    };
    dialog.querySelectorAll('[data-step]').forEach(
      (btn) =>
        (btn.onclick = () => {
          page = btn.dataset.step === '1' ? shift(end, 1) : shift(start, -1);
          render();
          dialog.querySelector('[data-step="' + btn.dataset.step + '"]')?.focus();
        }),
    );
    dialog.querySelectorAll('[data-day]').forEach(
      (btn) =>
        (btn.onclick = () => {
          const date = btn.dataset.day;
          dialog.close();
          choose(date > max ? max : date < min ? min : date);
        }),
    );
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
  }
  render();
  dialog.showModal();
}

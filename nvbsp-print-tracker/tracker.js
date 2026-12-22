import { createClient } from "../scheduler/public/vendor/supabase.js";

const element = (id) => document.getElementById(id);
const loginForm = element("login-form");
const recordForm = element("record-form");
const seriesForm = element("series-form");
const allocationSelect = element("allocation");
const pageSize = 15;
const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
});
const quantityFormatter = new Intl.NumberFormat("en-PH");
const config = window.SCHEDULER_CONFIG;
const client = createClient(config.supabaseUrl, config.supabasePublishableKey);

let activeUser = null;
let sessionVersion = 0;
let allocations = [];
let cursors = [null];
let snapshot = null;
let busy = false;
let lastRefresh = 0;

function showStatus(message = "", isError = false) {
  const status = element("status");
  status.textContent = message;
  status.toggleAttribute("data-error", isError);
}

function barcode(serial) {
  return serial == null ? "—" : "NVBSP" + serial;
}

function parseBarcode(input) {
  const match = /^(?:NVBSP)?([1-9]\d{10})$/i.exec(input.trim());
  if (!match) throw new Error("Enter a full NVBSP barcode or its 11-digit serial.");
  return Number(match[1]);
}

function selectedSeries() {
  return allocations.find((entry) => entry.first_serial === Number(allocationSelect.value));
}

// Preview and submit share the same inclusive range calculation.
function readRange(form) {
  const { first, last, quantity } = form.elements;
  const start = parseBarcode(first.value);
  const endId = last.value.trim();
  const count = quantity.value.trim();
  if (count && endId) throw new Error("Use either the last barcode ID or the quantity. Clear one field.");
  if (count && (!/^\d+$/.test(count) || Number(count) < 1)) {
    throw new Error("Quantity must be a positive whole number.");
  }
  if (form === seriesForm && !endId && !count) {
    throw new Error("Enter the last barcode ID or the quantity assigned.");
  }
  const end = endId ? parseBarcode(endId) : start + Number(count || 1) - 1;
  if (end > 99999999999) throw new Error("This quantity would exceed the 11-digit serial limit.");
  if (end < start) throw new Error("The last barcode must be at or after the first barcode.");

  const overlaps = (row) => start <= row.last_serial && end >= row.first_serial;
  if (form === seriesForm) {
    const conflict = allocations.find(overlaps);
    if (conflict) {
      throw new Error("Already in inventory or overlapping " +
        barcode(conflict.first_serial) + " to " + barcode(conflict.last_serial) + ".");
    }
  } else {
    const series = selectedSeries();
    if (!series || start < series.first_serial || end > series.last_serial) {
      throw new Error("The entire print run must be within the selected series.");
    }
    if (snapshot?.next == null || start < snapshot.next || snapshot.records.some(overlaps)) {
      throw new Error("This run overlaps recorded barcodes. Check the print history.");
    }
  }
  return { start, end, count: end - start + 1 };
}

function previewRange(form) {
  const output = form.querySelector(".range-preview");
  const submit = form.querySelector("button[type=submit]");
  const { first, last, quantity } = form.elements;
  const empty = ![first, last, quantity].some((input) => input.value.trim());
  output.removeAttribute("data-error");
  submit.disabled = true;
  if (form === recordForm && !snapshot) {
    output.textContent = "Select a saved series to record a print run.";
  } else if (form === recordForm && snapshot.next == null) {
    output.textContent = "This series is fully recorded. Select another series or add a new one.";
  } else if (empty) {
    output.textContent = "The ID range and total will appear here before you save.";
  } else {
    try {
      const { start, end, count } = readRange(form);
      output.textContent = count === 1 ? barcode(start) + " · 1 barcode" :
        barcode(start) + " to " + barcode(end) + " · " + quantityFormatter.format(count) + " barcodes";
      submit.disabled = false;
    } catch (error) {
      output.textContent = error.message;
      output.setAttribute("data-error", "");
    }
  }
}

function toggleSeriesForm(open) {
  seriesForm.hidden = !open;
  element("add-series").setAttribute("aria-expanded", String(open));
  if (open) {
    showStatus();
    previewRange(seriesForm);
    seriesForm.elements.first.focus();
  }
}

function manilaToday() {
  const parts = Object.fromEntries(dateFormatter.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join("-");
}

function setPrintDate(reset = false) {
  const input = recordForm.elements.printedOn;
  input.max = manilaToday();
  if (reset || !input.value) input.value = input.max;
}

function syncControls() {
  allocationSelect.disabled = busy || !allocations.length;
  element("refresh").disabled = busy;
  element("add-series").disabled = busy;
  element("series-fields").disabled = busy;
  element("record-fields").disabled = busy || snapshot?.next == null;
  element("copy-next").disabled = busy || snapshot?.next == null;
  element("use-next").disabled = busy || snapshot?.next == null;
  element("previous").disabled = busy || !snapshot || cursors.length === 1;
  element("more").disabled = busy || !snapshot || snapshot.records.length <= pageSize;
  for (const button of element("inventory").querySelectorAll("button")) button.disabled = busy;
  for (const fields of document.querySelectorAll(".receipt-fields")) fields.disabled = busy;
}

function renderReceipt(cell, record) {
  if (record.received_by || !record.printed_by) {
    cell.textContent = record.received_by ?? "—";
    return;
  }

  const details = element("receipt-form-template").content.firstElementChild.cloneNode(true);
  const form = details.querySelector("form");
  const saveReceipt = lock(async (session) => {
    const recipient = form.elements.receivedBy.value.trim();
    if (!recipient) throw new Error("Enter the recipient’s name.");
    showStatus("Saving recipient…");
    const { data, error } = await client.from("nvbsp_print_records")
      .update({ received_by: recipient })
      .eq("first_serial", record.first_serial)
      .is("received_by", null)
      .select("received_by")
      .maybeSingle();
    if (session !== activeUser) return;
    if (error) throw error;
    if (!data) {
      await loadSnapshot(session, cursors);
      if (session === activeUser) showStatus("The receipt record changed. Check the refreshed print history.", true);
      return;
    }
    record.received_by = data.received_by;
    cell.textContent = data.received_by;
    showStatus("Recipient recorded.");
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveReceipt();
  });
  cell.append(details);
}

// On small screens each row stacks vertically. Reuse the table headers as labels.
function labelRow(row) {
  const headings = row.closest("table").tHead.rows[0].cells;
  for (const cell of row.cells) cell.dataset.label = headings[cell.cellIndex].textContent;
}

function renderSnapshot() {
  previewRange(recordForm);
  element("archive-note").hidden = allocationSelect.value !== "20269249951";
  element("qa-report-link").hash = allocationSelect.value ? "series=" + allocationSelect.value : "";
  element("next").textContent = barcode(snapshot?.next);
  element("highest").textContent = barcode(snapshot?.highest);
  element("printed").textContent = snapshot ? quantityFormatter.format(snapshot.printed) : "—";
  element("remaining").textContent = snapshot ? quantityFormatter.format(snapshot.remaining) : "—";
  element("next-note").textContent = !snapshot ? "" : snapshot.next == null
    ? "Allocation fully printed."
    : snapshot.highest > snapshot.next ? "There is an unrecorded gap below the highest printed ID." : "";

  const history = element("history");
  history.replaceChildren();
  if (snapshot && !snapshot.records.length) {
    const cell = history.insertRow().insertCell();
    cell.colSpan = 7;
    cell.textContent = "No printed barcodes recorded for this allocation.";
  }
  for (const record of snapshot?.records.slice(0, pageSize) ?? []) {
    const row = history.insertRow();
    const values = [
      barcode(record.first_serial), barcode(record.last_serial),
      quantityFormatter.format(record.last_serial - record.first_serial + 1),
      record.printed_on ?? "—", record.printed_by ?? "—",
    ];
    for (const value of values) row.insertCell().textContent = value;
    renderReceipt(row.insertCell(), record);
    row.insertCell().textContent = record.remarks || "—";
    labelRow(row);
  }
  syncControls();
}

function lock(task) {
  return async () => {
    if (busy || !activeUser) return;
    const session = activeUser;
    busy = true;
    syncControls();
    try {
      await task(session);
    } catch (error) {
      if (session === activeUser) showStatus(error.message, true);
    } finally {
      if (session === activeUser) {
        busy = false;
        syncControls();
      }
    }
  };
}

function renderInventory() {
  previewRange(seriesForm);
  const table = element("inventory");
  table.replaceChildren();
  if (!allocations.length) {
    const cell = table.insertRow().insertCell();
    cell.colSpan = 4;
    cell.textContent = "No barcode series yet. Select Add new series to enter your first allocation.";
  }
  for (const { first_serial, last_serial } of allocations) {
    const row = table.insertRow();
    row.insertCell().textContent = barcode(first_serial);
    row.insertCell().textContent = barcode(last_serial);
    row.insertCell().textContent = quantityFormatter.format(last_serial - first_serial + 1);
    const action = row.insertCell();
    if (first_serial === Number(allocationSelect.value)) {
      row.className = "selected";
      action.textContent = "Selected";
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = "Use series";
      button.setAttribute("aria-label", "Use series starting at " + barcode(first_serial));
      button.addEventListener("click", () => {
        allocationSelect.value = String(first_serial);
        selectSeries();
      });
      action.append(button);
    }
    labelRow(row);
  }
}

async function loadAllocations(session, preferred = allocationSelect.value) {
  const entries = [];
  let before;
  const batchSize = 100;
  do {
    let query = client.from("nvbsp_print_allocations")
      .select("first_serial,last_serial").order("first_serial", { ascending: false }).limit(batchSize);
    if (before != null) query = query.lt("first_serial", before);
    const { data, error } = await query;
    if (session !== activeUser) return;
    if (error) throw error;
    entries.push(...data);
    before = data.length === batchSize ? data.at(-1).first_serial : null;
  } while (before != null);

  allocations = entries;
  allocationSelect.replaceChildren(...allocations.map((allocation) => {
    const option = document.createElement("option");
    option.value = allocation.first_serial;
    option.textContent = barcode(allocation.first_serial) + " to " + barcode(allocation.last_serial);
    return option;
  }));
  const selected = allocations.find((allocation) => String(allocation.first_serial) === String(preferred));
  allocationSelect.value = String((selected ?? allocations[0])?.first_serial ?? "");
  renderInventory();
}

async function loadSnapshot(session, pages = [null]) {
  snapshot = null;
  renderSnapshot();
  if (!allocationSelect.value) return;
  const { data, error } = await client.rpc("nvbsp_print_snapshot", {
    p_allocation: Number(allocationSelect.value),
    p_before: pages.at(-1),
  });
  if (session !== activeUser) return;
  if (error) throw error;
  if (!data) throw new Error("This allocation is unavailable. Refresh the tracker or check your administrator access.");
  snapshot = data;
  cursors = pages;
  lastRefresh = Date.now();
  renderSnapshot();
}

function showLogin() {
  sessionVersion++;
  activeUser = null;
  allocations = [];
  cursors = [null];
  snapshot = null;
  busy = false;
  allocationSelect.replaceChildren();
  seriesForm.reset();
  toggleSeriesForm(false);
  renderInventory();
  recordForm.reset();
  renderSnapshot();
  element("login-panel").hidden = false;
  element("sign-out").hidden = true;
  element("tracker").hidden = true;
  showStatus();
}

const refresh = lock(async (session) => {
  showStatus("Loading print records…");
  snapshot = null;
  renderSnapshot();
  await loadAllocations(session);
  if (session !== activeUser) return;
  await loadSnapshot(session);
  if (session === activeUser) showStatus();
});

async function enterTracker(session) {
  const version = sessionVersion;
  const { data, error } = await client.rpc("scheduler_is_admin");
  if (version !== sessionVersion) return;
  if (error) {
    showLogin();
    showStatus(error.message, true);
    return;
  }
  if (!data) {
    await client.auth.signOut({ scope: "local" });
    showLogin();
    showStatus("An NMRBC Scheduler administrator account is required.", true);
    return;
  }
  activeUser = session.user;
  element("login-panel").hidden = true;
  element("sign-out").hidden = false;
  element("tracker").hidden = false;
  setPrintDate(true);
  await refresh();
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector("button");
  button.disabled = true;
  showStatus("Signing in…");
  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: loginForm.elements.email.value.trim(),
      password: loginForm.elements.password.value,
    });
    loginForm.elements.password.value = "";
    if (error) throw error;
    await enterTracker(data.session);
  } catch (error) {
    showStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
});

element("sign-out").addEventListener("click", async () => {
  const { error } = await client.auth.signOut({ scope: "local" });
  if (error) showStatus(error.message, true);
  else showLogin();
});
client.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT") showLogin();
});

element("refresh").addEventListener("click", refresh);
window.addEventListener("focus", () => {
  if (Date.now() - lastRefresh > 15000) refresh();
});
const selectSeries = lock(async (session) => {
  recordForm.reset();
  setPrintDate(true);
  renderInventory();
  showStatus("Loading print records…");
  await loadSnapshot(session);
  if (session === activeUser) showStatus();
});
allocationSelect.addEventListener("change", selectSeries);
element("add-series").addEventListener("click", () => toggleSeriesForm(seriesForm.hidden));
element("cancel-series").addEventListener("click", () => {
  seriesForm.reset();
  toggleSeriesForm(false);
  element("add-series").focus();
});
element("use-next").addEventListener("click", () => {
  if (snapshot?.next == null) return;
  recordForm.elements.first.value = barcode(snapshot.next);
  previewRange(recordForm);
  recordForm.elements.last.focus();
});
for (const form of [seriesForm, recordForm]) {
  const fields = form.querySelector(".batch-fields");
  fields.addEventListener("input", () => previewRange(form));
  // Barcode scanners often send Enter after an ID. Never let it submit the form.
  fields.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.target.name === "first") form.elements.last.focus();
    else if (form === recordForm) form.elements.printedOn.focus();
    else form.querySelector("button[type=submit]").focus();
  });
}
element("more").addEventListener("click", lock(async (session) => {
  await loadSnapshot(session, [...cursors, snapshot.records[pageSize - 1].first_serial]);
  if (session === activeUser) showStatus();
}));
element("previous").addEventListener("click", lock(async (session) => {
  await loadSnapshot(session, cursors.slice(0, -1));
  if (session === activeUser) showStatus();
}));
element("copy-next").addEventListener("click", async () => {
  if (snapshot?.next == null) return;
  const value = barcode(snapshot.next);
  try {
    await navigator.clipboard.writeText(value);
    showStatus("Copied " + value + ".");
  } catch {
    showStatus("Select the displayed barcode to copy it.", true);
  }
});

const saveSeries = lock(async (session) => {
  const { start, end, count } = readRange(seriesForm);

  showStatus("Saving barcode series…");
  const { error } = await client.from("nvbsp_print_allocations").insert({
    first_serial: start, last_serial: end,
  });
  if (session !== activeUser) return;
  if (error) {
    if (["23505", "23P01"].includes(error.code)) {
      throw new Error("This range overlaps a saved series. Refresh to see the latest inventory.");
    }
    if (error.code === "42501") throw new Error("Series could not be saved. Check your administrator access and the series inventory setup in Supabase.");
    throw error;
  }

  seriesForm.reset();
  toggleSeriesForm(false);
  recordForm.reset();
  setPrintDate(true);
  snapshot = null;
  renderSnapshot();
  const message = "Saved " + barcode(start) + " to " + barcode(end) + " (" +
    quantityFormatter.format(count) + ") in inventory.";
  try {
    await loadAllocations(session, start);
    if (session !== activeUser) return;
    if (selectedSeries()?.first_serial !== start) throw new Error("Series unavailable.");
    await loadSnapshot(session);
  } catch {
    if (session === activeUser) showStatus(message + " Select Refresh to reload the inventory.", true);
    return;
  }
  if (session === activeUser) {
    showStatus(message + " Record each print run after printing.");
    if (snapshot.next != null) {
      recordForm.elements.first.value = barcode(snapshot.next);
      previewRange(recordForm);
    }
  }
});
seriesForm.addEventListener("submit", (event) => {
  event.preventDefault();
  saveSeries();
});

const saveRecord = lock(async (session) => {
  if (!snapshot) return;
  const allocation = selectedSeries();
  const { printedOn, printedBy, receivedBy, remarks } = recordForm.elements;
  const { start, end, count } = readRange(recordForm);
  const printer = printedBy.value.trim();
  if (!printer) throw new Error("Enter the name of the person who printed the barcodes.");

  showStatus("Saving print record…");
  const { error } = await client.from("nvbsp_print_records").insert({
    first_serial: start, last_serial: end,
    allocation_first: allocation.first_serial, allocation_last: allocation.last_serial,
    printed_on: printedOn.value, printed_by: printer,
    received_by: receivedBy.value.trim() || null, remarks: remarks.value.trim(),
  });
  if (session !== activeUser) return;
  if (error) {
    if (["23505", "23P01"].includes(error.code)) {
      await loadSnapshot(session);
      if (session === activeUser) showStatus("This entry overlaps a recorded barcode or range. Check the print history.", true);
      return;
    }
    throw error;
  }

  recordForm.reset();
  setPrintDate(true);
  const message = "Recorded " + quantityFormatter.format(count) + (count === 1 ? " barcode." : " barcodes.");
  try {
    await loadSnapshot(session);
  } catch {
    if (session === activeUser) showStatus(message + " Refresh to reload the latest totals.", true);
    return;
  }
  if (session === activeUser) showStatus(message);
});
recordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveRecord();
  recordForm.elements.first.focus();
});

try {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (data.session) await enterTracker(data.session);
  else showLogin();
} catch (error) {
  showLogin();
  showStatus(error.message, true);
}

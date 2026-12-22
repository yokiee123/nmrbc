# NVBSP Barcode Print Tracker

Open `/nvbsp-print-tracker/` from the same site as the dashboard, or select **Open Barcode Print Tracker** on the September 2026 QA report.

## Install on NMRBC

1. In the Supabase project configured by `scheduler/public/config.js`, confirm that the scheduler schema is installed. As the project owner, run `scheduler/supabase/nvbsp-print-tracker.sql` and then `scheduler/supabase/nvbsp-series-inventory.sql` in the SQL Editor.
2. Deploy the tracker directory and the updated QA report with the existing NMRBC site. The tracker uses the scheduler's Supabase URL, browser publishable key and bundled client.
3. Sign in with a scheduler administrator account. With the report history alone, the tracker shows **1,960 recorded**, **1,040 remaining**, and **NVBSP20269251911** as the next ID in the allocated range. Reconcile any labels printed after the September 28, 2026 QA report before using the next ID shown.

If the tracker already saves incoming series, this update needs no database changes. If it has printer and recipient fields but lacks the inventory insert policy, run only `scheduler/supabase/nvbsp-series-inventory.sql` before deploying the updated page.

## Add a new barcode series

1. Select **+ Add new series** in **Barcode series inventory**.
2. Scan or type the first assigned ID. Enter either the last assigned ID or the total quantity. Full NVBSP IDs and 11-digit serials are accepted. Both endpoints count, so a quantity of 100 ends 99 numbers after the first ID.
3. Check the range and quantity in the preview. Select **Save to inventory** once they match the assigned series. Overlapping series are rejected.
4. The new series is selected and the first ID appears in the print form. Saving a series leaves its printed count at zero. Use **Use series** or **Allocated barcode series** to switch between ranges and view their separate print histories.

## Record a print

- Scan or type the first printed barcode or select **Use next ID**. For a single print leave both **Last barcode ID** and **Quantity** empty. For a continuous run enter either the last printed ID or the quantity actually printed. A scanner's Enter suffix advances focus without saving.
- Enter the actual print date and the name of the person who printed the labels. If someone already received them, enter that person's name too, then select **Record as printed**. Both endpoints are included. If a print run skipped IDs, enter each continuous span separately.
- If the deployed form has no **Printed by** field, run `scheduler/supabase/nvbsp-legacy-print-form.sql` after the tracker schema. On that form, enter `Printed by: Full Name` in **Remarks**. The tracker saves that name in **Printed by**.
- If the handover takes place later, select **Record recipient** on that row in **Print history**. A saved recipient can only be corrected by the project owner.
- The next ID is the first unrecorded ID in the selected allocation. The highest printed ID may be greater if the records have a gap. Supabase rejects overlapping entries, including duplicates submitted by another workstation.
- Refresh before printing if others have used the printer. The preview does not reserve IDs. Coordinate the print run with other staff using the same allocation, then record the successful print.
- Open **QA report** from the tracker to see the selected series in the printable report. For example, recording 25 IDs from a new series of 100 leaves 75 remaining.

## Test locally

From `scheduler/` with the development dependencies installed, run `npm test` for database checks and `node --test tests/nvbsp-batches.browser.mjs` for the tracker workflow. The browser test uses Playwright Chromium and a disposable PGlite database. You can set `CHROMIUM_PATH` to use a local Chromium executable.

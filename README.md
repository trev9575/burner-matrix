# Burner Selection Matrix

Internal field-sales tool for choosing Beckett and Wayne (incl. Comet) oil and gas burners.
Filter by fuel, required firing rate (GPH or MBH), power available (with a 50 Hz option), approvals (UL Listed,
UL Recognized, CSA, Mass Code Approved), firing mode, application and footprint; three charts (AC Oil, DC Oil and AC Gas;
oil in GPH, gas in MBH, each on its own log scale) show every matching burner's firing range against the job. A burner
that runs on both AC and DC appears in both oil charts unless the Power filter rules one out.

- **Public page:** `http://YOUR-SERVER:8088/`, no sign-in.
- **Admin:** `http://YOUR-SERVER:8088/admin`, sign-in required. Add, edit, duplicate and delete burners,
  upload photos, undo any change, and manage who can sign in.

It is a small Node server (no dependencies) in one container. Burner data, uploaded photos,
users and the change history live in the `/data` folder (your Unraid appdata).

## 1. Build (automatic)

Every push to `main` checks `html/burners.json`, builds the image and publishes
`ghcr.io/trev9575/burner-matrix:latest`. If the package is private, run
`docker login ghcr.io -u trev9575` once on Unraid with a token that has `read:packages`.

## 2. Install / upgrade on Unraid

**Template:** copy `unraid/burner-matrix.xml` to
`/boot/config/plugins/dockerMan/templates-user/my-burner-matrix.xml`, then Docker → Add Container →
**burner-matrix**. If you already have the container, edit it and make these changes:

| Field | Value |
|---|---|
| Repository | `ghcr.io/trev9575/burner-matrix:latest` |
| Port | container **`8080`** → host `8088` (TCP) — the container port changed from 80 |
| Path | container `/data` → host `/mnt/user/appdata/burner-matrix` |
| Variable `ADMIN_USER` | your username, e.g. `trevor` |
| Variable `ADMIN_PASSWORD` | 8+ characters |

`ADMIN_USER`/`ADMIN_PASSWORD` are only used the **first** time, to create the first admin. After that,
sign in at `/admin`, change your password, and add other people under **Users**. You can then blank
the password variable.

**Everyone needs an account.** The whole site (matrix, photos, data) is behind sign-in. Give each rep
a **Rep** account (matrix + RFQs only); **Quoters** (inside sales) see every rep's RFQs once they're emailed (never drafts), plus customers and jobs, attach quotes and comment, but can't change burners or open Admin; **Editors** can also change burners and cross-references; **Admins** also manage people and settings.
Each person's full name, phone and email fill in *Prepared by* on their RFQs. Admins set these under
**Users**; anyone can change their own from **My profile** at the top of the main page.
**Photos are stored on the server.** Any burner photo that points at a website (the Wayne/Comet
ones in the seed list, or a URL pasted in admin) is downloaded into `/data/photos` when the container
starts and after each edit, and the burner is switched to the local copy. Admin → Settings → History has a
**Store web photos on server** button to retry; anything that can't be downloaded is listed so you can upload it by hand.

**Saved RFQs.** RFQs are saved on the server (`/data/rfqs`). Reps see their own under **My RFQs**;
editors and admins see everyone's (**RFQs**, with an *Only mine* filter). Draft RFQs can be reopened and edited by the rep who made them; once an RFQ is **emailed** it's locked (download, print or resend only), and **Copy to new RFQ** starts a revision with a new number. The server enforces the same rule.

**RFQ status.** Each RFQ shows Draft or Emailed automatically; the rep (or an editor/admin) can mark it
Quoted, Won or Lost from the list. Counts per status and the win rate (won ÷ won + lost) sit above the list
and filter it when clicked.

**Jobs.** The Jobs tab shows jobs won, the quarterly win rate, and *Lost Jobs*: a pie chart and
table of lost reasons (count, share, quoted value) with a period picker (all time, this quarter, last quarter,
last 4 quarters), followed by the list of lost jobs and their notes. Reps see their own; editors and admins can
pick a rep or everyone, and the lost-reason numbers follow that choice.

**Quarterly report.** Jobs → *Quarterly report* opens a printable one-page sales performance report for any
quarter (and, for editors/admins, any rep): headline numbers, win-rate trend, by-rep table, burners quoted and jobs won.
Use *Print / Save PDF*.

**Customer address book.** Company and Contact suggest names from past RFQs (everyone's). Picking a known company
fills in its site address and most recent contact; picking a contact fills their phone and email. It never overwrites
anything typed in by hand.

**Follow-up reminders.** Emailed or Quoted RFQs with no activity (email, status change, or "Followed up" click) for a set
number of days are flagged "Follow up", counted on the My RFQs tab and filterable. Admins set the days in
**Admin → Settings** (0 turns reminders off).

**Quote value and lost reason.** Marking an RFQ Quoted or Won asks for an optional dollar value; Lost asks why
(price, lead time, competitor, cancelled, technical fit, no response, other) plus a note. Values show in RFQs, Jobs
and the quarterly report, which also breaks down lost reasons.

**Export to Excel.** RFQs → *Export to Excel* downloads every RFQ you can see (reps: their own; editors/admins: all)
as an .xlsx with all fields, status, value and lost reason.

**Nightly backup.** Every night at 1:00 a.m. (container `TZ`, default America/New_York) the server copies everything in
`/data` except old backups into `/data/backups/YYYY-MM-DD_HHMM`, keeping the last 14. If the server was off at 1:00 it
takes one a minute after starting. Admin → Settings shows the last backup and has *Back up now*. To restore, stop the
container and copy the files from a backup folder back into the appdata folder.

**Customers.** The Customers tab lists every company from past RFQs (contact, RFQs, won, win rate, last RFQ).
Click one for its history: contacts, totals, burners quoted and every RFQ. Reps see other reps' RFQs for that customer as
summary rows only (who, when, burner, status). Company names in RFQs and Jobs link here too.
*+ Add customer* saves a company (address, any number of contacts, notes) before it has any RFQs; it shows up in the
list and in the RFQ address book right away. *Edit details* on a customer's page changes its saved address, contacts
and notes (allowed for whoever added it, any rep who has quoted it, editors and admins). Saved details are stored in
`customers.json` in the data folder and are included in the nightly backup.

**Duplicate warning.** When a company on a new RFQ already had an RFQ in the last 90 days, the sheet shows who quoted it,
when, which burner and its status (red when it's the same burner).

**Install as an app (needs https).** On iPhone/iPad: Safari → Share → *Add to Home Screen*. On Android: Chrome offers
*Install app* (or use the account menu → *Install app*). The app opens full screen with the Beckett icon. With no signal it
still shows the matrix, photos and your RFQ list, and new RFQs are saved on the phone, then uploaded and numbered when
the signal is back. *Keep me signed in* on the sign-in page keeps a session for 30 days (`REMEMBER_DAYS`); it's ticked by
default inside the installed app. Signing out clears everything the app saved on that device.

**Appliance specs.** The *Look up an appliance* box (next to *Biofuel rated*, beside *Replacing a burner?*) searches every loaded spec
guide (e.g. Beckett residential oil, commercial oil, residential gas and commercial gas), e.g. *Burnham V8H4* or *MPC-11*. Spaces,
dashes and leading zeros don't matter (*V-8H4 S*, *v8h4s*, *0488*); when nothing matches, *Did you mean* offers the closest models.
Results are grouped by appliance and guide with one line per burner: the firing rates are chips on that line (pick one and the
line follows it), plus *Details* and *Create RFQ*.
*Details* holds the key settings (nozzle, head, pump, manifold pressure, NG/LP orifice, firing mode, air tube combo, insertion),
every other column, the guide's note and *Show in the matrix*. *Create RFQ* fills in the appliance, required input, insertion
depth, key settings (Other Options), fuel, venting and firing mode where clear, and a note with the spec/chassis numbers. A spec's
burner is matched to the matrix burner of the same brand by name (AFG → AF/AFG; AFII 150 → AF/AFG).

Admins manage guides in **Admin → Settings → Appliance specs**: pick a brand and one or more CSV files. Each file becomes its own
guide, named from the file name (editable). Before loading, a file that replaces a guide shows what would change (added, removed,
changed, unchanged); loading replaces only that guide and keeps the old one for
*Restore previous*. A file with no burner column (Beckett's residential gas guide) asks for the one burner all its specs are for.
Guides can be downloaded as CSV, removed (and restored), and single specs edited. Spec-number link columns (Beckett Spec, Spec
Match, Possible Specs, Matched On) are ignored when a file is loaded. Stored in `specs/` in the data folder (backed up).

**Replacing a burner? (cross-reference).** In the box beside it, reps type another maker's (or an older)
model, e.g. *Carlin 301CRD*, and see the Beckett/Wayne burner(s) to sell instead, plus any note. *Show all in the matrix*
narrows the chart and table to just that entry's replacements (other filters cleared; a banner offers *Show all burners*); *Create RFQ* starts an RFQ with "Replaces Carlin 301CRD."
in Notes. Editors and admins keep the list in **Admin → Cross-reference** (the brand box suggests brands already used): add, edit or delete entries one at a time,
or paste many rows from a spreadsheet (Brand, Model, Replacement(s) separated by `;`, Note). The table filters by brand, model and fuel (oil/gas, from the replacement burners). Tick *Nothing we sell replaces it* (or put `none` in a pasted row) when nothing in the line replaces a model; reps then see that instead of a burner. Stored in `xref.json`
(included in backups); renaming a burner keeps its cross-references pointing at it.

**Info buttons.** A small **?** next to technical terms (firing rate, firing mode, power, turndown, overfire pressure,
flame size, footprint, biofuel, air tube, insertion depth, mounting, oil supply, venting, altitude, gas pressure,
controls, and the table's fit tags) opens a plain-English explanation. They're hidden on printouts and PDFs.

**"Did you mean…?" for customers.** When someone types a company on an RFQ (when they leave the field) or adds/renames one in
Customers, and it isn't a customer already on file but is very close to one (Acme Co / ACME, Inc. / Acme Company, & vs "and", Heating / Htg / Heat, Plumbing / Plbg, a word cut short,
or a typo or two), a popup offers the existing name(s), with their RFQ count and contacts. Picking one uses it (on the RFQ it also
fills in the address and contact; in Customers it opens that customer with what was typed carried over). *No, it's a different
customer* keeps the new name and doesn't ask again for that spelling.

**Deleting customers.** *Delete* on a customer's page (or in *Edit details*). A customer with no RFQs is simply removed (by whoever
added it, or an editor/admin). A customer with RFQs can be deleted by editors and admins, who choose either to **move its RFQs to
another customer** (for duplicates and misspellings: the RFQs' company name changes, and its contacts, address and notes are merged
into that customer) or to **keep the RFQs as they are** and just hide the customer from the list and suggestions (it comes back if a
newer RFQ uses the name, or it's added again). RFQs are never deleted with a customer; moves are recorded on each RFQ and in History.

**Finding RFQs.** The search box in RFQs looks through the RFQ number, customer, contact, job, burner, rep, appliance, site
address, email, phone, PO, notes (so a spec number like BCB7703 finds RFQs started from that spec) and the quote number; every word
must match. Searches also find archived RFQs.

**Several RFQs at once.** Tick the boxes in the RFQ list (or the box in the heading for everything shown) to mark them lost with
one reason, mark them followed up, or archive them. Archived RFQs drop out of the lists and counts, and show under *Archived*
(unarchive them the same way).

**Share a burner.** *Share* under a burner in the matrix table opens the burner's specs as text to copy, send as a text message
or email (edit it first if you like), and *Download spec sheet (PDF)*: a one-page sheet with the burner's details, photo and your
contact info, built by the server like the RFQ PDF.

**Quote templates and "I'm on it".** In the quote form, quoters can *Save as template* (price + note, remembered with the burner)
and *Start from a template* on the next one; templates for the RFQ's burner are listed first. On an emailed RFQ with no quote,
*I'm on it* tells the other quoters (and the rep) who is working on it; it shows in the RFQ list too, and clears when the quote is added.

**Burner manuals (Admin → Settings).** The server keeps copies of the latest burner manuals from both websites, for
admins only: every post titled *Burner Manual* in Beckett's *Manuals and Guides* (read through WordPress's JSON feed; each
post's HubSpot download buttons are followed to the PDF) and everything under *Product Manuals* on Wayne's *Product
Downloads* page (iHeat enclosures are listed but not kept by default). It checks once a week (and a few minutes after start
if the last check is older than that), or click *Check for new manuals*. A manual is downloaded again only when it changed
(ETag / Wayne's `?v=` version / the Beckett post's edit date); one that disappears from a site is kept and marked. Untick
*Keep* to stop keeping one. HubSpot's download buttons are followed like a browser (and, if they only redirect a real
browser, with the container's headless Chromium). *Matrix burners* lists every burner with its manual, matched by model
name (CG10-24 ≠ CG10; CF2300A ~ CF2300; a manual naming several models covers each); pick one by hand or *No manual* where
needed, and Data check warns about burners with none. Files are in `manuals/` in the data folder (hard-linked into backups), the list in
`manuals.json`. Set `MANUALS_AUTO=off` to turn off the weekly check.

**History and data check (Admin).** *History* lists who changed what (burners, firing ranges, cross-references, spec guides,
RFQs, quotes and templates, customers, users and settings), searchable, by person and by kind; burner changes have *Undo*
(puts the burner list back to just before that change). Stored in `activity.jsonl` (newest 5,000) plus the burner snapshots in
`history/`. *Data check* lists, most important first: burners missing a photo (or whose photo file is gone, or
still loads from another site), dimensions, air tube lengths, flame size, product page, fuel rating or notes, a step-down warning
with no high-voltage option, or a standard power that isn't one of its options; cross-references pointing at missing burners;
spec-guide burners not in the matrix, spec rates outside the burner's firing range, rows with no rate and exact duplicate rows; RFQs emailed a week ago with no quote, "I'm on it" claims 3+ days
old, won with no value, lost with no reason, drafts untouched for 30 days, and open RFQs whose burner was removed; customers spelled
more than one way or with no phone/email; office users with no email; no quoters; email not set up; and no recent backup.
Appliance lookups that find nothing are listed in Settings → Appliance specs (*Appliances searched for but not in any guide*).

**Dark mode.** *Dark mode* in the account menu (and at the top of Admin) switches the screen to a dark theme on that device;
until it's used, the device's own light/dark setting decides. Printouts and PDFs are always light.

**Lab Request tab.** Beckett's Oil Burner Application Request Form (REV6), filled in online: same sections, wording and layout, defined once in
`html/labform.js` for the page, the server's checks and the PDF. Anyone can start one; picking a known customer fills in its contact details, files can be attached
(PDF, pictures, Office files, drawings, .zip, up to 15 MB each, 20 per request), and leaving the form saves it as a draft. Chamber volume is worked out from the sizes (length, width and height, or length and diameter with *Cylindrical chamber* ticked) unless one is typed. On the list, a paperclip shows how many files a request has and drops them down to view or download. PDFs, pictures, .xlsx, .csv and .txt files open in a window over the page (spreadsheets laid out like Excel, with their widths, fonts, fills, borders and merged cells, but no charts or pictures; first 2,000 rows a sheet). Phones draw PDFs with pdf.js (`html/pdfjs`, Apache 2.0). *Submit to lab* needs the customer, contact, phone or
email, appliance type and model, firing rate and fuel; the rest can stay blank. The lab gets a phone notification and an email with the form and attachments (to every
Lab Personnel user, or the address in Admin → Settings → *Send lab requests to*). The lab sets the status (Submitted, In progress, Needs info, Completed, Cancelled) and the project
number, and both sides can send messages. Once the lab starts, the form is locked, except while it's on Needs info. Reps see their own requests; quoters, editors and admins see
everyone's. Requests are in `lab/` in the data folder (included in backups).

**Lab Personnel** is an account type that sees the burner matrix, Customers (contact details and that customer's lab requests only) and Lab Request: no RFQs, jobs, quotes or prices. The server
enforces it.

**Quotes from the office.** Under every saved RFQ there's a **Quote** panel. Quoters and admins click *Add quote*
and enter the price (the quote number fills in by itself: the one after the last quote's, starting at Q-1001; type another number to carry on from there) and the quote PDF (up to 10 MB), plus an optional note; the RFQ moves to **Quoted**
with that value, and (if email is set up) the rep gets an email with the PDF attached. The rep sees the price, note and
a *Download quote PDF* button. Until the rep opens it, a green number on their **RFQs** tab counts their newly quoted RFQs (it also pops a
message if a quote lands while the app is open); the rows are tinted green with a *New quote* tag and a *New quotes* filter. Quote PDFs are stored in `quotes/` in the data folder (included in backups).

**Waiting for quote.** In RFQs, staff get a *Waiting for quote* filter: emailed RFQs with no quote yet, oldest first,
each showing how long it has waited. Quoters land on it by default and their RFQs tab badge counts them.

**Comments.** Each saved RFQ has a comment thread between the rep and the office (never on the PDF or copied text).
Posting can email the other side: a rep's comment goes to the office people on that RFQ (or the default "Send to"
address); an office comment goes to the rep. New comments show as 💬 in the RFQ list until opened.

**Searched for but not in the list.** Searches in *Replacing a burner?* that find nothing are logged (once the typing
settles). Admin → Cross-reference lists them, most asked first, with who searched; *Add* fills the form, *Dismiss*
hides one, and they drop off automatically once a cross-reference matches.

**By burner (Jobs tab).** RFQs, quoted, won, lost and win rate per burner, most requested first, with a bar showing
each burner's mix of lost reasons (same colors as the Lost Jobs pie). Follows the rep picker; has its own period.

**Phone notifications.** Account menu → *Turn on notifications* (once per phone or computer). Reps get one when an RFQ
is quoted or the office comments; quoters get one when an RFQ is emailed in and when a rep comments. Tapping it opens
the RFQ. Turning it on sends a test notification. Works on Android (Chrome, Edge, Firefox), desktop browsers, and on
iPhone/iPad (iOS 16.4+) **only after adding the app to the Home Screen** and opening it from there. The server needs
outbound internet to reach Apple's/Google's push services; its keys are made once in `.vapid.json` in the data folder
(keep it: replacing it turns everyone's notifications off). Optional variable: `PUSH_CONTACT` (mailto: or https:).

**Quote turnaround (Jobs tab).** Average and median time from an RFQ first being emailed to the office's first quote,
share quoted within 2 days, how many are waiting now (and the oldest), and the same per quoter. Has its own period.

**Incompatible filters are grayed out.** Any fuel, brand, firing mode, power supply, application, turndown, biofuel
option that would leave no burners together with what's already chosen (including the firing rate) is
grayed out and can't be picked. 120 VAC is always selectable, since it records that the site has 120 V (which
turns off the step-down transformer warning). Hover it to see why; change another filter or press Reset to free it up.

**Discontinuation Notice.** In a burner's Power section, tick *Discontinuation Notice*, pick the *Recommended replacement* and add an optional
note (e.g. last order date). The burner gets a *Discontinuation notice* tag in the matrix, and when a rep starts an RFQ for it they see a warning
with three choices: use the replacement instead (the RFQ opens for it), continue with this burner, or go back. Data check flags a
replacement that's no longer in the matrix.

**Bulk edit.** (*Export to Excel* gives the same table: AC Oil / DC Oil / Gas sections, firing range headings, Tier and Why this tier, checkboxes and shaded not-applicable cells.) In Admin → Burners, *Bulk edit (table)* has a *Tier* column for a burner's Good / Better / Best / Custom rating in its firing range, with a *Why this tier* column next to it for the reason (shown when you hover the tier tag on the matrix page) (saved with the ranges; burners are put in ranges on the Firing ranges tab). It opens every burner as a spreadsheet-style table (split into AC Oil, DC Oil (12 / 24 VDC only) and Gas like the matrix page, then grouped by firing range, in the order on the Firing ranges tab, lowest maximum rate first; a burner is in the first range it's been put in on the Firing ranges tab; the rest stay at the end in the usual order): one row per burner,
columns grouped (Basics, Power, Firing modes, Applications, Approvals, Combustion, Size, Sales; tick which groups to show),
filter by name or fuel. Edit any cell, or tick rows and use *Set … to … / Apply to selected* to set one column on all of
them. Changed cells turn yellow and rows with a problem red (hover ⚠). *Save changes* saves them together as one History
entry (undoable); it refuses a burner someone else saved after you opened the table. Name, brand, air tubes, photo and UL
variants stay in the single-burner editor. *Export to Excel* saves every column for the burners listed (unsaved edits
included) as an .xlsx: yes/no fields are Excel in-cell checkboxes (Microsoft 365; older Excel and LibreOffice show
TRUE / FALSE), Fuel, Std supply, Parts and Service are dropdowns, numbers are numbers, and the burner names stay frozen.

**UL variants.** When one model is sold UL Listed, UL Recognized and/or non-UL on different voltages, tick *Sold in UL
variants* under Approvals in Admin → Burners and, for each UL class it comes in, tick that class and its voltages (picked
from the burner's Power available). The burner's UL Listed / UL Recognized boxes then follow the variants (so it can be
both). The matrix still shows one burner; with a UL box ticked, a voltage only counts if that UL class's variant comes on
it (e.g. UL Listed + 240 VAC shows the burner only if its UL Listed variant is 240 VAC). Stored as `variants`:
`[{"ul": "UL Listed", "power": ["120 VAC"]}, ...]`.

**RFQ form per burner.** In Admin → Burners, each burner has an *RFQ form* section. Untick a built-in box to leave it off that
burner's RFQ (hidden required boxes stop being required), or rename it. The choices in
Control, Pump type and External / Gas valve come only from Pricing → Cost Adders. *+ Add a box* adds a brand-new box: label, section (Customer & job, Application, Configuration requested, Add-Ons, or a new
section at the end with its own title), type (text, number, dropdown, long text), dropdown choices (optionally with "Other"),
a hint, required, and full width; reorder with the arrows. Copy a form from another burner, or go *Back to standard*. The form is
saved inside the burner (so it's in History / Undo), and each RFQ keeps the form it was made with. New boxes are included in
*Copy as text* and in the RFQ spreadsheet export (*Burner-specific boxes* column).

An *Option table* box is for things like control panels: rows are parts (part #, description), columns are features, and each
part has the features it comes with. Set it up with *Set up the table…*: copy the table in Excel (header row included), click the paste area and press Ctrl+V
(any mark such as ● or x counts), or edit it by hand. On the RFQ the rep can also just pick the part from the Part dropdown, which fills in
its features. On the RFQ the rep ticks features; only parts with every ticked feature stay
possible, features no remaining part has are greyed out, and features that every remaining part has are ticked automatically
(e.g. 120V Alarm brings Flame Fail Light). The smallest part that fits is written on the RFQ; if two equally small parts fit, it
asks for the feature that decides.

*Shared boxes:* use ⇉ on a new box to pick every burner that should have it. It's then one box on all of them ("Shared with N other
burners" shows under its label): edit or rename it on any of those burners and save, and the others update too (one History entry).
Untick a burner in ⇉ to take the box off it; ✕ removes it from the burner you're editing only. In Pricing, the box shows by its label
(e.g. *Panel*) on every burner that has it.

**Pricing (admins only).** Admin → Pricing has four pages. **Every amount typed there is a cost.** A burner's
*margin* turns cost into its **trade price** (cost ÷ (1 − margin), so $100 at 35 % is $153.85), and a customer's *tier* takes a % off that.
The conversion is done on the server: the RFQ page, quotes and PDFs only ever get trade prices, never a cost or a margin, whoever is signed
in. A burner with no margin has no price on RFQs. The **Price** panel beside an RFQ is shown to admins, editors and quoters, never to reps;
the Pricing pages themselves (costs, margins, tiers) stay with admins.

- *Configurations*: per burner, its model, voltage and phase (e.g. AFG-120S), plus 50/60 Hz where it comes in both and, on gas burners, firing mode
  (e.g. CG15-120S-MOD; ON = On/Off, LFS = low fire start, LHL = Lo-Hi-Lo, MOD = Modulating), each with a flat cost, and the burner's margin.
- *Cost Adders*: the one list of everything else, in categories you name and order. Each part has a part number, description, one standard
  cost, a note and the burners it's *Used on* (all, oil, gas or picked ones, with exceptions). Paste rows from Excel, *Add parts from Excel* (picking the full item list there goes to *Import item costs*), or
  search. Control and Pump Type are the RFQ's choices in those boxes. A category of your own can *Ask on the RFQ*: new RFQs get a dropdown
  with its name, and the part picked goes on the quote by itself. It can be *Pick one*, *Pick several* (a list to tick, plus *Other*), or *Add-Ons section*
  (tick boxes in the RFQ's own Add-Ons section, with an *Other / Details* box under them). *Head Shield* (pick several) and *Add-Ons* are there to start with;
  change or delete them like any other. Neither is required on the RFQ. The star sets a category's default on new RFQs (the first starred part the
  burner offers). Built-in options (valve, air tube, firing mode on oil burners) and gas trains (Gas Trains tab) are listed for pricing only.
  Built-in options and parts alike can be a burner's **standard**: Admin → Burners → *Standard Options* is one table of every burner's standard
  control, pump type, external (or gas) valve and any category asked on the RFQ. New RFQs start on them, marked (std); the rep can change
  them. The burner's cost is taken to include its standard pump and valve: they add nothing, and when another is picked only the difference
  between the two is added, as one line (a standard control is still added on top). A burner's own standard wins over the starred default. Editors can set these; no costs are shown there.
- *Cost Adder Rules*: per burner, the parts on it and when each goes on a quote. A cost, part number or note typed here is for that burner
  only (blank = the standard one, shown in gray). A rule can be for that burner or every burner with the part. A burner can also have its
  own default, leave a part off, or have one put on.
- *Margins & Tiers → Quantity breaks*: a % off when an RFQ's Quantity reaches 10, 25, 100… (your own quantities), for all burners or different for one. It comes
  off after the tier. A blank box uses the quantity before it; a burner's blank box uses the all-burners %; 0 = none. With a quantity above 1, the quote's price is
  the price each: the quote and its PDF show price each, quantity and total, and the RFQ's value is the total.
- *Customer Pricing*: a customer's own fixed price (one burner, or one configuration) or % off (one burner or every burner), with an end date and a note. It is used on
  that customer's RFQs instead of its tier and any quantity break; with a fixed price, cost adders still go on at the customer's tier. *Margin left* is the
  lowest margin it leaves (red = below cost). Data Check lists the ones below cost, ending within 30 days and ended. Stored in `customer-prices.json`.
- *Price Tester*: pick a burner, options, quantity and customer to see cost, margin, discounts, price and profit, and the same setup at every tier and quantity. Nothing is saved.
- *Price Sheets*: final prices only, for the trade price, a tier or a customer with special pricing, as PDF or Excel; with quantity prices and options if ticked. Burners
  with no cost or margin are left out.
- *Margins & Tiers*: every burner's margin in one table (paste a column from Excel, or set one % on all the burners shown) beside its trade
  and tier prices, and the tiers themselves (OEM1, OEM2, OEM3 and DISTY to start with; rename, add or delete any).

Parts, categories, rules and defaults are the same in today's and the next price list; only costs and margins differ. Tier discounts apply to both. Everything is in `pricing.json`
(format at the top of `lib/catalog.js`). Files from before this list are brought over the first time the new version starts and kept as
`pricing-before-catalog.json`; a part that had different prices on some burners keeps them as those burners' own. The Excel sheet has a row
per configuration, per part (standard cost) and per burner's own cost; a new part row with no ID adds it, and a new category name creates it.

A *rule* (Cost Adder Rules → Put On): conditions on the RFQ such as *Altitude > 2000*, *Control is With control*,
*Notes contains “CSD-1”* or *Quantity ≥ 5*, combined with all / any. A dropdown condition can hold several values: *Power is 240 VAC, 208 VAC 3P or 480 VAC 3P*, or *is not* any of them. When the rule holds, the adder is ticked on the
quote automatically (marked AUTO) and updates as the RFQ changes; it can still be ticked or unticked by hand.
Rules can also check the burner's own RFQ boxes (listed under *This burner's RFQ boxes*): a dropdown's choice, a number, text,
or for an option table which part was picked (*is* / *is not*) or whether it *includes* a feature.
Costs and margins are stored in `pricing.json` in the data folder (included in backups) and are never shown to reps or editors.

*Updating prices.* The bar across the top of the Pricing tab has:
- **Download Excel / Upload Excel.** Download every price as a sheet (one row per configuration or cost adder; leave its *ID* column as is), change costs, notes or settings in Excel, and upload it. You see every change (was → now, %) and any rows with problems
  before anything is saved. Rows left out of the sheet are left alone; rows with no ID are added as new.
- **Import item costs.** Upload the company's whole item list (.xlsx or .csv, up to 50 MB) with the headers *Item Number*, *Standard Cost* (or
  *Cost*), *Status*, *Description 1* and *Description*. Items are matched by number to cost adder part numbers, a burner's own part numbers, gas
  trains and configuration numbers (e.g. AFG-120S); every other row is ignored. You see each change before it's applied, and what couldn't be
  matched. A $0 or blank cost never replaces a cost here. When an item is listed twice, the row with status A wins; two different costs are
  reported and left alone, and so is a burner's own special cost.
- **Change costs in bulk.** Raise or lower configuration costs, cost adders or both by a % or a $ amount, for the burners in the list
  (search / brand filter), one burner, or every burner, optionally oil or gas only, rounded to the cent, $1, $5 … $100. Preview, then apply.
- **Prepare a next price list.** Starts as a copy of today's prices with a start date and note. Switch between *Prices now* and
  *Next price list* to edit either (by hand, in bulk or from Excel). On the start date it replaces today's prices by itself; *Start using it now*
  and *Discard* are there too. Quotes already given keep their price.
- **History and undo.** Every price change is in Admin → Settings → History; *Undo* puts every price back to just before that change.
- **No cost alert.** While any cost adder or configuration on a burner has no cost, a red count flashes on Settings and Data Check, and Data Check
  lists each one with why (no part number, not in the last cost file, $0 there…).
- **Data check** (admins) lists burners with no costs, costed burners with no margin, tiers with no discount, configurations with no cost, cost adder rules that check an RFQ box the burner no
  longer has, prices for burners no longer in the matrix, prices not changed in over a year, and when the next price list starts.

*Quotes.* In Admin → Settings → Quotes set how many days a quote is good for, and the terms printed on quote PDFs. Give a customer a price tier when editing it on the Customers page (admins only); the
Price panel on that customer's RFQs takes the discount off automatically (it can be changed on a single quote). When adding a quote:
- **Make the quote PDF for me** (ticked unless you upload your own) builds a PDF with the quote and RFQ numbers, the customer, the burner,
  the line items from the Price panel (configuration, cost adders, tier discount), the total, the good-until date, the note and the terms.
  It's attached to the RFQ and emailed to the rep like an uploaded one.
- The line items are saved with the quote and show on the quote card.
- **Good until** defaults from Settings. The RFQ list flags quotes that run out within 7 days and expired ones, Data check lists them,
  and an expired quote has **Re-quote at today's prices**.

**Firing ranges (good / better / best / custom).** In Admin → Burners → Firing Ranges, add named ranges such as *Gas up to 200 MBH* (fuel, AC or DC — a DC range is used only on the DC chart and an AC one only on the AC chart, so a burner that runs on both, like the EHASR, is listed under whichever range it's in on each chart —
from and to; oil in GPH, gas in MBH; blank *To* = no top), pick which burners are in each, and rate each one *Good*, *Better*,
*Best*, *Custom* or leave it unrated (*Add every overlapping burner* fills a range from the burners' firing rates). Ranges show in the
order listed. On the matrix, each chart is split into a section per range (the range is shaded across the scale), best
first, then *Not in a range*; the rating shows as a tag before the burner's name in the chart, and under its name in the
table with the range's name (with a required rate entered, only ranges that contain it). A burner can be in several
ranges. Stored in `ranges.json` in the data folder; renaming a burner keeps it in its ranges.

**240 VAC and 220 VAC 50 Hz.** Single-phase 208-240 VAC used to be one voltage with a 50 Hz box; it is now two voltages, and 208-240 VAC 3P is called 208 VAC 3P. On the first
start after the update every burner that had it gets 240 VAC, and the ones marked *also 50 Hz* on it get 220 VAC 50 Hz as well. Configurations,
cost adder rules, the next price list and unsent RFQs are brought over the same way; a configuration that covered both becomes one of each at the same
cost. RFQs that were already emailed keep the voltage they were sent with. Older price sheets and undone changes are converted as they come in.

**Control and pump voltages.** In Pricing → Cost Adders, each control and pump has a *Voltage* (12 / 24 VDC, 24 / 120 / 240 VAC, 120/240 VAC; pumps also
*N/A*, for ones without an electrical solenoid). An RFQ only offers the ones that work at the voltage picked: changing the voltage clears one that doesn't fit,
with a small triangle saying why, and it comes back if the voltage does. *Not set* and *N/A* fit everything, 240 VAC parts also fit 220 VAC 50 Hz,
three-phase burners take 120 or 240 VAC parts, and with a step-down transformer the parts have to be 120 VAC.

**50 Hz and approvals.** In Admin → Burners, tick *also 50 Hz* under 120 VAC, and the burner's approvals
(*UL Listed*, *UL Recognized*, *CSA*, *Mass Code Approved*, or *None of these*; ticking UL Listed unticks UL Recognized and the
other way round, here and in the matrix filter). The *also 50 Hz* box sits
under 120 VAC and works only while that voltage is ticked. For 240 VAC it is *also 220 VAC 50 Hz*. On the matrix, *120 V 50 Hz* and *220 V 50 Hz* appear under
the voltages once 120 VAC or 240 VAC is ticked; ticking it means that supply on site is 50 Hz, so a burner only
counts on it if it's 50 Hz there too (unpowered burners always show). *Approvals* has UL Listed, UL Recognized, CSA and
Mass Code Approved, none ticked to start; a burner must have every ticked approval. A burner whose approvals haven't been entered is hidden
whenever an approval is ticked (Data check warns about them). *Show in the matrix* from a spec or cross-reference clears the approval boxes.

**Step-down transformer warning.** Tick *Step-down transformer warning* on a burner in Admin → Burners. When a rep
clicks *Create RFQ* for that burner with only voltages above 120 V ticked in the Power filter (and 120 VAC not ticked),
a popup says a step-down transformer is required if 120 VAC isn't available at the site, which adds cost; they can go
back or continue. Admin → Settings has a master switch to turn these popups off for everyone.
**Firing rate units.** The required firing rate can be entered in GPH, MBH, BTU/hr, kW (1 kW = 3,412.14 BTU/hr) or Boiler HP (1 BHP = 33,475 BTU/hr). Picking Oil switches GPH/MBH to GPH and Gas to MBH; kW, Boiler HP and BTU/hr stay as picked.

**Entering prices quickly.** A burner with no prices asks what its price depends on (power, firing mode, control, air tube…) and makes one row per combination; settings left unticked stay off the table (+ Column brings one back). In the price and cost adder tables Enter / ↓ / ↑ move between rows, and a block copied from Excel can be pasted onto any name, price or note cell (it fills down, and extra cost adder rows are created). *Save & next burner* walks the list, Ctrl+S saves, and changing burner with unsaved prices offers Save / Don't save / Keep editing. The burner list can be filtered to burners with no prices or with blank ones.

**Entering cross-references quickly.** Replacements are picked by typing (Enter picks, Backspace removes). Several models can be added at once with commas (`301CRD, 401CRD`); the brand stays filled in for the next one, and *Same replacement as last* reuses the previous pick. A model that's already listed is pointed out while typing, with a link to edit it. Edit opens in place in the list, and Copy starts a new entry with the same brand, replacement and note. *Import from Excel* reads an .xlsx/.csv or pasted rows (Brand, Model, Replace with, Note; `;` between replacements, `none` for no replacement), shows new / updated / skipped rows first, and lets you pick a burner for any name it doesn't recognise. *Download Excel* gives the whole list in the same layout.

**Unused gas trains.** The Gas trains tab has a table of the trains no burner takes, with their specs; clicking one finds it in the main table.

**Admin tabs.** *Burners* has four pages: *Burners*, *Firing Ranges*, *Cross-Reference* and *Gas Trains*. *Settings* has *Settings*, *History*, *Data Check* and *Users* (editors see only History and Data Check).

**Part numbers.** Configuration names build themselves as MODEL-VOLTAGE from the Part Number Legend (AFG-120S, CG25-208T). `*` = any voltage (filled in from the RFQ), `?` = no code in the legend. The model code, and whether 240 VAC is coded 208S or 240S (220 VAC 50 Hz is always 220E), can be changed per burner above its price table; burners without a code are named by their voltage. A name typed by hand is kept. The codes are in `html/schema.js` (`PN_MODELS`, `PN_VOLT`).

**Suggested cross-references.** Admin → Burners → Cross-Reference lists Carlin, Riello and Power Flame burners that aren't in the list yet, each with our closest match by fuel, firing rate and firing mode, what differs, and a link to the published rating. Approve adds it (with their rate and mode as the note), Edit first opens it in the form, Dismiss hides it (filter: Dismissed, to bring one back). Matches are worked out live from the burner list, skipping discontinued and DC burners. The ratings are in `lib/competitors.js`; premix, combination gas/oil and DC models are left out on purpose. Air tube, head, mounting and chamber size are not checked.

**Motor horsepower.** Each burner can have a motor HP (`motorHp`), entered in the burner editor or the bulk-edit table's *Size & motor* group, as written on the spec sheet: a decimal or a fraction (1/7, 1/3, 1.5, 1 1/2; "1/3 HP" and "1-1/2" are tidied up). It shows in the matrix's *Motor (HP)* column, right of L × W × H, and on the RFQ's burner details. Blank shows as –.

**Gas trains (admin).** The Gas trains tab lists the gas train part numbers (pre-loaded with HGT04 … HGT81, always sorted A–Z with numbers in number order), each with optional specs: the min and max firing rate it works at (MBH; either can be left blank), high gas pressure limit (psi), pipe size (in), voltage, the firing modes and approvals it suits. Filters above the headings narrow the list by note, a firing rate the train works at, gas limit, pipe size, voltage, firing mode and approval (tick several; hidden rows are still saved). A "Gas trains by burner" list at the top shows each gas burner's standard and other trains (live, before saving). Below it, one column per gas burner: tick the trains each burner takes, and click ☆ to set the burner's standard train (★). The same ticks and a Standard gas train dropdown are in each gas burner's editor. Mappings are stored on the burner (`gasTrains`, `gasTrainStd`), so they follow renames and Undo; renaming a part number updates every burner, removing one takes it off them. The list itself is in `gastrains.json` in the data folder.

**True turndown.** For modulating burners, once a firing rate is entered, the matrix's Turndown column shows the true turndown on that job (required input ÷ the burner's minimum rate, e.g. a 500–5,000 MBH burner on a 2,000 MBH job is 4:1). The RFQ sheet shows it too and updates as the Required input box changes (it understands GPH, MBH, BTU/hr, kW and Boiler HP).

**Altitude Adjusted BTU.** On the matrix, Altitude is *Standard* by default; pick *High Altitude*, enter the site altitude (ft above sea level), and every burner's maximum firing rate is derated 4% per 2,000 ft (pro rata), in the table, charts, sweet-spot check and sorting; the table notes the catalog maximum, and the altitude carries onto new RFQs (whose sheet shows the catalog range plus the adjusted maximum).

**Gas train on the RFQ.** A gas burner's RFQ has a *Gas Train* dropdown with the trains ticked for it (Burners → Gas Trains), starting on its
standard one, with pipe size and voltage where they're entered; *No gas train* and *Other* are always offered. Once a required input is known, only trains whose min / max MBH cover it are listed (trains with no min / max always are); the same goes for the firing mode picked and the firing modes ticked for each train (none ticked = any). A standard train that doesn't cover it is left unselected, with a small warning triangle that says why on hover; it comes back if the rate changes to one it covers. It's required before the RFQ can be emailed. A gas burner with no trains
ticked gets a box to type in. The train picked is the one priced. (The old *Controls / Panel* box only shows on RFQs that have it filled in.)

**Gas Train Direction.** On a gas burner's RFQ, picking *Modulating* as the firing mode shows a required *Gas Train Direction* box (Left, the standard, or Right); it starts on Left and goes away (and is cleared) if another firing mode is picked. Which sides a gas burner's gas train can come from is set per burner (*Gas train direction* under Firing and use, or the bulk edit table); the RFQ offers only those. A panel becomes required on that RFQ and starts on PCL01 (the rep can pick another part, but not none), and the note says so. Both follow the voltage picked on the RFQ: choosing 120 VAC removes them, choosing 208–240 or 480 VAC (with no 120 VAC on site) brings them back. A burner without a Panel box on its own RFQ form gets the one the other burners use, on RFQs with a transformer only. If they continue, the RFQ sheet (and its PDF and copied text) carries a **Step-down transformer required** note
with the site power they selected. Nobody can edit or remove it; *Copy to new RFQ* carries it over.

**Oil-To-Gas Conversion Tool.** Pick 1 or 2 nozzles (each can be a different size) and the pump pressure; it works out the real
firing rate (sum of nozzles × √(psi ÷ 100), × 140 MBH per GPH) and lists every gas burner that covers it,
conversion burners tagged and first, each with Create RFQ. It can also set the matrix filters.
RFQs made from there note the oil nozzle being replaced.

**Email PDF.** The server turns the RFQ into a PDF (headless Chromium, built into the image) and emails it.
Fill in the SMTP variables on the container: `SMTP_HOST`, `SMTP_PORT` (465 SSL or 587 STARTTLS), `SMTP_USER`,
`SMTP_PASS`, optional `SMTP_FROM`. The default "Send to" address is set by an admin in **Admin → Settings** (falls back to the `RFQ_TO` variable when blank); reps can change it per RFQ.
For Gmail, turn on 2-step verification and create an **App Password**; use that as `SMTP_PASS`.
Replies go to the rep's email on the sheet; the rep can tick "Send me a copy".

RFQ numbers are `YYMMDD-NNMODEL`, where NN counts RFQs made that day across everyone (kept in `/data/rfq-seq.json`).

Optional: `COOKIE_SECURE=true` if you only open it over https, `TRUST_PROXY=true` behind Nginx Proxy
Manager / SWAG / a Cloudflare tunnel, `SESSION_HOURS` (default 12).

## Burner Parts Library (lab.burnerselection.com)

A separate page for the lab: static plates, air bands, shutters, air guides and any other category you add, each part with photos,
a part number, a description and the burners it fits. Pick a burner under *Fits Burner* to see every part that goes on it, by category.
Only **Lab Personnel** and **admins** can open it. On `lab.burnerselection.com`, Lab Personnel sign in with **just their username**; that sign-in opens the
parts library and nothing else, so the matrix, customers and lab requests still need the password (as does `/parts` on the main address). Admins
type their password. Admins add and remove lab accounts there with *Lab accounts* (or in Admin → Users). A Lab Personnel account can be made without a password if that person only uses the parts library. Anyone who can reach the
address and knows a lab username can change the library: to limit that, put the address behind Cloudflare Access or keep it on the local network.

*Air Tube Combinations* lists the ATC codes of each burner and the parts that make them up (BA = F6 head + 3384 static plate), one part per category, picked from
the parts labeled for that burner. *None* says the ATC doesn't have that part (shown as None in the table); a category that hasn't been filled in shows a dash. Heads have a **UL approved range** (min and max; tick *UL range* on a category to give its parts one): one for all burners, and a different one
for any burner where it isn't the same (F12: 1.25–2.25 on the SF, 1.10–2.00 on the AFG). A combination uses its head's range on that burner unless it's given its own. Oil burners are in GPH, gas in MBH. A part that's in a combination can't be deleted.
To find ATCs to try, pick a burner and type the *Desired Firing Rate*: only the combinations whose range covers it are listed.

*Copy* on an ATC starts a new one from it, for another code or another burner (parts that aren't labeled for that burner are left out, and it says which).

*Nozzles* finds the nozzle sizes that come closest to a firing rate at the pump pressure, or works out what a nozzle flows: stamped GPH × √(PSI ÷ 100).
The same suggestions show next to the ATCs to try and while logging a test.

*Range chart* on the Air Tube Combinations tab shows each ATC's range as a bar, one chart per burner, with the gaps in the burner's firing range and a line at the desired firing rate.

**Tests** is a spreadsheet on the page (`drawTests` and `SC`, the list of columns, in `html/parts.html`). Each reading is a row, and what's the same for the whole test (burner, ATC, nozzle, result, notes) is one tall cell.
- Type in a cell, or in a blank row at the bottom to start a test. Arrows, Tab, Enter, F2, Delete, Shift to select, Ctrl+C / X / V / Z / Y / D work like Excel, and rows can be pasted to and from Excel. *Download Excel* has the same columns in the same order.
- It saves as it's typed. A new row is saved once it has a burner and a reading, result or note; until then, and when the server can't be reached, it's kept on that device. Other people's changes show up within about 20 seconds, and two people can change different cells of the same test.
- **Cell rules** (admins, above the sheet) sets what each column takes: anything, only a list, only numbers in a range, or for ATC and Tested By only what's in the library or has an account. Burner, lab request, nozzles and result always come from their lists. What isn't allowed is refused, with the reason, whether it's typed, pasted or entered in the form; the server checks it too. Tests already logged keep what they have. Rules are in `/data/lab-rules.json`.
- Readings outside the limits are red but do save: CO has to be below 50 ppm, smoke no more than #1 (0 at full air), and the factory air setting 10.5–12.5% CO₂ (`LIM`).
- Under the sheet, for the selected test: the *operating window* (from the full air CO₂ to the trace of smoke CO₂) with smoke and CO charted against it, the suggested factory air setting (the middle of the part inside 10.5–12.5%), nozzles for the target rate, photos, and *Sign off*.
- *Sign off* locks a test: nobody can change it, only add notes. Only admins can delete a test. Tick 2 to 4 tests to *Compare* them.
- *Open as a form* is the same test as a form, with *Large buttons* and a number pad for a tablet. Phones get the form when logging a test. *Timer* counts down a warm-up or runs on/off cycles.

A test remembers the parts that were in the ATC that day. Picking a lab request fills in the appliance, burner, target rate and fuel that are blank. Customer names only show to people who signed in with a password.
Tests are in `/data/lab-tests.json` (`lib/labtests.js`).

**Schedule** lists the open lab requests by due date, technician, test stand or status. Opening one sets those, the ATCs to test (*Log test* on each, checked off as tests are logged) and its appliances.
**Appliances** lists what's in the lab, what hasn't arrived and what has left, with the location and whether it's returned or scrapped. Both are in `/data/lab-jobs.json` (`lib/labjobs.js`).

**History** lists every change to the parts, ranges, ATCs and categories, with who made it, and puts any of them back (a whole Excel import counts as one). It's in
`/data/parts-history.jsonl`. An undo that would break something, like an ATC whose part is gone, is refused and says why.

**Missing Info** lists heads with no UL range, ATCs with empty categories (*Set the rest to None* fills them) or no range, and parts with no burner, part number or photo.

**Import from Excel** downloads the whole library as a spreadsheet (a Parts sheet and an ATCs sheet) and reads it back in. It shows what would change first. Blank cells
never erase anything, rows left out aren't deleted, and rows with a problem are listed and skipped (`lib/partsxl.js`).

It runs in this same container, on the same port. The server shows the parts library to any address that starts with `lab.` and the matrix
to every other address, so the only setup is to point the new address at the container:

- **Cloudflare Tunnel:** add a public hostname, subdomain `lab`, domain `burnerselection.com`, with the same service (`http://SERVER:8088`) as the main one.
- **Nginx Proxy Manager / SWAG:** add a DNS record for `lab` and a proxy host for `lab.burnerselection.com` to the same IP and port, with its own SSL
  certificate. The proxy has to pass on the address that was typed (the `Host` header); both do by default.

Until then, or on the local network, it's at `/parts` on the main address (also in the account menu as *Parts library*). Each address keeps its own sign-in.

Parts are in `/data/parts.json` and their photos in `/data/part-images/`; both are in the nightly backup. Renaming a burner in the matrix
renames it on its parts too. (`lib/parts.js`, `html/parts.html`)

## 3. Editing burners

Use `/admin`. Saves go live immediately; there is no rebuild. Every save is logged under
**History** with who made it, and any burner change can be undone.

**Roles:** *Editors* change burners. *Admins* also add/remove people and reset passwords.
Logins are rate-limited (8 wrong tries per 15 minutes per address).

### Where the data lives

| In `/data` | What |
|---|---|
| `burners.json` | The live burner list |
| `photos/` | Photos uploaded in admin |
| `history/` | One file per change (last 200 kept), used for undo |
| `users.json` | Usernames, roles and hashed passwords |
| `.secret` | Key that signs sign-in cookies (delete it to sign everyone out) |

`html/burners.json` in this repo is only the **starting list** copied into `/data` the first time
the container runs. To keep the repo in step, use **Download burners.json** in admin and commit it.
To throw away the live list and start again from the repo copy, stop the container, delete
`/data/burners.json`, and start it.

**Backups:** the Appdata Backup plugin covers `/mnt/user/appdata/burner-matrix`, or copy the folder.

### Field reference

| Field | What to put |
|---|---|
| `name`, `brand` | Model and brand. New brands appear in the brand filter automatically. |
| `fuel` | `"oil"` or `"gas"` |
| `min`, `max` | Firing range: **GPH** for oil, **MBH** for gas |
| `power` | Any of `"12 VDC"`, `"24 VDC"`, `"120 VAC"`, `"240 VAC"`, `"220 VAC 50 Hz"`, `"208 VAC 3P"`, `"480 VAC 3P"`, `"no power"` |
| `powerStd` | Optional. Which `power` value is standard; shown as a **Std** tag |
| `modes` | Any of `"on/off"`, `"on/off-lfs"` (On/Off with low fire start), `"low-high-low"`, `"modulating"` |
| `dims` | `[height, width, length]` in inches (stored in that order; shown everywhere as L × W × H), or `"spec sheet"`, or `"not published"` |
| `applications` | Any of `"residential"`, `"light commercial"`, `"commercial/industrial"`, `"pressure washers/road equipment"`, `"oil-to-gas conversion"`, `"ovens/process"` |
| `notes` | Short selling note |
| `link` | `https://` product page |
| `image` | Optional. `https://` photo, or `photos/<file>` |
| `minChamber` | Optional. Minimum combustion chamber size at max firing rate, `[length, width, height]` in inches (all three). The matrix's *Combustion chamber size* filter shows a burner when the appliance's chamber is at least this in each direction. (Older `flameLength` / `flameWidth` were removed at start-up.) |
| `turndown` | Optional. Modulation turndown as a number, e.g. `8` for 8:1. On/off-only burners count as 1:1 |
| `overfire` | Optional. Max overfire (combustion chamber) pressure the burner handles, inches WC |
| `airTubes` | Optional. Air tube lengths you can order, in inches (decimals OK), e.g. `["6", "7.5", "9"]`. Picked in admin from a dropdown of every length used on any burner, or added there. The RFQ's Air Tube Length becomes a dropdown of these plus “Other (see notes)” |
| `airTubeStd` | Optional. The standard length, one of `airTubes`. Marked “(std)” and preselected on the RFQ |
| `valveRule` | Optional. `false` = an RFQ above 3 GPH doesn't need an external valve on this burner (admin checkbox *External valve required above 3 GPH*, on by default for every oil burner). Above 3 GPH the RFQ sets External valve to With, doesn't offer Without, and can't be emailed without it |
| `stepDown` | Optional. `true` = show the step-down transformer warning for this burner (admin checkbox *Step-down transformer warning*) |
| `hz50` | Optional. `["120 VAC"]` when its 120 VAC supply also comes in 50 Hz (it must be in `power`). Older saves with `true` are converted at start-up |
| `approvals` | Optional. Any of `"UL Listed"`, `"UL Recognized"`, `"CSA"`, `"Mass Code Approved"`; `[]` = none of them; left out = not entered yet |
| `biofuel` | Optional. Fuel ratings, comma-separated, picked in admin from `#2`, `B20`, `B100`, `R100` (e.g. `"B20, B100, R100"`; every oil burner has B20) |

The rules live in `html/schema.js`, shared by the admin screen, the server and the build check.

## Photos

Wayne and Comet photos load from their websites. Beckett's site blocks other sites from showing its
images, so Beckett photos ship in `html/photos/`. Photos uploaded in admin are stored in `/data/photos`.

## Run without Unraid

```bash
docker build -t burner-matrix .
docker run -d --name burner-matrix -p 8088:8080 -v "$PWD/data:/data" \
  -e ADMIN_USER=trevor -e ADMIN_PASSWORD='change-me-now' burner-matrix
```

Or without Docker (Node 20+): `DATA_DIR=./data ADMIN_USER=trevor ADMIN_PASSWORD=... node server.js`

## Security notes

- The public page has no sign-in. To reach it from outside the office, put it behind a VPN
  (Tailscale/WireGuard) or a reverse proxy rather than opening the port.
- Sign-in cookies are HttpOnly and SameSite=Lax (so links from email open signed in); every change also needs a custom request header.
- Passwords are stored as scrypt hashes. Changing or resetting a password signs that person out everywhere.

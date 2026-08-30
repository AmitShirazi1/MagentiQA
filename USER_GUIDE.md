# MagentiQA - User Guide

Welcome to **MagentiQA**, a verification (test) management platform built around
ISO 13485 / FDA design-control workflows. This guide walks you through the app
from your first login to producing an audit-ready, electronically-signed report -
no prior knowledge assumed.

Prefer to watch first? The [5-minute demo](README.md#demo) runs through the whole
flow end to end, and each section below covers the same ground in detail.

If you are setting the server up rather than using it, start with the
[README](README.md); this guide is about *using* the running application.

---

## Table of contents

1. [Key ideas in one minute](#1-key-ideas-in-one-minute)
2. [Logging in](#2-logging-in)
3. [Getting around](#3-getting-around-the-sidebar)
4. [Dashboard](#4-dashboard)
5. [Projects & Versions](#5-projects--versions)
6. [The Verifications library](#6-the-verifications-library)
7. [Comparing](#7-comparing)
8. [Setup Trackers](#8-setup-trackers)
9. [Importing verifications](#9-importing-verifications)
10. [Google Drive sync](#10-google-drive-sync-optional)
11. [Running a verification (executions & e-signatures)](#11-running-a-verification)
12. [Evidence](#12-evidence)
13. [Approvals](#13-approvals)
14. [Reports & exports](#14-reports--exports)
15. [Verifications Archive](#15-verifications-archive)
16. [Audit trail](#16-audit-trail)
17. [Admin: users & roles](#17-admin-users--roles)
18. [Backups & restore](#18-backups--restore)
19. [CI/CD integration](#19-cicd-integration)
20. [Tips & FAQ](#20-tips--faq)

---

## 1. Key ideas in one minute

MagentiQA organises work in a simple hierarchy:

```
Project  →  Version  →  Verification (in that version)  →  Execution  →  Signature
                                                              └→ Evidence
```

- A **Project** is a product you verify (e.g. "Main Product").
- A **Version** is a release of that product (e.g. `v1.0.0`). A new version
  automatically inherits the previous version's list of verifications, reset to
  *Not Started*.
- A **Verification** (also called a test definition) is a reusable procedure with
  steps. It gets an auto ID like `VT-0001`. It lives in your **Verifications
  library** and can be linked to many versions.
- An **Execution** is one actual run of a verification against a version - you
  mark each step pass/fail, attach evidence, and **electronically sign** it.
- An **Approval** is an authority's **version-level sign-off** certifying the
  whole version's verification report.
- Every meaningful action is written to an immutable **Audit Trail**.

> **Two kinds of verification:** *Standard* (just steps) and *Setup-tracked*
> (also carries a table of "setups" - the different conditions/configurations the
> test must be run under, e.g. hardware combinations). See
> [Setup Trackers](#8-setup-trackers).

---

## 2. Logging in

Open **http://magentiqa.local** in your browser - that's the whole address, no IP
and no port number. (On the PC that hosts the app you can also use
**http://localhost:3000** when running it directly with `npm start`.)

> If the name doesn't open, type the full `http://magentiqa.local` rather than just
> `magentiqa.local` - some browsers treat the bare name as a search. Should it
> still fail, your PC may be on a different network segment than the host; ask
> your administrator for its IP address, which always works.

- Accounts are created by an administrator - there is no public sign-up. The
  initial admin logs in with the seeded account `sysadmin` / `admin123` (change
  this password in a real deployment, via the account menu → **Change password**).
- To add yourself, ask an admin to **invite** you. You'll receive a one-time link;
  open it, set a password (at least 8 characters), and you're signed straight in.
  If the link says the invitation is invalid or has expired, you land on the normal
  sign-in screen - ask your admin for a fresh one. See
  [Users & roles](#17-admin-users--roles).
- Forgot your password? An admin can reset it for you.

Your login persists across server restarts, and the browser **Back/Forward**
buttons work throughout the app. If your session ever expires mid-use, the app
returns you to the login screen with a note - sign back in and continue. You can
change your own password any time from the account menu (top-right) →
**Change password**. Repeated failed login attempts are throttled for a few
minutes - that's deliberate protection, just wait and retry.

---

## 3. Getting around (the sidebar)

The left sidebar is your main navigation:

| Item | What it's for |
|------|---------------|
| **Dashboard** | Status overview for a chosen version |
| **Projects** | Create/open projects and their versions |
| **Verifications** | The library of all test definitions |
| **Compare** | Two verifications, or two versions, side by side with their differences highlighted - editable from the same screen |
| **Setup Trackers** | Verifications that track multiple setups/conditions |
| **Import** | Bring in verifications from files or Google Drive |
| **Approvals** | Review and approve/reject verification results |
| **Audit Trail** | The immutable history of every action |
| **Verifications Archive** | Permanent history of every PDF report generated or sent to Drive |
| **Admin** | Users, data export, integrations, **backups** (administrators only - hidden for other roles) |

**Collapsing the sidebar.** The panel icon next to the logo collapses the sidebar
to a narrow strip of icons, giving pages more room; click it again to bring the
labels back. Hover an icon while collapsed to see its name. Your choice is
remembered on this device. On narrow windows the sidebar stays collapsed
automatically and the icon is hidden.

The **top bar** runs across the full width of the window, above the sidebar, and
is the same on every page. On the left it holds the MagentiQA logo - click it from
anywhere to return to the Dashboard - and the collapse icon; alongside them are
three tools:

- **Global search** - press **/** or **Ctrl+K** (**⌘K** on a Mac) anywhere, or
  click the search box, to search pages and verifications by title or ID. Use
  **↑**/**↓** to move through the results and **Enter** to open the highlighted
  one; picking a verification jumps to the library filtered to it, and **Esc**
  clears the box. Open the empty box and it offers **Recent** - the verifications
  you last opened on this device - so you can get back into work in one keystroke.
- **Notifications bell** - shows pending approvals for the roles that can resolve
  them (admins and approvers).
- **Theme toggle** - switch between light and dark; also available in the
  account menu. Your choice is remembered on this device.

**Keyboard shortcuts.** Press **?** for the full list (also in the account menu →
**Keyboard shortcuts**). Beyond the search keys above: **Esc** closes a dialog,
popover or the search results; inside a dialog **Enter** confirms its main action
and **Tab** cycles through its fields; the steps and setups editors add their own
keys (see [the library](#6-the-verifications-library) and
[Setup Trackers](#8-setup-trackers)).

**Links to a view.** The address bar always describes what you are looking at,
including the filters and sorting you applied. Reload, bookmark it, or paste it to
a colleague and they see the same list. The browser's **Back** and **Forward**
buttons move between pages, and editing the address by hand navigates too.

**Open anything in a second tab.** Everything that points at another page is a real
link - the sidebar and the logo, global search results, the notifications bell, the
account menu's **Admin & settings**, project and version cards, the version chips in
any list, **Execute**, the audit trail's context chips, **Compare in detail**. So
**Ctrl-click** (**⌘-click**), middle-click or *Open link in new tab* opens it
**beside** what you are doing rather than replacing it, and right-click offers *Copy
link address*. A plain click goes there in this tab exactly as before, asking first
if that would lose unsaved work. Cards and table rows are not links (they hold their
own buttons), but Ctrl-click and middle-click open those in a new tab too.

Two things follow. A tab you open shows what is **saved**, so press Save first if you
want your changes to be in it - until then they live only in the tab you typed them
in. And a control that acts on the screen in front of you stays a button: **Save**,
the filters, the dialogs, and the **Back** and breadcrumb links, whose whole purpose
is to leave a place rather than to point at one.

---

## 4. Dashboard

The Dashboard is your **command center** for one version - built around what to
do next, not just statistics. It greets you by name and notes how much has
changed since your last visit. Pick the **project** and then the **version** from
the two selectors at the top; the tag beside them (e.g. **Draft**, **In
Verification**, **Verified**, **Released**) is that version's *workflow status*,
set from the version's detail page. The Dashboard **remembers your last project
and version** on this device - switch tabs and come back, or restart the app, and
it reopens right where you left off.

**Continue where you left off** leads the page - a work queue grouped by what to
act on:

- Verifications **in progress**, with a **Resume** button and (for setup-tracked
  runs) how many setups are done.
- **Investigate failures** - failed verifications, with **Review** and
  **Re-execute** actions.
- **Unblock** - blocked verifications, with an **Open** button.
- **Pending approvals** - items awaiting sign-off, linking to the Approvals page.
- **Jump back in** - verifications you recently opened on this device.

If nothing needs action, the queue shows an "all caught up" message.

**Release readiness** sits alongside it: a prominent blue **Coverage** percentage
above a progress bar, then a checklist of **Passed / Failed / Blocked**, topped by
an overall verdict (**Ready for release**, **In progress**, or **At risk**).

These progress figures are **unit-based** - each setup of a setup-tracked
verification is counted on its own ("setup-verification couples"), so its setups
split across passed / failed / blocked rather than collapsing into one *Partial*.
**Coverage** is the share of units with a terminal verdict (**Passed + Failed +
N/A**), and the bar shows the status split. (In the unit-based readiness
figures, *Partial* survives only as a setup-tracked verification's rolled-up
badge, since every setup is bucketed on its own.)

The **Verifications** table lists the version's tests with **attention items
first** (failed, blocked, in progress, and items pending approval before
completed work). Above it, a compact metric strip doubles as **filters**: click
**Failed**, **In Progress**, etc. to narrow the list, click again or **All** to
clear. Unlike the readiness figures, this strip counts whole
**verifications** (so it includes a **Partial** chip for setup-tracked
verifications with mixed results, and an **N/A** chip when any exist). Each row
has inline **Execute** and **View** buttons after the title; use **Open in
version view** to see the full grouped list with the same filter applied.
**Recent Activity** closes the page.

---

## 5. Projects & Versions

**Create a project:** Projects page → **New Project**. Give it a name and a
**type** (`US Software`, `EU Software`, `Image Version`, or `Internal Tool`).

**Rename a project:** click the pencil icon on a project card → **Edit Project**,
change its **name** (also description and Git repo), and **Save Changes**.

**Open a project** to see its versions. **New Version** creates a release; the new
version copies the previous version's verification list (all reset to *Not
Started*) and its **Default Setup** text, so you don't re-link everything or
re-type the standard setup each release.

Each version card has an **edit** (pencil) button to rename the version, change
its status and edit its default setup, and - for ADMINs - a **delete** button that
removes the version and all of its verification runs (this cascade can't be
undone). The same edits are available from the version page via **Edit version**.

The version page opens with a row of status cards - **Total, Not Started, In
Progress, Blocked, Failed, Passed**, plus an **N/A** card whenever any unit was
signed *Not Applicable* - each marked by a coloured left accent (green passed,
red failed, blue in progress, grey not started). These count **execution
units**: a standard verification is one unit, and **each setup of a setup-tracked
verification is counted on its own**, so the totals here match the **Execution
Progress** bar below them exactly. (There is no *Partial* card - a setup that
resolves partially doesn't exist; each setup is individually passed/failed/etc.
*Partial* lives on only as a setup-tracked verification's rolled-up row badge.)
The cards are also **filters**: click one to show only the matching units, and
click it again (or **Total**) to clear. Following **Open in version view** from
the dashboard's *Partial* filter (which has no card here) still works: it shows
just the partially-passed verifications, each expanded to reveal its mixed
setups, with a small note naming the filter and a link to clear it. The
Execution Progress bar stacks the
statuses into one segmented chart, with a small *“% complete · % passed · %
failed”* label at its left edge (hover any segment for its count).

The **Verifications** list groups tests by their first tag (an untagged
verification falls under **general**); inside each group they follow the full tag
hierarchy then title - the ones with no further tag first, then each secondary
category in turn, alphabetically by title within each. Every row is **colour-coded
by its status** - a
status-coloured left rail and a faint matching tint (green passed, red failed,
dark-red blocked, blue in progress, amber partial), while *Not Started* rows stay
plain - so a version's health reads at a glance without scanning the Status
column. A standard verification is a single row; a **setup-tracked** one is an
**expandable parent** - click its chevron to reveal a nested sub-row per setup,
each colour-coded the same way and showing that setup's own status (draft-aware),
who ran it, when, and an **Execute** button that jumps straight to that setup.
Filtering by a status auto-expands the setup-tracked verifications that contain a
matching setup and shows just those setups, so clicking **Blocked** takes you
right to the blocked ones.

A tag category whose verifications are **all finished** (every one Passed, Failed
or Partially Passed - nothing still Not Started, In Progress or Blocked)
**collapses on its own** and its header takes the colour of the outcome: green
when all passed, red when all failed, amber for a mix or any partial result. So
the done sections fold away coloured while the ones still needing attention stay
open - expand any of them again with a click.

The last column, **Execution time**, is a diagnostic readout of how long *this
verification took in this version* (the actual time, not an average across
versions): blank before it's started, the time the execution screen has been open
so far while a run is in progress, and the total time up to signing once it's
complete. For setup-tracked verifications this is filled on the individual **setup
sub-rows** only - the collapsed parent row leaves it blank.

A setup-tracked verification's own badge **summarises its setups**: **Blocked** if
any setup has a blocked step, otherwise **In Progress** if any setup is under way
or only some are done, otherwise the rolled-up verdict (**Passed** when every
setup passed or was signed N/A, **N/A** when every setup was signed N/A,
**Failed** when none passed, **Partial** when they finished with mixed pass/fail
results, **Not Started** until a setup is touched). So a verification never reads
"Not Started" once any of its setups is in progress or blocked - and once the
last setup is signed it leaves **In Progress** for its verdict.

A setup-tracked verification **with no setups defined yet** shows a clear warning
row with an **Add setups** button instead of an Execute button - there is nothing
to execute until its setups exist.

**In Progress** and **Blocked** reflect work that's under way but not yet signed:
a unit counts as **In Progress** as soon as someone records a step in an unsigned
run of it, and as **Blocked** if any recorded step is marked *Blocked* (a blocker
outranks in-progress work). Because these come from the shared draft (see
[Running a verification](#11-running-a-verification)), anyone viewing the version
sees them, and they clear the moment that run is signed to a final verdict.

A collapsible **Default Setup** panel sits at the top of the page. This is the
standard test environment and technician-screen configuration that applies to
every verification in the version unless a specific test states otherwise, and is
edited via **Edit version** (see below). On the report's opening page it appears
beneath a fixed introductory paragraph that is present in every report.

When editing the text you can add headings the way you would in Markdown: start a
line with `#` for a top-level heading, `##` for a sub-heading, and so on (up to
`######`). The headings are rendered - larger and bold - both in this panel and in
the report's setup page, so you can structure a longer setup into labelled
sections. Every other line is shown exactly as typed.

From a version you can also:
- **Add verifications** to the version (from the library). The button is absent on a
  frozen version - see below.
- **Download the PDF report**, **export the report to Drive**, or **export blank
  templates to Drive** - three separate buttons (see [Reports & exports](#14-reports--exports)).
- **Execute** a verification - the button's label tracks its status: **Execute**
  when it hasn't started, **Continue** while it's in progress or blocked, and
  **Re-execute** once it has a finished result. (Click the verification's title at
  any time to view its full content and last results.)
- **Reset** a verification to *Not Started* (the reset icon, shown once it has been
  run): permanently deletes its executions, signatures and uploaded evidence **in
  this version**, returning it to a clean slate. The library definition and other
  versions are untouched.
- **Unlink** a verification from the version (the unlink icon on its row): it's
  removed from this version, along with its runs here, but stays in the library and
  in other versions.

  Both actions destroy signed results, so both are recorded in the audit trail with
  who did it and when.
- **Edit version** - rename the version, set its workflow status, and edit the
  **Default Setup** text. (Renaming a version also renames its PDF report file,
  which is named after the project and version.) To change those alongside a second
  version, and see what the two contain differently, use
  [Compare versions](#72-comparing-two-versions) instead.

### Frozen versions

A version's workflow status decides whether its **scope** - which verifications it
covers - can still change. **Draft** and **In Verification** versions are open.
Once a version is **Verified**, **Released** or **Obsolete** it is a closed record,
and MagentiQA stops anything being *added* to it:

- The version page has no **Add Test** button.
- The version isn't offered as a link *target* anywhere: the **Link to version**
  picker on New and Duplicate, the **Linked versions** rows on Edit, the bulk
  **Add to version** action, and the import pages all leave it out, and a project
  whose every version is closed drops out of those pickers entirely. A link that
  already points at a closed version still shows in the Edit rows, marked
  *(Released - closed)*, so it remains visible and removable.
- An import can't target it either; it is refused with an explanation.

The reason is traceability: the report that was approved lists exactly the
verifications the version had at sign-off, so a version that quietly grew a
verification afterwards would no longer match its own approved report - or the
copy kept in the [Verifications Archive](#15-verifications-archive).

**Removing** is still allowed: **Unlink** and **Delete** work on a frozen version,
because that is the only way to undo a link that landed in the wrong version. And
editing a verification's steps never resets a frozen version's signed results (see
[the library](#6-the-verifications-library)). If a closed version genuinely needs
more verifications, either put it back to **In Verification** via **Edit version**,
or create a new version - the new one inherits the whole list.

Deleting a project (ADMIN only) cascades to its versions and their executions -
this is logged in the audit trail. Make a [backup](#18-backups--restore) first if
in doubt.

---

## 6. The Verifications library

The **Verifications** page is your reusable catalogue of test definitions,
listed by their full tag hierarchy then alphabetically by title (untagged ones
last), with every column sortable and filterable (see *Sort/Filter by any column*
below). Each definition has:

- An auto **Test ID** (`VT-0001`, `VT-0002`, …) that never changes - this, and
  nothing else, is what identifies the verification.
- Title, tags, description, preconditions, configuration, files, notes.
- An ordered list of **steps** (action + expected result). When creating or
  editing a verification, the step editor is built for the keyboard: the action
  and expected-result boxes grow to fit and wrap long text (nothing is
  truncated), **Enter** inserts a new step right below the current one, and the
  **arrow keys** move between boxes - left/right move through the text and cross
  into the next/previous box once the cursor reaches its end (or start), and
  up/down move line by line within a wrapped box, then jump to the same box in the
  step above or below from the first (or last) line. Drag a step by its grip
  handle (⠿, on the left) to
  reorder it; the step numbers renumber automatically. (Use **Shift+Enter** for a
  line break within a box.)
- A **type**: *Standard* or *Setup-tracked*.

Click a verification to **View** its full content, or use the row's **Edit**,
**Duplicate** and **Delete** buttons. **Duplicate** opens the same form as **New
Verification** but pre-filled with everything from the original (title, tags,
steps, setups, and the rest) - change whatever you like (usually the name) and
create it as a brand-new definition with its own ID. A duplicate copies the
*content* only, never any result: for a setup-tracked verification the setups come
across with their details but with an empty **Status** and **Tester Name**, because
the copy hasn't been performed anywhere yet. You can also create verifications from
scratch, or [import](#9-importing-verifications) them in bulk. Once a copy and its
original have drifted apart, [Compare](#71-comparing-two-verifications) shows you
exactly where.

Two columns show where each definition is actually used. **Project** is the single
project it belongs to, and **Versions** lists that project's versions it's linked
to, one clickable chip each - click a chip to jump straight to that version. A
definition usually sits in several versions of the same project (a new version
inherits the previous one's list), so only the newest few get a chip and the rest
collapse into a **+N** pill; hover it to see the remaining version names. A dash in
both columns means the definition is in the library but isn't linked anywhere yet.

A verification belongs to **one project** - it can be linked to as many of that
project's versions as you like, but never to a version of a second project. The
project is decided by the first version you link it to. You can still re-point it
later, from the **Linked versions** section of the **Edit** form (below) or with
**Remove from version**, but because a verification can't straddle two projects,
moving it to another one drops every link it has to the old project - and
unlinking discards that link's recorded runs. When you want the same content in
two projects at once, don't move it: hit **Duplicate**. The copy is a separate
verification with its own Test ID and **no links at all**, so you're free to link
it wherever you like, and the original keeps its history where it is.

**Sort by any column.** Click a column heading to sort by it: first click
ascending, second descending, third back to the default tag-hierarchy order. The
arrow in the heading shows which way it's going.

**Filter by any column.** The row of small boxes under the headings filters each
column on its own, and they combine:

| Column | How it filters |
|--------|----------------|
| **Test ID** | any part of the ID |
| **Title** | any part of the title *or* description |
| **Type** | *Standard* or *Setup-tracked* |
| **Tags** | one tag from those in use |
| **Project** | the project the definition belongs to |
| **Versions** | a single version, grouped by project - so you can see exactly what a version contains without leaving the library |
| **Steps** | a count: `5`, or a comparison like `>3` / `<=10` |

Above the table, the **Search verifications** box still matches ID, title and
description together, and **All paths** narrows to a tag path. The subtitle counts
what you're looking at (*"12 of 218 verification definitions"*), and a **Clear
filters** button appears whenever anything is active. Filtering is instant - no
reloading - and your sort stays put while you type. If nothing matches, the filter
boxes stay on screen so you can widen the search again.

The whole view lives in the address bar, so a filtered, sorted list can be
bookmarked or shared as a link, and it survives editing or deleting a
verification.

The **New Verification** (and **Duplicate**) form ends with an optional **Link to
version** section: pick a **Project** and then one of its **Versions** - the same
cascading choice as on the dashboard - to add the verification to that version the
moment it's created, which is also what decides its project. Leave it on *"Don't
link to a version"* to just save it to the library and link it later.

The **Edit** form ends with **Linked versions**, which shows where the
verification actually lives: **one row per link**, each with the project and
version it points at already selected. From there you can

- **switch a link** - change the row's **Version** to move the verification to a
  different version of the same project;
- **move the verification to another project** - change the row's **Project**.
  Since a verification can only be in one project, the rows for the old project
  disappear as soon as you do, and you pick a version in the new project;
- **unlink** - remove the row with the trash button;
- **add a link** - **Add version** appends a row, already in the project the
  verification belongs to.

Nothing is applied until you hit **Save Changes**. While you edit, a warning under
the rows names every version the save would unlink from, and saving asks you to
confirm before it does - unlinking deletes everything recorded against that link
(its executions, signatures and evidence), and that can't be undone. Adding a link
never destroys anything and isn't confirmed.

**Cancelling that confirmation cancels the link changes only.** Everything else you
edited - title, steps, setups, the lot - is still saved, and the versions stay
exactly as they were; the toast says *"version links left unchanged"* so you know
which half went through. Backing out of an unlink therefore never costs you your
typed work. Note that a switch is one move, so declining it keeps both halves: the
verification stays where it was rather than ending up linked to the old *and* the
new version.

The pickers only offer versions that are still **open** (Draft or In Verification).
A version that has been Verified, Released or made Obsolete is a closed record, so
nothing can be added to it - see [Frozen versions](#frozen-versions). An existing
link to such a version is still listed, marked *(Released - closed)*, so you can
see it and remove it if it landed in the wrong place.

Because the Test ID is the identity, two verifications may share a title, a set of
tags, or both - creating one needs nothing but a title. **Duplicate** therefore
always gives you a genuinely separate verification with its own Test ID, even if
you change nothing on the form. If the version you're linking to *already* has a
verification with that name, MagentiQA points out the clash (naming both Test IDs)
and lets you confirm or rename: two identically named verifications in one version
read ambiguously in the version view and in the report, and a later re-import of a
file with that title can no longer tell which one it belongs to - it would create a
third verification instead of updating one.

Editing a definition updates it everywhere it's used. Because a change to the
**steps or expected results** can invalidate runs already signed off, saving such
an edit **automatically resets
that verification to Not Started** in every version that is still open (Draft or
In Verification), clearing its executions there so it must be re-run; editing a
single **setup's** details resets only that setup.
[Frozen versions](#frozen-versions) are never touched - their signed results stand
exactly as they were. Editing only the title, tags, description, configuration,
files, preconditions or notes never resets anything.

**Bulk actions** - tick the checkbox on any rows (or the header checkbox to
select all) and a toolbar appears: **Compare** (exactly two rows - see
[Comparing two verifications](#71-comparing-two-verifications)), **Add to version**
or **Remove from version**, or **Delete** the selected definitions. The version
picker only offers versions of the project the selection already belongs to; if the
selection spans two projects it says so and asks you to narrow it (the **Project**
column filter makes that easy). A selection of verifications that aren't linked
anywhere yet can go to any version. Filtering or searching clears the selection.

---

## 7. Comparing

**Compare** in the sidebar works at two levels, and offers both as soon as you
open it:

- **Compare verifications** - two definitions side by side, for the near-duplicates
  the catalogue accumulates through **Duplicate** and re-import.
- **Compare versions** - two versions side by side, for seeing how a version's
  scope has drifted from the one it was inherited from. The two may belong to
  different projects.

Either pair lives in the address bar, so any comparison can be bookmarked or
shared. Both screens read the same way, use the same marks, and write nothing
until you press **Save**.

### 7.1 Comparing two verifications

**Opening it.** Three ways, whichever suits where you are:

- **Verifications library → tick exactly two rows → Compare** in the toolbar. The
  button explains itself if you have one row ticked or three.
- **The ⇄ button on any row** ("Compare with…"), which asks for the second one.
- **Compare in the sidebar**, then the *Compare verifications* picker.

**Reading it.** Fields, steps and setups are lined up in one grid: whatever is on
row 3 of the left is opposite its counterpart on the right, so the two sides never
drift apart as you scroll. A coloured bar and a symbol mark each row:

| Mark | Meaning |
|------|---------|
| `=` | Identical on both sides |
| `≈` | Present on both, but different - the words that differ are highlighted inside the boxes |
| `+` | Only on the right |
| `−` | Only on the left |
| `↕` | Same content, different position (a step that moved) |

Steps and setups are matched by **content, not by position**, so inserting a step
near the top shows as one addition rather than making everything below it look
changed. If a heavily rewritten verification produces confusing matches, tick
**Ignore moves** to treat a reordered step as a plain removal plus addition.

Three aids make a long comparison manageable: **Differences only** hides every
identical row, the **↑ ↓** buttons (or **Alt+↑ / Alt+↓**) jump between differences
with a running count, and **Swap** flips the two sides.

**Setups.** When both verifications track setups, their trackers are interleaved
into a single table - each column shows the left value next to the right one.
Columns only one side has are labelled *"only on VT-…"* and hatched out on the
other; **Test ID**, **Status** and **Tester Name** are matched by their role, so a
tracker calling its column *Tester* still lines up with one calling it *Tester
Name*. Setup rows are matched on their **Test ID**. If one verification is standard
and the other setup-tracked, the screen says so and offers to convert the standard
one.

**Editing and copying across.** Every field, step and setup cell is editable on
both sides, exactly as in the Edit form - including adding, removing and dragging
steps to reorder (within one side). Next to each difference are **→** and **←**
buttons that copy that value to the other side, so harmonising two verifications is
a click per difference rather than retyping. Copying a setup row brings its
details across but never its **Status** or **Tester Name** - those record a run that
happened on one side only.

**Saving.** Nothing is written until you press **Save** on that side (or **Save
both**); a dot next to a Test ID marks unsaved changes, and leaving the page asks
before discarding them. The same rules as the library apply - saving changed steps
resets that verification to Not Started in every open version - but here you are
told what it will cost *before* it happens: the confirmation names the exact
versions whose runs will be deleted, and notes that frozen ones keep their signed
results. It also warns if a setup's **Test ID** is about to disappear, because runs
recorded against that ID stop counting toward coverage. Editing only a title or
some notes triggers no reset at all.

### 7.2 Comparing two versions

A new version inherits its predecessor's whole verification list, and then the two
drift apart. This screen shows exactly how. Pick two versions from the *Compare
versions* picker (grouped by project, and frozen versions are included - a
Released version is usually the interesting one to compare against).

**The Version section** lines up what the version itself owns: its **project**
(read-only - a version cannot change project), its **name**, its **status** and its
**Default setup**, with the differing words highlighted. Each side's heading links
to its project and to the version's own page, and says how many verifications it
holds.

This screen is where opening a link in a
[second tab](#3-getting-around-the-sidebar) earns its keep: the project and version
names in each heading, and **Compare in detail** on a row, all open beside the
comparison instead of replacing it - staged changes and all - so you can go and check
something without giving up the diff you are reading.

**The Verifications section** puts one row per verification, matched between the
two sides. Matching works down from the most certain evidence to the least:

1. **The same record.** Two versions of one project link the very same
   verification, and those always line up - whatever it is called.
2. **The same title.** This is what lets two *different* projects running the same
   plan be compared at all: VT-0173 "Full Movie - Test 1" here and VT-0216 "Full
   Movie - Test 1" there are one verification with two Test IDs, and they are put
   side by side. Capitalisation, spacing and punctuation don't matter.
3. **A close enough match.** A verification that was **renamed** still finds its
   counterpart: titles are compared word by word, weighted so that the word which
   tells this verification apart from its neighbours counts for more than the word
   every title in your suite shares, and the tags, source document, type and step
   text are then weighed as corroboration. Such a row is labelled with a **≈ match
   percentage**, because it is the one kind of pairing the screen *judged* rather
   than knew - worth a glance before you edit either side.

Where two candidates are an equally good match, the screen deliberately pairs
neither and shows them as one addition and one removal - a wrong pairing is more
misleading than a missing one. Verifications that differ only by a number in the
title - "Full Movie - Test 1" and "Full Movie - Test 2" - are likewise kept apart.

Order never plays a part. A version's list is a set, and the two versions number
their verifications independently, so nothing is ever reported as merely "moved"
and nothing is missed for being in a different place on the two sides.

**When the matching is wrong, correct it.** Steps 2 and 3 above are inferences, and
after a year of drift they will sometimes miss - so you can overrule them, in both
directions:

- **Not a pair** (on any paired row except a shared definition) splits the row in
  two. Both halves are then marked *Separated by you*, with an **Undo** beside them.
- **Pair with…** (on any one-sided row) opens a picker of the other version's
  still-unpaired verifications, **closest first**, each with the same match
  percentage the matcher would have used. Filter by ID, title or tag; press Enter to
  take the top hit. Verifications the matcher saw no resemblance to are listed too,
  in a second group - you may well know that "Start Session" became "Open demo
  session" when nothing in the text says so.
- A row you joined this way is marked **Paired by you** rather than given a
  percentage, because it is your statement and not a guess, and it carries its own
  **Undo**. It behaves like any other pair from then on: copy titles and tags
  across, or open **Compare in detail**.
- The toolbar counts the pairings you have set and offers **Undo all**.

Two things this deliberately does *not* do. It never touches either version -
pairing is only about what is shown beside what, so it needs no Save, is absent
from the change count, and never asks before you leave. And it cannot split a
**shared definition**: where both versions link the very same record there is
nothing to disagree with, so those rows carry no such button.

Your corrections last as long as you stay on the screen, and survive a Save. They
are not part of the address bar, so a link you share carries the automatic matching
rather than your adjustments.

Each row shows the verification's **Test ID**, its result **in that version**
(read-only - it is derived from signed runs, and two versions differing in results
is normal, so it never counts as a difference), its **title**, **tags** and
**type**, and the other versions it appears in.

**Seeing the whole verification.** The **▸** arrow beside each Test ID expands a
read-only preview of the rest of it: description, configuration, pre-conditions,
notes, its setups, and its steps. It opens instantly - the content is already
loaded - and long tables scroll inside the preview rather than stretching the row.
Open as many as you like; they stay open while you work, and across a save. The
preview shows what the verification *is*, not how it went: per-setup Status and
Tester are left out because they belong to the definition and are not either
version's result. That result is the badge on the row itself.

> **One record, two versions.** When the same verification is in both versions -
> the usual case for two versions of one project - its title, tags and type are
> shown **once**, in a band across both panes, marked *"Shared definition"*. There
> is only one such record in the system: editing it here changes it in every
> version that links it, and the confirmation before saving names them.

**Changing what a version contains.** The **→** / **←** button on a one-sided row
adds that verification to the other version, and the bin removes it. Neither
happens immediately: the row is marked *"will be added"* or *"will be removed"*
with an undo arrow, and only **Save** writes it. Removing is destructive - it
deletes that version's recorded executions, signatures, evidence and drafts for
that verification - so the confirmation names each one and its run count.

Two cases where adding is not offered, both explained in place:

- **The target version is frozen.** Verified, Released and Obsolete versions have a
  closed scope, so the arrow is greyed out with the reason in its tooltip.
- **The two versions are in different projects.** A verification belongs to exactly
  one project, so it can never be linked into the other one. The arrow instead
  reads **Duplicate into ⟨project⟩**, which opens the usual Duplicate form with
  that version already selected - creating a *new* verification there, with its own
  Test ID and no recorded results.

**Going deeper.** Where two sides hold genuinely different verifications, **Compare
in detail** opens the verification comparison for that pair, with its steps and
setups - in this tab, or in its own if you Ctrl-click it.

**Saving.** As on the verification screen, a dot marks a side with unsaved changes,
**Save both** counts exactly how many writes it will make, and leaving asks first.
Additions are applied before the version's own change, so a save that both adds a
verification and moves the version to Released does not refuse its own addition.
Moving a version into a frozen state is confirmed too, since it closes that
version's scope for good.

---

## 8. Setup Trackers

Some verifications must be performed under many **setups** - distinct conditions
or configurations (for example, different hardware wiring combinations). A
**setup-tracked** verification owns a dynamic table of these setups.

On the **Setup Trackers** page you can:
- **Create a setup-tracked verification** from scratch.
- Edit its setups table. The descriptive columns from your source spreadsheet are
  preserved in order: **Test ID** (the setup's id, e.g. `TEST-HW-001`), any extra
  columns, and **Setup Details**. Clicking **+ Column** under **Setups** adds the
  new column where extra columns belong - between **Test ID** and **Setup Details**.
  Like the step editor, the setups table is built for the keyboard and for long
  text: every cell **grows and wraps** to show its whole value (a paragraph of
  setup details stays readable instead of scrolling past on one line), and the
  dialog is widened to give the columns room. **Enter** adds a setup below the
  current one, **Ctrl+Enter** (**⌘Enter**) adds a column and drops you on its name,
  **Shift+Enter** puts a line break inside a cell, and the **arrow keys** move
  between cells - left/right through the text and on into the neighbouring cell at
  its end (or start), up/down line by line within a wrapped cell and then to the
  same column of the setup above or below (**↑** from the first setup reaches its
  column heading). So a whole tracker can be typed without touching the mouse; the
  bin icons for removing a setup or column stay mouse-only, since removals can't be
  undone.
- The **Status** and **Tester Name** columns are different: they aren't setup
  details you fill in by hand, they're the **outcome** of running the setup - the
  pass/fail verdict and who signed it. Importing a tracker that already has these
  filled in is treated exactly as if a tester had run the setup and signed it.
- Each setup's **Test ID must be unique** - it's the identity that drafts and
  executions attach to. If the editor holds duplicates, saving warns you first
  (duplicates get a "(2)" suffix so no two setups collapse onto each other).
- See **coverage** at a glance - e.g. "7/10 setups passed" - both as a baseline
  (from the table) and per-version (from executions tagged with a setup).
- See which project and versions each tracker is linked to, in the same
  **Project** and **Versions** columns as the
  [library](#6-the-verifications-library).

You can **convert** any verification between *Standard* and *Setup-tracked*. When
running a setup-tracked verification, the tester chooses which setup the run
covers, which feeds the per-version coverage numbers.

---

## 9. Importing verifications

Go to the **Import** page. There are three tabs:

- **Single File** - upload one `.docx`, `.md`, or `.xlsx` file, preview the parsed
  result, then **Save Verification**.
- **Folder** - drag a whole folder; every supported file is parsed at once. **The
  folder structure becomes tags** (e.g. `Features/Login/test.md` → tag `Login`).
  Review the list, then **Import All**.
- **Google Drive** - read documents straight from a Drive folder (see
  [next section](#10-google-drive-sync-optional)).

A progress bar tracks the upload and parsing, so a large file or folder never
looks like a frozen page - wait for it to finish before reviewing the preview.
In a folder import, any file that couldn't be parsed is listed **by name with
the reason** at the top of the preview, so nothing is silently skipped.
Switching tabs while a parsed preview is open asks for confirmation first (the
preview would be discarded).

**Supported formats:**

- **`.md`** - front-matter or `# Title`, optional `## Configuration`, `## Files`,
  `## Description`, `## Pre conditions` sections, and a `## Steps` section with a
  `| # | Action | Expected Result |` table or a numbered list.
- **`.docx`** - a metadata table (`Test: <title>`, plus Configuration / Files /
  Description / Pre conditions rows) and a steps table.
- **`.xlsx`** - a **setup tracker** spreadsheet (see below).

**What gets updated vs. created:** pick the target version at the top of the tab -
that choice decides everything. An import **updates** an existing verification only
if that verification is *already in the version you're importing into* and its
title matches (plus its tags, if the file carries any). So re-importing an edited
file into the same version refreshes it in place and keeps its Test ID and
history. Everything else arrives as a **new verification with a new Test ID** -
importing into a different project never touches a same-named verification
belonging to another project, and importing without picking a version always
creates.

The target list holds only **open** versions: a Verified, Released or Obsolete
version can't be imported into (see [Frozen versions](#frozen-versions)). Note also
that if a version already contains two verifications with the same title, an import
of that title can't tell them apart and creates a third one instead of updating -
which is why MagentiQA warns before you put two identical names in one version.

**Setup trackers (`.xlsx`):** a tracker is linked to its verification by file name
in the same folder - `hardware setup.docx` ↔ `hardware setup test tracker.xlsx`.
On a folder/Drive import the two are paired automatically and the verification
becomes setup-tracked. A tracker imported **on its own** attaches to the
verification of the same base name **in the version you're importing into**
(case-insensitive), so remember to pick that version - otherwise the tracker comes
in as a new setup-tracked verification of its own. Summary rows
are ignored; parsing starts at the table header (found by its `Test ID` column)
and **every column is captured**; date cells import as readable dates. A tracker
whose header can't be recognised **fails with a clear error instead of
importing empty** - a re-import can never silently wipe a verification's
existing setups.

---

## 10. Google Drive sync (optional)

If your verifications live as **Google Docs / files in a Drive folder**, MagentiQA
can read them directly - no manual download.

1. Import page → **Google Drive** tab → **Connect Google Drive** (one-time OAuth).
2. Browse to the folder (shared folders, "Shared with me", and shortcuts are
   supported) and **Import**. Need a folder that doesn't exist yet? **New folder**
   in the picker creates one inside the folder you're viewing and steps into it.
3. Native Google Docs are read as structured content; `.docx`, `.md` and `.xlsx`
   files in Drive are downloaded and run through the same parsers as a manual
   import. Subfolder names along each file's path become tags.

**Export the PDF report to Drive** - the **PDF to Drive** button on a version
uploads the version's full PDF report (results + approvals) into a Drive folder
you choose; the picker opens at the configured export folder by default.

**Export templates back to Drive** - the **Templates to Drive** button is the
inverse of import. It writes every verification as a blank `.docx` **template**
(no pass/fail results): its **tags become the nested folders** that contain it,
and setup-tracked verifications also get their `… test tracker.xlsx`. The `.docx`'s
steps and fields are filled in while its Results, Comments and signature fields are
left blank. The tracker keeps your columns in their original order and **fills the
Status and Tester Name columns from how each setup was run** - the pass/fail you
recorded and the name that signed it (blank for setups not yet run). The picker
defaults to your import folder.

Everything exported reflects the verification **as it stands now** - including its
**name**. Files are named after the verification itself (`<name>.docx` and
`<name> test tracker.xlsx`, lowercased), not after whatever file it was originally
imported from: rename a verification in MagentiQA and the next export writes it
under the new name. If two verifications in the same version share both a name and
a tag, the second one's Test ID is added to keep them apart (`boxes overlay
(vt-0038).docx`).

**Both exports replace the destination folder.** Whichever of the two you run, the
folder you pick ends up holding **only** what that export just wrote: everything
already in it is moved out first, so the folder always mirrors your latest export -
stale templates for verifications you have since removed don't linger, and you
never end up with two copies of a report.

Nothing is deleted. The previous contents are moved to a **`MagentiQA trashcan`**
folder at the top of your Drive ("My Drive"), inside a subfolder named after the
destination and the time of the export - for example
`MagentiQA trashcan / release-1.4 templates 2026-07-28 14-55-23`. Folders are moved
whole, with everything inside them, so you can drag a mistaken export straight back.
Nothing ever clears that trashcan for you: review it now and then and delete what
you no longer need.

Both buttons therefore ask you to confirm, and the confirmation names the folder
being replaced. Two things worth knowing:

- **You can't export directly into "My Drive" itself** - that would sweep your
  whole Drive into the trashcan, so MagentiQA refuses and asks you to pick or
  create a subfolder.
- **Pick a folder that belongs to the export.** A folder you also keep other work
  in will lose that work to the trashcan on the next export.

> Connecting Drive requires server-side OAuth credentials in `.env`. If the Drive
> tab says it's not configured, ask your administrator - setup steps are in the
> [README](README.md#google-drive-sync-optional).

---

## 11. Running a verification

Executions happen **inside a version**. Open a project → version → click the
verification you want to run.

1. **Record an execution:** the screen is a focused two-column workspace - the
   **test steps** fill the main column, with everything else (setup selector,
   step navigator, and side panels) in the right-hand column. The verification's
   **description** reads as a short intro under its name in the sticky header,
   which also carries a trail - *Projects › Versions › version › Test ID* - to
   step back up to the version or the project list.
   A highlighted panel heads the main column laying out the
   **preconditions, configuration and files** as equal, must-know context to read
   before you start. Below it the steps are laid out in two columns - **Action**
   and **Expected result**, labelled once at the top - so you read "do this /
   expect that" down the page at a glance; mark each step **Pass / Fail / Blocked
   / Not Tested** and add any observed result via its **Note**. The software
   version under test is shown automatically (from the version); add a **summary**
   and note any **deviations** in the **Execution Details** panel.
2. For a **setup-tracked** verification, the **Setups in this version** panel at
   the top of the right column is your selector - each entry previews the setup's
   Test ID, details, tester and status; click one to perform it. A setup's status
   reflects the latest state of work on it: live draft marks first (**In
   progress**, or **Blocked** if any recorded step is blocked - even over an
   earlier signed result, since a re-execution in progress is the current
   truth), otherwise its signed **Passed/Failed/N&#8288;/&#8288;A** verdict,
   otherwise **Not performed**. (A compact briefing strip under the header shows
   the selected setup's descriptive details - not its status or tester, which
   are the outcome of running it.) Each setup is recorded **independently** -
   your marks for one setup don't carry over to another - and is signed on its
   own. Every run belongs to one setup, so each one always moves the
   verification's coverage.
3. **Mark steps as passed** (above the steps) marks every step that has no
   result yet as *Pass* in one click - steps you already recorded are left
   untouched, so record the failures first and then sweep the rest.
4. **Review & Sign** the execution. It unlocks only once **every step is Pass or
   Fail**; a step left **Blocked, Not Tested or unmarked** keeps it locked (a
   panel lists what still needs a result). The review dialog derives the
   **Overall Result** from your step marks; you can override it (Passed /
   Failed / Blocked / In Progress / **N/A** - use N/A for a setup that doesn't
   apply, it counts as covered without passing or failing). Signing applies
   your **electronic signature** (FDA 21 CFR Part 11 style), shown as the
   verification's **"Verified By"** signature in the report. For a setup-tracked
   verification it also records the setup's outcome - its **Status** column
   becomes this run's verdict and its **Tester Name** column becomes your name -
   which is what reappears in an exported tracker.
5. **Signing moves you on.** A setup-tracked verification isn't finished until
   every setup has been run, so signing one takes you straight to the **next
   setup still to perform** with the screen already loaded for it. Only when the
   last one is signed - and always, for a standard verification - do you land
   back on the version view, where the verification now carries its rolled-up
   verdict instead of *In Progress*. To re-run a setup that already has a
   verdict, pick it from the **Setups in this version** panel.

Your marks, notes, deviations and elapsed time **autosave continuously** as an
in-progress draft - a small **Autosaved** indicator in the header confirms each
save (and warns if saving starts failing). You can leave and pick up where you
left off. Drafts are **shared**: a colleague can continue a run you started (and
vice versa), and whoever finally signs is recorded as the performer. Until it's
signed, the verification shows as **In Progress** on the version and dashboard -
or **Blocked** if you've marked any step *Blocked* - so a blocker is visible to
the whole team while you sort it out. Signing turns the draft into the
permanent, e-signed execution and clears it.

> **Attached evidence is the one thing that doesn't autosave** - files upload
> when you Sign & Submit. If you try to leave with unsent files attached, the
> app asks before discarding them.

Each signature is an HMAC over the user, entity, timestamp, meaning **and a
digest of the signed content**, so any later tampering with the record - the
signature or the results themselves - is detectable. An execution's overall
result rolls up into the version-test status and the dashboard.

---

## 12. Evidence

While recording an execution you can **attach evidence** - screenshots, logs,
videos, PDFs, etc. - either per step (each step card has an Evidence toggle) or
as general evidence in the side panel. The files upload when you **Sign &
Submit** and become part of the permanent record, stored on the server under
`storage/evidence/<execution>/`.

Afterwards, a signed run's evidence is a click away: the **Execution History**
panel (on the execution screen) and the verification's **View** dialog both show
an evidence-file link - click it to list the files with **Download** buttons.
Evidence on a signed execution can't be removed from the UI; it is part of the
signed record (resetting or unlinking the verification removes the whole record,
evidence included).

> Housekeeping: evidence files that no record references (e.g. an interrupted
> upload) are automatically swept away after a short grace period, so orphaned
> files don't accumulate.

---

## 13. Approvals

Approval is a **version-level sign-off** - an authority certifying that the
version was verified by all the verifications in its report.

- **Requesting:** on a version, click **Request approval**. A request is also
  created **automatically** once the version reaches **100% coverage** - every
  execution **unit** has a terminal verdict (Passed, Failed or N/A), which for a
  setup-tracked verification means *every one of its setups*. A version has at most
  one open request; if coverage later drops, an *auto*-request is withdrawn (a manual
  one is kept). Coverage is re-checked after anything that can move it - signing or
  resetting a run, a fresh in-progress draft reopening a unit, and **adding or
  removing a verification** - so a pending request always reflects the version's
  current scope, never the one it had when the request was raised.
- **Resolving:** the request appears on the **Approvals** page (and, for admins
  and approvers, in the dashboard work queue and the notification bell). An
  **ADMIN** or **APPROVER** can **Approve** or **Reject** (optionally with a
  comment). The queue shows who requested each sign-off; **Approve asks you to
  confirm** - it applies your electronic signature, which can't be undone.
- **Approving signs the version.** It records the version's **"Approved By"**
  electronic signature, which fills the report's **Version Approval** box (name,
  date, hash). Each verification keeps its own **"Verified By"** signature from
  when it was executed. (The PDF no longer has a single document-level
  "Prepared By".)

---

## 14. Reports & exports

A version has **three distinct exports** - the buttons appear both on the version
page and on each version card in a project:

- **(A) Download PDF** - the audit-ready PDF for the version: a cover carrying
  the Magentiq Eye logo, summary statistics, a results overview and the version
  approval, followed by the version's **Verification Setup** page (its Default
  Setup text) and then the verification details, **organised under tag
  headlines** - the first tag is a top-level heading, the next a sub-heading, and
  so on (the same hierarchy as the Drive folder tree), with verifications that
  share a tag path listed together beneath it and ordered **alphabetically by
  title** within each group (untagged ones under *General*). Each verification's
  detail page shows, per step, its **Pass/Fail** and the tester's **notes** (the
  observed/actual result); for a **setup-tracked** verification a step's Pass/Fail
  is rolled up across all its setups - **Pass** if it passed in every setup,
  **Fail** if it failed in every setup, and **Partially Passed** if it passed in
  some and failed in others. Below the steps the page carries the execution's
  **Summary** and **Deviations / Comments** notes (as prominent body text), and its
  **evidence** - images rendered inline, other files (videos, logs, PDFs) listed by
  name - grouped by the step they belong to plus any general evidence. A
  **setup-tracked** verification also lists its setups (each with its verdict -
  Passed / Failed / Blocked / Not Started - and tester) followed by a **per-setup
  breakdown** that repeats those step notes, summary/deviations and evidence for
  each setup that carries them. Rendered via a headless browser, falling back to a
  self-contained HTML file if none is available. This is the report **with**
  pass/fail results.
- **(B) Export PDF to Drive** - the same PDF report, uploaded to a Google Drive
  folder you choose (the picker opens at the configured export folder by default).
- **(C) Export templates to Drive** - every verification written back to Drive as a
  blank **template** (`.docx`, plus the `.xlsx` tracker for setup-tracked ones)
  with **no** results - for reuse as the canonical source set.

Both Drive exports **replace** the folder you pick, moving its previous contents to
a `MagentiQA trashcan` folder in your Drive - see
[Google Drive sync](#10-google-drive-sync-optional) for details.

The PDF's summary statistics read **Total → Not Started → In Progress → Blocked →
Failed → Partially Passed → Passed**; **Not Started**, **In Progress** and
**Blocked** appear only when they aren't zero, while the rest always show.

- **All verifications (JSON):** the **Export JSON** button on the Verifications
  page toolbar (also on the Admin page under **Data Export**) downloads the
  entire verification library as JSON for backup or external processing.

Every report you send with **(B) Export PDF to Drive** is also kept permanently
in the [Verifications Archive](#15-verifications-archive) - so replacing a Drive
folder's contents on the next export never means losing the report that used to
be there.

---

## 15. Verifications Archive

Every PDF report the app produces would otherwise be **ephemeral** - each
version's *Download PDF* / *Export PDF to Drive* buttons regenerate and
overwrite the same file, so nothing keeps track of what was actually sent out
last month. The **Verifications Archive** page is that permanent record: every
report ever generated or exported, ordered by **project, version and date**,
kept until someone deliberately removes it.

An entry lands in the archive one of two ways:

- **Automatically** - every time you use **(B) Export PDF to Drive** on a
  version (see [Reports & exports](#14-reports--exports)), the report that gets
  uploaded is copied into the archive as well.
- **Manually** - the **Create PDF** button on the Verifications Archive page
  itself. Pick a **project** then a **version**, and it generates that version's
  report and adds it straight to the archive **without** sending anything to
  Drive.

Each row shows the project, version, filename, date, whether it's currently
linked to a live file on Drive, its size, and who created it. Tick the checkbox
on one or more rows (or the header checkbox to select all) to act on several at
once; a toolbar with **Delete** appears once something is selected. Per row you
can also:

- **Download** the report straight to your computer.
- **Export to Drive** - upload that specific report to your configured Drive
  export folder, even an older one you generated a while back. Like every other
  Drive export, this **replaces** the destination folder's current contents,
  moving them to the `MagentiQA trashcan` first (see
  [Google Drive sync](#10-google-drive-sync-optional)) - use it when you want an
  older archived report to become the one currently sitting on Drive.
- **Delete** the entry, removing it from the archive for good. This action is
  restricted to **Administrators** and **Approvers** - unlike creating or
  exporting a report, which any signed-in user can do - since the archive is
  meant to be a durable compliance record.

The **All projects** filter narrows the list to one project at a time.

Creating, exporting and deleting an archived report are all recorded in the
[Audit trail](#16-audit-trail) - each entry named after the report's filename and
placed under the project and version it reports on, so a report that was deleted
can still be accounted for.

---

## 16. Audit trail

The **Audit Trail** page is an immutable, searchable log of every
verification-relevant event: `CREATE`, `UPDATE`, `DELETE`, `RESET`, `EXECUTE`,
`SIGN`, `APPROVE` (covering both approve and reject resolutions), `IMPORT`,
`EXPORT`. Each entry records the user, timestamp, IP address, and a before/after
diff.

**The table.** Every row names the record the event was about - a verification by
`VT-xxxx` and title, a version as *Project › Version*, a run by its verdict - and,
underneath, where it happened and what changed (e.g. *Status: Verified →
Released*). Records that have since been deleted are still named, marked
*(deleted)*.

**Filters.** The free-text box matches the user, the action, the record's name and
the project / version / verification around it - so typing a version name or a
`VT-xxxx` shows everything that touched it. The **actions** and **record types**
dropdowns narrow further. While anything is active the heading counts what you're
seeing (*"showing 34 of 200"*) and a **Clear filters** button appears; the filters
are also kept in the address bar, so a filtered trail can be reloaded, bookmarked
or shared as a link. Entries load 200 at a time, newest first - **Load older
entries** at the bottom pages further back, and the active filter applies to the
newly loaded rows too.

**The detail card.** Click any row. The card opens with a plain-English line -
*"Amit Shirazi granted the version sign-off"* - the record's name, and when it
happened. Below that:

- **Where** - the project, version, verification, setup, execution, account or
  archived report involved. Each is a link: click to open that project, version,
  verification or the Verifications Archive.
- **Linked versions** (verifications only) - the versions the verification is
  linked to, answering "where did this import land?". These are today's links, not
  a snapshot of the moment.
- **Changes** - the fields that differ, before and after, with friendly names and
  readable values (dates, durations, tags, statuses). An edit opens on just the
  changed fields; tick **Show unchanged fields** for the whole record. Creations
  and deletions show the record as a single column. Wherever a field holds an ID,
  the name it refers to is shown with the raw ID kept beneath it.
- The technical footer carries the record type, record and entry IDs, the IP
  address and the browser used.

---

## 17. Admin: users & roles

The **Admin** page is for administrators only (its sidebar entry is hidden for
other roles). It shows:

- **Users** - everyone in the system, their role, status (Active/Inactive), and when
  they joined. An **ADMIN** can **Edit Role**, **Reset password**, and
  **Deactivate** / **Reactivate** an account.
- **Pending invites** (appears when any are outstanding) - **Copy link** or
  **Show link** for an invite that hasn't been used yet, or revoke it. Expired
  invites disappear from the list on their own.
- **Data Export** and **CI/CD** integration info.
- **Backup & Restore** (ADMIN only) - see [next section](#18-backups--restore).

**Inviting a user (ADMIN).** Click **Invite user**, enter their name, username, and
role, and create the invite. You'll get a single-use link (valid 7 days) - send it to
the person however you like. When they open it and set a password, their account is
created and they're signed in.

The link is always shown in full, so you can select it and copy it by hand if the
**Copy link** button is refused by the browser. When you're browsing MagentiQA under
a different address than the one the link uses (for example by IP, while the link
uses `magentiqa.local`), the dialog offers that address as an **alternative link** -
send it instead if the invitee's PC can't resolve `.local` names. Both forms open the
same invite. You can reopen either one later from **Pending invites** → **Show link**.

If nothing was done with an invite and it expires, simply invite the same username
again - the stale invite doesn't block it.

**Deactivating a user (ADMIN).** Deactivation blocks sign-in immediately but keeps
the person's signatures and audit history intact (important for traceability) - so
prefer it over deletion when someone leaves. Reactivate to restore access. You can't
deactivate or demote the only remaining active admin.

**Roles:**

| Role | Typically… | Can additionally |
|------|------------|------------------|
| **ADMIN** | The seeded `sysadmin`, or anyone an admin promotes | Everything: invite/deactivate users, change roles, reset passwords, delete projects/versions, resolve approvals, create backups, the Admin page |
| **Approver** | Assigned by admin | Approve/reject version sign-offs; delete, unlink and reset verifications |
| **QA Engineer** | Default for invited accounts | Day-to-day work incl. deleting, resetting and unlinking verifications |

Permissions are enforced on the server, and the UI hides buttons you can't use. Every
user-management action (invite, role change, deactivation, password reset) is recorded
in the **Audit Trail**.

---

## 18. Backups & restore

A **backup** is a single timestamped **zip image** of the whole application -
database, all uploaded files, and the full application code - so you can recover
an earlier state after a bad change or a mistake (like a deleted project).

**Create a backup (ADMIN):** Admin page → **Backup & Restore** → **Create
Backup**. The file is written to the server's `backups/` folder, and the list on
that page lets you **Download** any existing backup.

**Optional label:** before clicking Create Backup you can type a short label that
is inserted into the filename, right after `magentiqa-backup`:

- No label → `magentiqa-backup_2026-06-09_15-03.zip`
- Label `updated` → `magentiqa-backup-updated_2026-06-09_15-03.zip`

Labels may contain **lowercase letters, numbers, `-` and `_` only** - no spaces,
capital letters, or other special characters. The input filters disallowed
characters as you type and shows a live filename preview. Two backups made in the
same minute get a numeric suffix, so nothing is ever overwritten.

**What's inside:** a consistent database snapshot (safe to take while people are
using the app), the `storage/` files, all code, and a `BACKUP-MANIFEST.json` with
row counts and metadata.

**To restore (technical):** unzip the archive into a folder, run `npm install`,
then `npm start`. Operators can also create the same archive from the command line
with `npm run backup`.

> **Good habit:** create a backup before importing a large batch, before deleting
> a project or version, and before any code update.

---

## 19. CI/CD integration

Automated pipelines (Jenkins, GitHub Actions, etc.) can push results directly:

```
POST /api/executions/ci
Authorization: Bearer <MAGENTIQA_CI_API_KEY>     (or header: x-api-key: <key>)

{
  "versionTestId": "...",
  "result": "PASSED" | "FAILED" | "BLOCKED",
  "swVersion": "v2.4.1",
  "buildNumber": "204",
  "ciJobUrl": "https://jenkins/...",
  "logs": "optional log output"
}
```

The webhook is **disabled until an administrator sets `MAGENTIQA_CI_API_KEY`**
in the server's `.env`. Submitted runs are recorded under the dedicated
**CI Service** account - never under a person. The request template is shown on
the **CI/CD Integration** card on the Admin page; ask an administrator for the
key and the `versionTestId` values.

---

## 20. Tips & FAQ

- **I deleted something by mistake.** If you have a recent
  [backup](#18-backups--restore), restore from it. Otherwise check the
  [Audit Trail](#16-audit-trail) to see exactly what changed and when.
- **Why didn't my import create a new verification?** A file whose title matches an
  existing one **updates** it (keeping the ID). That's intentional - re-importing
  an edited document refreshes the definition rather than duplicating it.
- **My PDF export came out as HTML.** No headless browser was found on the server;
  the app falls back to a self-contained HTML report. Ask your admin to install
  Chrome/Chromium for true PDFs.
- **Back/Forward buttons** work everywhere - each page has its own URL, and the
  filters and sorting you apply are part of it, so any view can be bookmarked or
  pasted to a colleague.
- **Keyboard shortcuts?** Press **?** for the list, or see
  [Getting around](#3-getting-around-the-sidebar).
- **Who can do what?** See [Roles](#17-admin-users--roles). If a button is missing,
  your role probably doesn't allow that action.
- **Is anything sent to the cloud?** No, unless you explicitly connect Google
  Drive. All data stays in the local SQLite database and the `storage/` folder,
  and even the fonts are served by the app itself - the browser makes no
  external requests.

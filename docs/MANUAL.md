# Work Timer manual

1. [Install](#1-install)
2. [The timer](#2-the-timer)
3. [How it knows the client and project](#3-how-it-knows-the-client-and-project)
4. [Segments and splits](#4-segments-and-splits)
5. [Planned splits (templates)](#5-planned-splits-templates)
6. [Budget and pay](#6-budget-and-pay)
7. [Editing times and names](#7-editing-times-and-names)
8. [Settings](#8-settings)
9. [The Premiere panel](#9-the-premiere-panel)
10. [Your data](#10-your-data)
11. [Updates, uninstalling and troubleshooting](#11-updates-uninstalling-and-troubleshooting)

---

## 1. Install

1. Download `Work-Timer-Setup-<version>.exe` from the
   [Releases page](https://github.com/FSG-2049/work-timer/releases/latest).
2. Run it. If Windows says **"Windows protected your PC"**, click **More info**, then **Run anyway**. You see this
   because the installer isn't code-signed yet; it doesn't mean anything is wrong with the file.
3. The timer opens straight away. You get a Start menu shortcut and a desktop shortcut.

It installs for your Windows user only, so it doesn't ask for admin rights.

To install the Premiere panel too, see [The Premiere panel](#9-the-premiere-panel).

## 2. The timer

<img src="images/timer.png" width="300" align="right" alt="The timer">

The timer is a small window that stays on top of your other programs. Drag it anywhere. Right-click it for the menu,
and use the cog at the top right for Settings.

From top to bottom:

- **Title**: the project you're on, and what the timer is doing right now.
- **The big clock**: the timer's time. **Click it to start or pause the timer** (see below).
- **A · I · A**: the timer's **Active**, **Idle** and **Away** totals. Click one to switch what the clock and the
  segments show.
- **Segments or splits**: what you did and how long each took.
- **Budget and pay**: shown once you've set them (see [Budget and pay](#6-budget-and-pay)).

### The timer only resets when you tell it to

The timer keeps going until you start a new one. Opening, closing or switching projects doesn't reset it, and nor
does midnight, closing the app, a crash, a restart or the Premiere panel taking over. When nothing is counting (no
editing program open, or you're away from the PC), it pauses and carries on from where it was. It's saved every few
seconds and after every change.

The timer belongs to the first project it counts on: that's its title. Time on other projects still counts, for
example your After Effects comps for the same edit, and still goes into those projects' own files for your reports.

Right-click › **Timer**:

- **Set time…** puts a time back, for example from a timer that wasn't saved. Type `3:24:10`, `2h 15m` or `4:30`
  (4 h 30 min). It sets what the clock shows now (Active, Idle or Away).
- **Save timer…** saves the timer to a `.wttimer` file, wherever you like.
- **Open timer…** opens a saved `.wttimer` file. The timer you have now is kept (see below).
- **Recent timers** lists the timers you've left. Click one to bring it back.
- **New timer…** starts again at 0. Click it twice to confirm. The old timer isn't deleted: it goes into Recent
  timers.

Nothing is thrown away: every timer you leave is kept in `timers\` (the newest 60).

### Active, idle, away

| Colour | State | When |
|---|---|---|
| Green | **Active** | You're working in a tracked program (Premiere, After Effects…). |
| Yellow | **Idle** | The program is in front, but you haven't touched the mouse or keyboard for a while (1 minute by default). |
| Red | **Away** | The program is open, but you're in another window. |
| Grey | **Paused** | No input at all for 5 minutes (you've left the PC), no tracked program is open, or you paused it. Nothing counts. |

Only active time counts as work. Idle and away time are kept separately, so you can see where your time went.

### Starting and pausing it yourself

The timer runs on its own, but you can take over at any time: **click the big clock**.

- **While it's counting, a click pauses it.** Nothing counts, even with Premiere in front, until you click again.
  The title says *Paused by you*. Use this for things you don't want on the clock, like your own projects or a
  tutorial.
- **While it isn't counting, a click starts it.** It counts as active time on the current project, whatever is on
  screen. The title says *started by you*. Use this for work away from your editing programs, like a client call or
  reviewing a cut on your phone. As soon as you're editing again, it goes back to counting on its own.
- **Clicking again undoes your start or pause**, and the timer counts on its own again.

A pause stays until you click again, even if you switch windows. Closing or restarting the app (including
*Restart to update*) clears it. A start you forget about ends at midnight. Double-clicking the clock still edits the time
(see [Editing times and names](#7-editing-times-and-names)).

<br clear="right">

## 3. How it knows the client and project

The timer reads the window title of the program you're using. Premiere shows the open project's path there, for
example:

```
D:\Clients\Acme\Promo.prproj
```

- **The project** is the file name: `Promo`.
- **The client** is the first folder on the path that isn't a general-purpose one: `Acme`.

These folder names are skipped as general-purpose: `Clients`, `Client`, `Projects`, `Project`, `Video`, `Videos`,
`Workspace`, `Editing`, `Edits`, `Work`, `Documents`, `Desktop`, `Premiere`, `Adobe`, `OneDrive`, and the
`C:\Users\<you>` part of the path.

| Project file | Client | Project |
|---|---|---|
| `D:\Clients\Acme\Promo.prproj` | Acme | Promo |
| `D:\Acme\Spring ads\Launch.prproj` | Acme | Launch |
| `C:\Users\you\Documents\Projects\Contoso\Teaser.prproj` | Contoso | Teaser |

**Tip:** keep one folder per client, for example `D:\Clients\<client>\<project>.prproj`, and the timer sorts
everything on its own.

Time spent with no project open goes under **No project**. A program you added yourself (see
[Settings › General](#general)) gets its own entry under the program's name, for example **Blender**.

## 4. Segments and splits

A **segment** is one stretch of work with a name, such as *Importing*, *Rough cut* or *Sound*. Segments work like
splits in LiveSplit: when one ends, the next begins.

**To start a segment**, do one of these:

- Hover over the timer. A box appears under the segments. Type a name and press **Enter** or **Split**.
- Right-click and pick a name under **Start**. The names there are your *Quick names* (Settings › Splits) and names
  you've used before.

The running segment is highlighted in blue. Each row shows its active time, with any idle or away time in grey.

- **Split with the box empty** ends the running segment without starting a new one. You can also use
  right-click › **End segment**.
- **Right-click › Insert segment** adds a segment you forgot to start.
- **Hover over a finished segment** to see its buttons: **✕** deletes it, **+** inserts a new one below it.

Switch the clock to **Idle** or **Away** and each segment shows that time instead, with its share of the segment as a
percentage and a small bar.

### Sub-splits

A **sub-split** is a smaller step inside the running segment, for example *Intro*, *Act 1* and *Outro* inside
*Rough cut*. Sub-splits show under their segment, indented and slightly smaller, with their bar, % and time lined up
with the segment's.

- Type a name and press **Shift+Enter**, or click **Sub** next to Split (it shows while a segment is running).
- Or right-click and pick a name under **Sub-split**.
- A new sub-split ends the previous one. Shift+Enter with the box empty, or right-click › **End sub-split**, ends it.
- Splitting to the next segment ends the sub-split too.

A segment's time includes its sub-splits. Double-click a sub-split's name or time to change it, and hover it for
**✕** to delete it. With planned splits, each split shows its sub-splits underneath.

## 5. Planned splits (templates)

If your projects follow the same steps, plan them as splits, like a speedrun route.

<img src="images/settings-splits.png" width="420" alt="Settings, Splits tab">

1. Open **Settings › Splits** and click **New template**. Name it, for example *YouTube edit*, then add the splits in
   order: *Sync, Rough cut, Edit, Sound, Colour, Export*. To reuse a LiveSplit route instead, click
   **Import .lss…** and pick the `.lss` file.
2. Use ▲ ▼ to reorder splits and ✕ to remove one.
3. Tick **Default** on a template and every new project starts with it.

**To give the timer its splits**, right-click it and pick a template under **Timer**. **No splits** takes them off.
The project remembers the template, so its next timer starts with it.

Once the timer has splits, it shows the whole run:

- **Finished splits** show their time and the difference against your other projects. A green **−5:00** means 5
  minutes faster; a red **+5:00** means 5 minutes slower.
- **The current split** counts live.
- **Splits still to do** are greyed out and show the time to beat.
- The **Split** button moves to the next planned split. The name box suggests it (`Next: Sound`).

**Compare against** (Settings › Splits) picks what you're measured against:

- **Average**: your average active time for that split on your other projects.
- **Best**: your fastest.

Projects that haven't finished a split are left out of its comparison.

If you pick a template while a segment is already running, that segment becomes the next planned split and keeps its
time. Segments that aren't in the template stay listed in italics at the bottom.

## 6. Budget and pay

Right-click the timer. Under **Timer**:

- **Budget…**: how long the project should take. Type `6h`, `4:30`, `90m`, `1h 30m` or `1.5`. Type `0` to remove it.
- **Pay…**: what the project pays. Type `$450`, `450€`, `£300` or `1.200,50 €`. A plain number uses your last
  currency. Type `0` to remove it.

Press **Enter** to save. If the box shakes, it couldn't read what you typed.

The timer then shows:

- a **budget bar** with time used out of the budget. It turns red when you go over.
- the **pay**, and your **actual hourly rate**, which is pay ÷ time spent so far. Next to it is the rate the budget
  works out to (pay ÷ budget). The actual rate is green while it's at or above that, and red when it's below.

**Time used is the timer's time**: all of it, including time counted before you set the budget, time with no project
open and time you started by hand. Set time… changes it too.

**Which time counts:** Settings › General › **Budget and pay use**. *Active* counts active time only. *All* counts
active, idle and away time.

## 7. Editing times and names

You can correct anything right on the timer:

- **Double-click a time**, on the big clock, a segment or a sub-split. Its hours, minutes or seconds are selected. Type over
  them. **← →** or **Tab** move between parts, **↑ ↓** nudge the value, **Enter** saves and **Esc** cancels.
- **Double-click a name**, the title or a segment's, to rename it. The title is the project's file name until you
  rename it. Clear it to go back.

Changes are saved straight away. A time you set by hand is saved as a *manual edit*, so the time that was really
counted is never lost.

## 8. Settings

Open Settings with the cog on the timer, or right-click › **Settings…**. Every change shows on the timer
immediately.

### General

<img src="images/settings-general.png" width="420" alt="Settings, General tab">

- **Tracking**: the programs that count. Click a program to turn it on or off. **+ Add program** adds any other
  program, such as Blender or CapCut: pick one that's open, or browse to its `.exe`.
- **Idle after**: how long without input, while the program is in front, before the timer goes idle.
- **Pause after**: how long without any input before nothing counts at all.
- **Count away time**: whether time with the program open behind other windows is kept.
- **Budget and pay use**: *Active* or *All* time (see [Budget and pay](#6-budget-and-pay)).
- **Window**: *Always on top*, *Lock position* (so you can't drag it by accident) and *Start with Windows*.
- **Premiere panel**: installs, updates or removes the panel (see [The Premiere panel](#9-the-premiere-panel)).

### Look

- **Theme**: *Windows* (follows Windows' dark or light mode), *Dark*, *Light* or *Transparent* (no background,
  for recording or streaming).
- **Layout**: *Full*, *Compact* or *Timer only*, or switch each part on and off: Title, Timer, Totals, Segments,
  Budget, Pay and the split box on hover.
- **Timer**: colour themes (or your own colours for active, idle, away and the background), hundredths, always show
  hours, and size.
- **Segments**: how many rows to show, and whether to show the bars and percentages.

### Splits

- **Compare against**: *Average* or *Best*.
- **Templates**: see [Planned splits](#5-planned-splits-templates).
- **Quick names**: the names offered under right-click › **Start**. Add your own and remove the ones you don't use.

### Data

See [Your data](#10-your-data).

### About

Your version, **Check for updates**, links to the manual and to report a problem, and where to find me. If Work
Timer saves you time, **Support on Ko-fi** is there too.

**Reset all** (bottom of Settings) puts every setting back to its default. Click it twice to confirm. Your times and
splits aren't touched.

## 9. The Premiere panel

<img src="images/panel.png" width="280" align="right" alt="The Premiere panel">

The panel puts the same timer inside Premiere Pro or After Effects, as a dockable window. From the panel you can
switch between active, idle and away, split, use quick names, and edit times and names.

Click the panel's clock to start or pause the timer, the same as in the app.

**The panel works on its own.** You don't need the app open: when it isn't, the panel counts by itself, the same way
the app does, and saves to the same splits files. When both are open, only one of them counts and the other shows the
same numbers, so nothing is ever counted twice. Open or close them in any order: if the one that is counting closes,
the other carries on within a second, keeping your running segment and your start or pause. The same goes if you
have the panel open in both Premiere and After Effects.

The panel needs a few seconds after it opens before it starts counting (it shows **Starting…**).
If the app crashes instead of closing, the panel waits about five seconds before it takes over.

<br clear="right">

### Install from the app (easiest)

1. Open **Settings › General**. Under **Premiere panel**, click **Install**.
2. Restart Premiere Pro or After Effects.
3. Open **Window › Extensions › Work Timer** and dock the panel wherever you like.

When a new version of the app includes a newer panel, the button changes to **Update**.

### Install by hand

1. Download `Work-Timer-Premiere-Panel-<version>.zip` from the
   [Releases page](https://github.com/FSG-2049/work-timer/releases/latest) and unzip it.
2. Double-click **Install.cmd**.
3. Restart Premiere, then open **Window › Extensions › Work Timer**.

To remove it, double-click **Uninstall.cmd**, or click **Remove** in Settings › General.

**What installing changes:** the panel is copied to `%APPDATA%\Adobe\CEP\extensions\com.fsg.worktimer`. Adobe only
loads panels from its own marketplace unless a setting called *PlayerDebugMode* is on, so the installer turns it on
for your Windows user. That setting lets Premiere load unsigned panels, which is how most free and independent
panels are installed. Removing the panel leaves the setting on, because other panels you use may need it.

## 10. Your data

Everything is saved in **`Documents\work-timer`**. To open the splits folder, right-click › **Open splits folder**.

- `projects\<project> (<client>).wtsplits`: one file per project, in readable JSON. It holds the project's splits,
  budget and pay, and one entry per day you worked on it, with that day's time and segments. Segments you delete are
  kept in the file, so nothing is ever lost.
- `timer.json`: the timer, with its segments, sub-splits, budget and pay, saved every few seconds.
  `timer.json.bak` is a copy no more than a minute old. If `timer.json` is ever damaged, the timer opens from the
  copy, and the damaged file is kept as `timer.broken-….json`.
- `timers\`: every timer you left (New timer, or opening another), newest 60. Right-click › Recent timers.
- `settings.json`: your settings.
- `live.json`: what the timer shows, written every second for the Premiere panel.
- `backups\`: a zip of your splits files and timers once a day. The newest 14 are kept.

If two files ever exist for one project, for example because one couldn't be read for a moment, both are counted.
The second is folded into the first and renamed to `.merged`. Nothing is deleted.

The timer saves by itself every few seconds and on every split or edit. It writes a temporary file first and then
swaps it in, so a file is never left half-written.

<img src="images/settings-data.png" width="420" alt="Settings, Data tab">

**Settings › Data**:

- **Export** today, the last 7 days, this month or everything as:
  - **CSV**: opens in Excel or Google Sheets, with one row per segment.
  - **JSON**: a full backup of everything.
  - **LiveSplit `.lss`**: each day is an attempt and each segment is a split.
- **Import** a splits file, a JSON backup or a CSV, from this PC or another one. It's merged into what you have: you
  see what will be added before anything changes, and nothing is counted twice.
- **Backups**: turn daily backups on or off, make one now, or open the backups folder.
- **Folder**: move your data somewhere else, for example a OneDrive or Dropbox folder for an online backup. Your data
  is copied over and the old folder is kept. The panel follows once Premiere is restarted. Only use a synced folder
  from one PC at a time. To combine two PCs, export on one and import on the other.

## 11. Updates, uninstalling and troubleshooting

**Updates.** The app checks for a new version when it starts and every 6 hours after that, and downloads it
quietly. When one is ready, the right-click menu shows **Restart to update**. To check right away, open
**Settings › About** and click **Check for updates**. If you don't restart, the update installs the next time you
close the app.

**Uninstalling.** Go to Windows **Settings › Apps › Installed apps › Work Timer › Uninstall**. Your data in
`Documents\work-timer` is kept. Delete that folder yourself if you want it gone.

**Troubleshooting**

| Problem | Fix |
|---|---|
| It says *Paused by you* | You clicked the clock. Click it again to start. |
| It says *Paused · no program open* while Premiere is open | Check the program is ticked in Settings › General › Tracking. |
| The client name is wrong | The client comes from the project's folder path (see [How it knows the client and project](#3-how-it-knows-the-client-and-project)). Move the project into a folder named after the client. |
| The project shows as *(unknown client)* | The project file isn't inside a client folder. |
| The timer covers something | Drag it away, or turn off *Always on top*. *Lock position* stops accidental drags. |
| It doesn't show over a game | Games in exclusive fullscreen draw over every window. Use borderless or windowed mode. |
| The panel isn't under Window › Extensions | Install it from Settings › General and restart Premiere completely. Panels need Premiere Pro or After Effects 2022 or newer. |
| The panel says **Not counting** | Its helper couldn't start (Windows PowerShell may be blocked on this computer). Open the Work Timer app, or click **Open the Work Timer app** in the panel. |
| *Another timer window is tracking* | A second copy of the app is open. Close one. |

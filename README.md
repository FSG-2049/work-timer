<p align="center"><img src="docs/images/icon.png" width="96" alt=""></p>

<h1 align="center">Work Timer</h1>

<p align="center">A speedrun-style work timer for video editors.<br>
It counts the time you actually spend editing, per client and project, and shows it as live splits.</p>

<p align="center"><a href="https://github.com/FSG-2049/work-timer/releases/latest"><b>Download for Windows</b></a> · <a href="docs/MANUAL.md">Manual</a></p>

<p align="center"><img src="docs/images/timer.png" width="300" alt="The timer: project name, big active-time clock, splits with differences, budget and hourly rate"></p>

## What it does

- **Counts on its own.** Open a project in Premiere Pro or After Effects and the timer starts. It reads the client
  and project from the project's folder and file name. You don't need to fill in timesheets, but you can
  click the clock to start or pause it yourself.
- **Active, idle and away time.** Green while you're working, yellow when the program is in front but untouched,
  red when it's open behind another window. Only active time counts as work.
- **Splits, like LiveSplit.** Plan a project as splits (Sync, Rough cut, Edit, Sound…) and press Split as you go.
  Each split shows how far ahead or behind you are against your average or your best on other projects.
- **Budget and pay.** Give a project a time budget and what it pays. The timer shows how much of the budget you've
  used and the hourly rate you're actually making.
- **A panel inside Premiere.** The same timer, docked in Premiere Pro or After Effects. It counts on its own, with or without the app open, and stays in sync with it.
- **Your data stays yours.** Everything is saved as readable files in `Documents\work-timer`. Nothing is uploaded
  and you don't need an account. You can export to Excel (CSV), JSON or LiveSplit `.lss`.

## Download

Get the latest release from the [Releases page](https://github.com/FSG-2049/work-timer/releases/latest):

| File | What it is |
|---|---|
| `Work-Timer-Setup-<version>.exe` | The app for Windows 10 and 11. Installs for your user only, no admin needed. It updates itself. |
| `Work-Timer-Premiere-Panel-<version>.zip` | The Premiere Pro / After Effects panel, if you'd rather install it by hand. The app can also install it for you (Settings > General). |

Windows may show **"Windows protected your PC"** the first time, because the installer isn't code-signed yet.
Click **More info**, then **Run anyway**.

Everything else (setup, splits, budgets, settings, the panel, your data) is in the **[manual](docs/MANUAL.md)**.

<p align="center">
  <img src="docs/images/menu.png" width="280" alt="Right-click menu">
  <img src="docs/images/panel.png" width="280" alt="The Premiere panel">
</p>

## Build it yourself

You need Node.js 20 or newer.

```powershell
cd app
npm install
npm start          # run from source
npm test           # tests
npm run dist       # app\dist\Work-Timer-Setup-<version>.exe and the panel zip
```

## Requirements

- Windows 10 or 11 (64-bit)
- For the panel: Premiere Pro 2022 (22.0) or newer, or After Effects 2022 (22.0) or newer

© 2026 FSG-2049. All rights reserved.

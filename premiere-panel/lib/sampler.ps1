# What the panel needs to count on its own, once a second, as one line of JSON on stdout:
#   {"exe": "adobe premiere pro.exe", "title": "...", "pid": 123, "idle": 4.2, "windows": [["afterfx.exe", "..."], ...]}
# (the window in front, seconds since the last mouse or keyboard input, and every visible window with a title).
# The panel starts it hidden and stops it when it closes; it also quits by itself once the panel's process is gone.
param([int]$Parent = 0)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WtSample {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput p);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint n);

  static readonly Dictionary<uint, string> exes = new Dictionary<uint, string>();
  static string Exe(uint pid) {
    string e;
    if (exes.TryGetValue(pid, out e)) return e;
    e = "";
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h != IntPtr.Zero) {
      var sb = new StringBuilder(1024); uint n = 1024;
      if (QueryFullProcessImageName(h, 0, sb, ref n)) e = System.IO.Path.GetFileName(sb.ToString()).ToLowerInvariant();
      CloseHandle(h);
    }
    if (exes.Count > 500) exes.Clear();
    exes[pid] = e;
    return e;
  }
  static string Title(IntPtr h) {
    int n = GetWindowTextLength(h);
    if (n <= 0) return "";
    var sb = new StringBuilder(n + 1);
    GetWindowText(h, sb, n + 1);
    return sb.ToString();
  }
  static string J(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  public static string Sample() {
    IntPtr fg = GetForegroundWindow();
    uint pid = 0;
    if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out pid);
    var li = new LastInput(); li.cbSize = (uint)Marshal.SizeOf(typeof(LastInput));
    double idle = GetLastInputInfo(ref li) ? unchecked((uint)Environment.TickCount - li.dwTime) / 1000.0 : 0;
    var wins = new List<string>();
    EnumWindows((h, l) => {
      if (IsWindowVisible(h)) {
        string t = Title(h);
        if (t.Length > 0) { uint p; GetWindowThreadProcessId(h, out p); wins.Add("[" + J(Exe(p)) + "," + J(t) + "]"); }
      }
      return true;
    }, IntPtr.Zero);
    return "{\"exe\":" + J(fg == IntPtr.Zero ? "" : Exe(pid)) + ",\"title\":" + J(fg == IntPtr.Zero ? "" : Title(fg)) +
      ",\"pid\":" + pid + ",\"idle\":" + idle.ToString(System.Globalization.CultureInfo.InvariantCulture) +
      ",\"windows\":[" + string.Join(",", wins) + "]}";
  }
}
'@
$out = [Console]::Out
while ($true) {
  if ($Parent -and -not (Get-Process -Id $Parent -ErrorAction SilentlyContinue)) { exit }
  try { $out.WriteLine([WtSample]::Sample()); $out.Flush() } catch { exit }   # the panel stopped reading
  Start-Sleep -Milliseconds 1000
}

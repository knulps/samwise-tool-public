# Focus the Windows Terminal pane that belongs to a given Claude session.
#
# Why this exists: panes are what actually hold the sessions (Alt+Shift+= / -),
# and a window title only reflects the *visible* pane. UI Automation does expose
# every pane as a focusable TermControl, but their names are just the profile
# name, so the only way to tell them apart is the text drawn inside them.
# The Claude statusline prints the session title, so we search for that.
#
# NOTE: kept ASCII-only on purpose. Windows PowerShell 5.1 reads UTF-8 files as
# ANSI and mangles non-ASCII source. The needle arrives base64(UTF-8) encoded.
#
# Output: OK | NOTFOUND | AMBIGUOUS
param([Parameter(Mandatory = $true)][string]$NeedleB64)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$needle = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($NeedleB64))
if (-not $needle) { Write-Output 'NOTFOUND'; exit 0 }
# The statusline truncates long titles (44 chars), so match on a prefix - but keep it
# long enough that two sessions with a common opening do not collide.
if ($needle.Length -gt 32) { $needle = $needle.Substring(0, 32) }
$needle = $needle.ToLower()

$sig = @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class SwPane {
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);
  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  public static List<long> ForPid(uint want) {
    var outp = new List<long>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == want && IsWindowVisible(h)) {
        var sb = new StringBuilder(512); GetWindowTextW(h, sb, 512);
        if (sb.Length > 0) outp.Add(h.ToInt64());
      }
      return true;
    }, IntPtr.Zero);
    return outp;
  }
  // SetForegroundWindow is denied for background processes (the server may run
  // hidden, e.g. started at logon), and it fails *silently* - so the result must
  // be verified, and on denial retried with the standard workarounds:
  // attach to the foreground thread's input queue, and tap ALT so this process
  // counts as the last input source.
  public static bool Raise(long handle) {
    var h = new IntPtr(handle);
    if (IsIconic(h)) { ShowWindow(h, 9); }
    if (TryRaise(h)) { return true; }
    keybd_event(0xA4, 0, 0, UIntPtr.Zero); // ALT down
    keybd_event(0xA4, 0, 2, UIntPtr.Zero); // ALT up
    return TryRaise(h);
  }
  public static bool IsForeground(long handle) {
    return GetForegroundWindow() == new IntPtr(handle);
  }
  static bool TryRaise(IntPtr h) {
    uint pid;
    IntPtr fg = GetForegroundWindow();
    uint fgTid = 0;
    if (fg != IntPtr.Zero) { fgTid = GetWindowThreadProcessId(fg, out pid); }
    uint myTid = GetCurrentThreadId();
    bool attached = false;
    if (fgTid != 0 && fgTid != myTid) { attached = AttachThreadInput(myTid, fgTid, true); }
    SetForegroundWindow(h);
    BringWindowToTop(h);
    if (attached) { AttachThreadInput(myTid, fgTid, false); }
    System.Threading.Thread.Sleep(120); // let the switch land before checking
    return GetForegroundWindow() == h;
  }
}
'@
Add-Type -TypeDefinition $sig -Language CSharp

$termCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ClassNameProperty, 'TermControl')

$hits = @()
foreach ($p in (Get-Process WindowsTerminal -ErrorAction SilentlyContinue)) {
  foreach ($h in [SwPane]::ForPid([uint32]$p.Id)) {
    $win = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$h)
    if (-not $win) { continue }
    $found = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $termCond)
    for ($i = 0; $i -lt $found.Count; $i++) {
      $el = $found.Item($i)
      $txt = ''
      try {
        $tp = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
        $txt = $tp.DocumentRange.GetText(-1)
      } catch { continue }
      if (-not $txt) { continue }
      # Match only on the statusline row, not any mention of the title.
      # Another session discussing this one would otherwise look like a hit -
      # which is exactly what happens when you use the board to talk about it.
      $isHit = $false
      foreach ($line in ($txt -split "`r?`n")) {
        $low = $line.ToLower()
        if ($low.Contains($needle) -and $low.Contains('| ctx ')) { $isHit = $true; break }
      }
      if ($isHit) { $hits += [pscustomobject]@{ el = $el; hwnd = $h } }
    }
  }
}

if ($hits.Count -eq 0) { Write-Output 'NOTFOUND'; exit 0 }
# More than one pane showing the same text means we cannot tell them apart.
# Guessing would focus the wrong session, so refuse.
if ($hits.Count -gt 1) { Write-Output 'AMBIGUOUS'; exit 0 }

$hit = $hits[0]
$raised = [SwPane]::Raise($hit.hwnd)
try { $hit.el.SetFocus() } catch { Write-Output 'NOTFOUND'; exit 0 }
# SetFocus itself can complete the switch when Raise was denied - check once more.
if (-not $raised) { $raised = [SwPane]::IsForeground($hit.hwnd) }
if ($raised) { Write-Output 'OK' } else { Write-Output 'NOFOCUS' }

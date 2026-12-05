# Bring the visible window whose title contains the given text to the foreground.
# NOTE: kept ASCII-only on purpose. Windows PowerShell 5.1 reads UTF-8 files as ANSI
# and mangles non-ASCII source, which can turn into parser errors.
# The search text arrives base64(UTF-8) encoded so it survives any console codepage.
param([Parameter(Mandatory = $true)][string]$TitleB64)

$want = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TitleB64))
if (-not $want) { Write-Output 'NOTFOUND'; exit 0 }

$sig = @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class SwFocus {
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);
  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);

  // Only windows owned by the given processes count. Without this, a browser tab or an
  // editor whose title happens to contain the session title gets pulled forward instead.
  // Returns every match, not just the first - the caller refuses to guess when
  // more than one window carries the same title.
  public static List<long> Find(string want, long[] pids) {
    var hits = new List<long>();
    var allowed = new HashSet<uint>();
    foreach (var p in pids) { allowed.Add((uint)p); }
    EnumWindows((h, l) => {
      if (IsWindowVisible(h)) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        if (allowed.Contains(pid)) {
          var sb = new StringBuilder(512);
          GetWindowTextW(h, sb, 512);
          if (sb.Length > 0 && sb.ToString().Contains(want)) { hits.Add(h.ToInt64()); }
        }
      }
      return true;
    }, IntPtr.Zero);
    return hits;
  }

  // SetForegroundWindow is denied for background processes (the server may run
  // hidden, e.g. started at logon), and it fails *silently* - so the result must
  // be verified, and on denial retried with the standard workarounds:
  // attach to the foreground thread's input queue, and tap ALT so this process
  // counts as the last input source.
  public static bool Focus(long handle) {
    var h = new IntPtr(handle);
    if (IsIconic(h)) { ShowWindow(h, 9); } // SW_RESTORE
    if (TryRaise(h)) { return true; }
    keybd_event(0xA4, 0, 0, UIntPtr.Zero); // ALT down
    keybd_event(0xA4, 0, 2, UIntPtr.Zero); // ALT up
    return TryRaise(h);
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

# Window titles look like "<marker> <session title>", so match by substring.
# Restrict the search to terminal hosts - other apps can carry the same words in a title.
$pids = @(Get-Process WindowsTerminal, conhost, OpenConsole -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty Id)
if (-not $pids -or $pids.Count -eq 0) { Write-Output 'NOTFOUND'; exit 0 }
$hits = [SwFocus]::Find($want, [long[]]$pids)
if ($hits.Count -eq 0) { Write-Output 'NOTFOUND'; exit 0 }
# Two windows with the same title mean we cannot tell them apart. Focusing the wrong
# session is worse than doing nothing, so refuse.
if ($hits.Count -gt 1) { Write-Output 'AMBIGUOUS'; exit 0 }
if ([SwFocus]::Focus($hits[0])) { Write-Output 'OK' } else { Write-Output 'NOFOCUS' }

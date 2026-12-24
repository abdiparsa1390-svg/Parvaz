$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class ParvazNative {
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static int GetScreenMetric(int i) { return GetSystemMetrics(i); }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static string GetForeground() {
    IntPtr h = GetForegroundWindow();
    System.Text.StringBuilder sb = new System.Text.StringBuilder(256);
    GetWindowText(h, sb, 256);
    return h.ToString() + ":" + sb.ToString();
  }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
  // Real injected mouse move (absolute). Some apps (WinUI Paint) only draw from real move events.
  public static void MoveAbsolute(int x, int y) {
    int vx = GetSystemMetrics(76);
    int vy = GetSystemMetrics(77);
    int vw = GetSystemMetrics(78);
    int vh = GetSystemMetrics(79);
    if (vw < 2) { vw = GetSystemMetrics(0); vx = 0; }
    if (vh < 2) { vh = GetSystemMetrics(1); vy = 0; }
    double fx = (double)(x - vx) * 65535.0 / (double)(vw - 1);
    double fy = (double)(y - vy) * 65535.0 / (double)(vh - 1);
    if (fx < 0) fx = 0; if (fx > 65535) fx = 65535;
    if (fy < 0) fy = 0; if (fy > 65535) fy = 65535;
    mouse_event(0x8000u | 0x0001u | 0x4000u, (uint)Math.Round(fx), (uint)Math.Round(fy), 0, UIntPtr.Zero);
  }
}
// Low-level input guard: blocks physical mouse/keyboard while the agent is in control.
// Injected events (from this daemon) pass through, and the Pause key always releases the guard.
public static class ParvazGuard {
  private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
  [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG lpMsg);
  [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG lpMsg);
  [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] private static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("kernel32.dll")] private static extern ulong GetTickCount64();
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] private struct MSG {
    public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam;
    public uint time; public int ptX; public int ptY;
  }
  private static IntPtr kbHook = IntPtr.Zero;
  private static IntPtr mouseHook = IntPtr.Zero;
  private static Thread th = null;
  private static uint thId = 0;
  private static volatile bool active = false;
  private static volatile int deadline = 0;
  public static volatile int LastMsg = 0;
  public static volatile int LastFlags = 0;
  public static volatile int BlockedCount = 0;
  private static readonly HookProc proc = Hook;
  private const int WH_KEYBOARD_LL = 13;
  private const int WH_MOUSE_LL = 14;
  private const uint WM_QUIT = 0x0012;

  public static bool Active {
    get {
      if (active && unchecked((int)GetTickCount64()) > deadline) active = false;
      return active;
    }
  }

  public static void Arm(int ttlMs) {
    if (ttlMs < 300) ttlMs = 300;
    if (ttlMs > 180000) ttlMs = 180000;
    int now = unchecked((int)GetTickCount64());
    deadline = now + ttlMs;
    active = true;
    if (th == null) {
      th = new Thread(Loop);
      th.IsBackground = true;
      th.Start();
      // Wait briefly for the hook thread to install the hooks.
      for (int i = 0; i < 50 && thId == 0; i++) Thread.Sleep(10);
    }
  }

  public static void Release() {
    active = false;
    deadline = 0;
  }

  private static void Loop() {
    thId = GetCurrentThreadId();
    IntPtr mod = GetModuleHandle(Process.GetCurrentProcess().MainModule.ModuleName);
    kbHook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, mod, 0);
    mouseHook = SetWindowsHookEx(WH_MOUSE_LL, proc, mod, 0);
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref m);
      DispatchMessage(ref m);
    }
    if (kbHook != IntPtr.Zero) { UnhookWindowsHookEx(kbHook); kbHook = IntPtr.Zero; }
    if (mouseHook != IntPtr.Zero) { UnhookWindowsHookEx(mouseHook); mouseHook = IntPtr.Zero; }
  }

  private static IntPtr Hook(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      if (!active || unchecked((int)GetTickCount64()) > deadline) {
        active = false;
      } else {
        int msg = wParam.ToInt32();
        // Keyboard messages
        if (msg == 0x0100 || msg == 0x0101 || msg == 0x0104 || msg == 0x0105) {
          int vk = Marshal.ReadInt32(lParam);
          if (vk == 0x13) { active = false; return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam); }
          int flags = Marshal.ReadInt32(lParam, 8);
          LastMsg = msg; LastFlags = flags;
          if ((flags & 0x10) == 0) { BlockedCount++; return (IntPtr)1; }
        } else if (msg >= 0x0200 && msg <= 0x020E) {
          // Mouse messages
          int flags = Marshal.ReadInt32(lParam, 12);
          LastMsg = msg; LastFlags = flags;
          if ((flags & 0x01) == 0) { BlockedCount++; return (IntPtr)1; }
        }
      }
    }
    return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
  }
}
"@

[void][ParvazNative]::SetProcessDPIAware()

$script:ExtKeys = @(0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x90, 0xA3, 0xA5)
$script:VkMap = @{
  'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B; 'space' = 0x20;
  'backspace' = 0x08; 'delete' = 0x2E; 'del' = 0x2E; 'insert' = 0x2D; 'ins' = 0x2D;
  'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27;
  'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22;
  'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B; 'windows' = 0x5B;
  'capslock' = 0x14; 'printscreen' = 0x2C; 'pause' = 0x13;
  'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73; 'f5' = 0x74; 'f6' = 0x75;
  'f7' = 0x76; 'f8' = 0x77; 'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B;
  'minus' = 0xBD; 'plus' = 0xBB; 'comma' = 0xBC; 'period' = 0xBE; 'slash' = 0xBF;
  'backtick' = 0xC0; 'semicolon' = 0xBA; 'quote' = 0xDE;
  'bracketleft' = 0xDB; 'bracketright' = 0xDD; 'backslash' = 0xDC
}

function Key-Down([int]$vk) {
  $scan = [byte]([ParvazNative]::MapVirtualKey([uint32]$vk, 0))
  $flags = 0
  if ($script:ExtKeys -contains $vk) { $flags = 1 }
  [ParvazNative]::keybd_event([byte]$vk, $scan, [uint32]$flags, [UIntPtr]::Zero)
}
function Key-Up([int]$vk) {
  $scan = [byte]([ParvazNative]::MapVirtualKey([uint32]$vk, 0))
  $flags = 2
  if ($script:ExtKeys -contains $vk) { $flags = 3 }
  [ParvazNative]::keybd_event([byte]$vk, $scan, [uint32]$flags, [UIntPtr]::Zero)
}
function Resolve-Vk([string]$name) {
  $n = $name.Trim().ToLowerInvariant()
  if ($script:VkMap.ContainsKey($n)) { return [int]$script:VkMap[$n] }
  if ($n.Length -eq 1 -and $n -match '[a-z0-9]') { return [int][char]::ToUpper($n[0]) }
  throw "Unknown key: $name"
}
function Get-ButtonFlags([string]$btn) {
  $b = if ($btn) { $btn.ToLowerInvariant() } else { 'left' }
  if ($b -eq 'right') { return @(0x0008, 0x0010) }
  if ($b -eq 'middle') { return @(0x0020, 0x0040) }
  return @(0x0002, 0x0004)
}

function Find-PaintWindow {
  $p = Get-Process mspaint -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) {
    Start-Process -FilePath 'mspaint'
    for ($i = 0; $i -lt 48; $i++) {
      Start-Sleep -Milliseconds 250
      $p = Get-Process mspaint -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
      if ($p) { break }
    }
    # Fresh Paint needs extra time to finish loading before it accepts mouse input.
    if ($p) { Start-Sleep -Milliseconds 3500 }
  }
  if (-not $p) { throw 'Paint window not found.' }
  return $p
}

function Prepare-Paint {
  $p = Find-PaintWindow
  $hwnd = $p.MainWindowHandle
  [void][ParvazNative]::ShowWindow($hwnd, 3)
  Start-Sleep -Milliseconds 500
  [void][ParvazNative]::SetForegroundWindow($hwnd)
  Start-Sleep -Milliseconds 700
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if (-not $root) { throw 'Paint window is not ready.' }
  $aidCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'PencilTool')
  $pencil = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $aidCond)
  if ($pencil) {
    $r = $pencil.Current.BoundingRectangle
    if ($r.Width -gt 0 -and $r.Height -gt 0) {
      $cx = [int]($r.X + $r.Width / 2)
      $cy = [int]($r.Y + $r.Height / 2)
      [void][ParvazNative]::SetCursorPos($cx, $cy)
      Start-Sleep -Milliseconds 40
      [ParvazNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 25
      [ParvazNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 180
    }
  }
  $canvasCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'image')
  $canvas = $null
  $b = $null
  for ($t = 0; $t -lt 30; $t++) {
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
      if ($root) { $canvas = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $canvasCond) }
      if ($canvas) {
        $b = $canvas.Current.BoundingRectangle
        if ($b.Width -ge 200 -and $b.Height -ge 150) { break }
      }
    } catch {}
    Start-Sleep -Milliseconds 400
  }
  if (-not $canvas) { throw 'Paint canvas not found.' }
  if ($null -eq $b -or $b.Width -lt 200 -or $b.Height -lt 150) {
    Reset-PaintCanvas $root $hwnd
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $canvas = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $canvasCond)
    if ($canvas) { $b = $canvas.Current.BoundingRectangle }
  }
  if (-not $canvas -or $null -eq $b -or $b.Width -lt 200 -or $b.Height -lt 150) { throw 'Paint canvas bounds are not ready.' }
  return @{ x = [int]$b.X; y = [int]$b.Y; w = [int]$b.Width; h = [int]$b.Height; root = $root }
}

function Reset-PaintCanvas($root, $hwnd) {
  # A saved session can have a tiny or broken canvas; resize it back to a normal sketch size.
  $nameCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Resize and skew')
  $btn = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $nameCond)
  if ($btn) {
    try { $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {}
  } else {
    try { [ParvazNative]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [ParvazNative]::keybd_event(0x57, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [ParvazNative]::keybd_event(0x57, 0, 2, [UIntPtr]::Zero); [ParvazNative]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero) } catch {}
  }
  Start-Sleep -Milliseconds 900
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $pxCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Pixels')
  $px = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $pxCond)
  if ($px) {
    try { $px.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() } catch {}
    Start-Sleep -Milliseconds 250
  }
  $aidToggle = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'MaintainAspectRatioButton')
  $tog = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $aidToggle)
  if ($tog) {
    try {
      $tp = $tog.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
      if ($tp.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) { $tp.Toggle(); Start-Sleep -Milliseconds 200 }
    } catch {}
  }
  $hCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'HorizontalResizeTextBox')
  $vCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'VerticalResizeTextBox')
  $he = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $hCond)
  $ve = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $vCond)
  if ($he) { try { $he.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('1100') } catch {} }
  Start-Sleep -Milliseconds 250
  if ($ve) { try { $ve.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('620') } catch {} }
  Start-Sleep -Milliseconds 350
  $okCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'PrimaryButton')
  $ok = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $okCond)
  if ($ok) { try { $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {} }
  Start-Sleep -Milliseconds 900
}

function Get-PaintPalette($root) {
  $map = @{}
  $ctCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
  $items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $ctCond)
  foreach ($it in $items) {
    $n = [string]$it.Current.Name
    if (-not $n) { continue }
    $r = $it.Current.BoundingRectangle
    if ($r.Width -le 0 -or $r.Height -le 0) { continue }
    $key = $n.Trim().ToLowerInvariant()
    $map[$key] = @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
  }
  return $map
}

function Select-PaintColor($palette, [string]$color) {
  if (-not $color) { return }
  $want = $color.Trim().ToLowerInvariant() -replace '[ _-]', ''
  $aliases = @{
    'grey' = 'gray'; 'darkred' = 'darkred'; 'maroon' = 'darkred'; 'blue' = 'indigo'; 'darkblue' = 'indigo';
    'skyblue' = 'turquoise'; 'cyan' = 'turquoise'; 'violet' = 'purple'; 'pink' = 'rose'; 'tan' = 'brown';
    'darkbrown' = 'brown'; 'khaki' = 'gold'; 'darkgreen' = 'green'; 'lightblue' = 'lightturquoise'
  }
  if ($aliases.ContainsKey($want)) { $want = $aliases[$want] }
  if (-not $palette.ContainsKey($want)) { return }
  $pt = $palette[$want]
  [void][ParvazNative]::SetCursorPos($pt[0], $pt[1])
  Start-Sleep -Milliseconds 30
  [ParvazNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [ParvazNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120
}

function Invoke-ParvazAction([string]$json) {
  $a = $json | ConvertFrom-Json
  $action = [string]$a.action
  switch ($action) {
    'mouse_move' {
      $x = [int]$a.x; $y = [int]$a.y
      if (-not [ParvazNative]::SetCursorPos($x, $y)) { throw 'SetCursorPos failed.' }
      "mouse moved to ($x, $y)"
    }
    'mouse_click' {
      if ($null -ne $a.x -and $null -ne $a.y) {
        [void][ParvazNative]::SetCursorPos([int]$a.x, [int]$a.y)
        Start-Sleep -Milliseconds 40
      }
      $btn = if ($a.button) { [string]$a.button } else { 'left' }
      $count = if ($a.count) { [int]$a.count } else { 1 }
      $f = Get-ButtonFlags $btn
      for ($i = 0; $i -lt $count; $i++) {
        [ParvazNative]::mouse_event([uint32]$f[0], 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 25
        [ParvazNative]::mouse_event([uint32]$f[1], 0, 0, 0, [UIntPtr]::Zero)
        if ($i -lt ($count - 1)) { Start-Sleep -Milliseconds 80 }
      }
      "clicked $btn ($count time(s))"
    }
    'mouse_down' {
      if ($null -ne $a.x -and $null -ne $a.y) {
        [void][ParvazNative]::SetCursorPos([int]$a.x, [int]$a.y)
        Start-Sleep -Milliseconds 30
      }
      $f = Get-ButtonFlags ([string]$a.button)
      [ParvazNative]::mouse_event([uint32]$f[0], 0, 0, 0, [UIntPtr]::Zero)
      "mouse down"
    }
    'mouse_up' {
      $f = Get-ButtonFlags ([string]$a.button)
      [ParvazNative]::mouse_event([uint32]$f[1], 0, 0, 0, [UIntPtr]::Zero)
      "mouse up"
    }
    'draw_path' {
      $pts = @()
      foreach ($p in @($a.points)) {
        if ($null -eq $p) { continue }
        if ($p -is [array] -or $p -is [System.Collections.IList]) {
          if ($p.Count -ge 2) { $pts += ,@([int]$p[0], [int]$p[1]) }
        } elseif ($null -ne $p.x -and $null -ne $p.y) {
          $pts += ,@([int]$p.x, [int]$p.y)
        }
      }
      if ($pts.Count -lt 2) { throw 'draw_path needs at least 2 points.' }
      $stepMs = 6
      if ($null -ne $a.stepMs) { $stepMs = [int]$a.stepMs }
      if ($stepMs -lt 1) { $stepMs = 1 }
      if ($stepMs -gt 60) { $stepMs = 60 }
      $holdMs = 40
      if ($null -ne $a.holdMs) { $holdMs = [int]$a.holdMs }
      $f = Get-ButtonFlags ([string]$a.button)
      [void][ParvazNative]::SetCursorPos($pts[0][0], $pts[0][1])
      Start-Sleep -Milliseconds 30
      [ParvazNative]::mouse_event([uint32]$f[0], 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 25
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $budgetMs = 9000
      for ($i = 1; $i -lt $pts.Count; $i++) {
        if ($sw.ElapsedMilliseconds -gt $budgetMs) { break }
        $x0 = $pts[$i - 1][0]; $y0 = $pts[$i - 1][1]
        $x1 = $pts[$i][0]; $y1 = $pts[$i][1]
        $dx = $x1 - $x0; $dy = $y1 - $y0
        $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
        $steps = [Math]::Max(1, [int][Math]::Ceiling($dist / 7.0))
        if ($steps -gt 120) { $steps = 120 }
        for ($s = 1; $s -le $steps; $s++) {
          $nx = [int][Math]::Round($x0 + ($dx * $s / $steps))
          $ny = [int][Math]::Round($y0 + ($dy * $s / $steps))
          [ParvazNative]::MoveAbsolute($nx, $ny)
          if ($stepMs -gt 0) { Start-Sleep -Milliseconds $stepMs }
          if ($sw.ElapsedMilliseconds -gt $budgetMs) { break }
        }
      }
      if ($holdMs -gt 0) { Start-Sleep -Milliseconds $holdMs }
      [ParvazNative]::mouse_event([uint32]$f[1], 0, 0, 0, [UIntPtr]::Zero)
      "drew path with $($pts.Count) points"
    }
    'mouse_scroll' {
      if ($null -ne $a.x -and $null -ne $a.y) {
        [void][ParvazNative]::SetCursorPos([int]$a.x, [int]$a.y)
        Start-Sleep -Milliseconds 40
      }
      $amount = [int]$a.amount
      [ParvazNative]::mouse_event(0x0800, 0, 0, [int]($amount * 120), [UIntPtr]::Zero)
      "scrolled ($amount)"
    }
    'mouse_position' {
      $p = [System.Windows.Forms.Cursor]::Position
      $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
      "cursor=$($p.X),$($p.Y) screen=$($vs.Width)x$($vs.Height) origin=$($vs.X),$($vs.Y)"
    }
    'type_text' {
      $text = [string]$a.text
      if (-not $text) { throw 'Empty text.' }
      Set-Clipboard -Value $text
      Start-Sleep -Milliseconds 70
      Key-Down 0x11
      Key-Down 0x56
      Start-Sleep -Milliseconds 25
      Key-Up 0x56
      Key-Up 0x11
      "typed $($text.Length) chars"
    }
    'key_press' {
      $keys = [string]$a.keys
      $parts = $keys.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ }
      $vks = @()
      foreach ($part in $parts) { $vks += (Resolve-Vk $part) }
      foreach ($vk in $vks) { Key-Down $vk; Start-Sleep -Milliseconds 20 }
      $rev = @($vks)
      [array]::Reverse($rev)
      foreach ($vk in $rev) { Key-Up $vk; Start-Sleep -Milliseconds 20 }
      "pressed keys: $keys"
    }
    'screenshot' {
      $out = [string]$a.path
      $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $bmp = New-Object System.Drawing.Bitmap $vs.Width, $vs.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.CopyFromScreen($vs.Location, [System.Drawing.Point]::Empty, $vs.Size)
        $dir = Split-Path -Parent $out
        if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
      } finally {
        $g.Dispose()
        $bmp.Dispose()
      }
      "saved: $out"
    }
    'open_app' {
      $target = [string]$a.target
      if (-not $target) { throw 'Empty app name.' }
      Start-Process -FilePath $target
      "opened app: $target"
    }
    'open_url' {
      $url = [string]$a.url
      Start-Process $url
      "opened url: $url"
    }
    'delay' {
      $ms = [int]$a.ms
      if ($ms -lt 0) { $ms = 0 }
      if ($ms -gt 10000) { $ms = 10000 }
      Start-Sleep -Milliseconds $ms
      "waited $ms ms"
    }
    'paint_prepare' {
      $c = Prepare-Paint
      "paint canvas=$($c.x),$($c.y) $($c.w)x$($c.h)"
    }
    'paint_draw' {
      $c = Prepare-Paint
      $root = $c.root
      $palette = Get-PaintPalette $root
      $strokes = @($a.strokes)
      if ($strokes.Count -eq 0) { throw 'No strokes given.' }
      $x0 = $c.x; $y0 = $c.y; $cw = $c.w; $ch = $c.h
      $scale = 1.0
      if ($null -ne $a.scale) { $scale = [double]$a.scale }
      if ($scale -lt 0.2) { $scale = 0.2 }
      if ($scale -gt 1.0) { $scale = 1.0 }
      $stepMs = 4
      if ($null -ne $a.stepMs) { $stepMs = [int]$a.stepMs }
      if ($stepMs -lt 1) { $stepMs = 1 }
      if ($stepMs -gt 30) { $stepMs = 30 }
      $lastColor = ''
      $drawn = 0
      $ptsTotal = 0
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $budgetMs = 60000
      foreach ($s in $strokes) {
        if ($sw.ElapsedMilliseconds -gt $budgetMs) { break }
        $color = [string]$s.color
        if ($color -and $color.ToLowerInvariant() -ne $lastColor) {
          Select-PaintColor $palette $color
          Start-Sleep -Milliseconds 120
          $lastColor = $color.ToLowerInvariant()
        }
        $raw = @($s.points)
        $pts = @()
        $maxPts = [Math]::Max(2, [int]($raw.Count * $scale))
        if ($raw.Count -eq 1) { throw 'Each stroke needs at least 2 points.' }
        for ($j = 0; $j -lt $maxPts; $j++) {
          $idx = [int][Math]::Floor($j * $raw.Count / $maxPts)
          if ($idx -ge $raw.Count) { $idx = $raw.Count - 1 }
          $p = $raw[$idx]
          $nx = 0.0; $ny = 0.0
          if ($p -is [array] -or $p -is [System.Collections.IList]) { $nx = [double]$p[0]; $ny = [double]$p[1] }
          else { $nx = [double]$p.x; $ny = [double]$p.y }
          if ($nx -lt 0) { $nx = 0 } elseif ($nx -gt 1) { $nx = 1 }
          if ($ny -lt 0) { $ny = 0 } elseif ($ny -gt 1) { $ny = 1 }
          # Keep a margin from the canvas borders so strokes never grab a resize handle.
          $pad = 14
          $px = $x0 + $pad + [int][Math]::Round($nx * ($cw - $pad * 2))
          $py = $y0 + $pad + [int][Math]::Round($ny * ($ch - $pad * 2))
          $pts += ,@($px, $py)
        }
        if ($pts.Count -lt 2) { continue }
        # A real injected move to the start point is required: WinUI Paint ignores a pure warp.
        [ParvazNative]::MoveAbsolute($pts[0][0], $pts[0][1])
        Start-Sleep -Milliseconds 110
        [ParvazNative]::MoveAbsolute($pts[0][0], $pts[0][1])
        Start-Sleep -Milliseconds 70
        [ParvazNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 90
        $nx0 = $pts[0][0] + 2
        if ($nx0 -ge $cw) { $nx0 = $pts[0][0] }
        [ParvazNative]::MoveAbsolute($nx0, $pts[0][1])
        Start-Sleep -Milliseconds 35
        for ($i = 1; $i -lt $pts.Count; $i++) {
          if ($sw.ElapsedMilliseconds -gt $budgetMs) { break }
          $ax = $pts[$i - 1][0]; $ay = $pts[$i - 1][1]
          $bx = $pts[$i][0]; $by = $pts[$i][1]
          $dx = $bx - $ax; $dy = $by - $ay
          $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
          $steps = [Math]::Max(1, [int][Math]::Ceiling($dist / 7.0))
          if ($steps -gt 140) { $steps = 140 }
          for ($k = 1; $k -le $steps; $k++) {
            $qx = [int][Math]::Round($ax + ($dx * $k / $steps))
            $qy = [int][Math]::Round($ay + ($dy * $k / $steps))
            [ParvazNative]::MoveAbsolute($qx, $qy)
            if ($stepMs -gt 0) { Start-Sleep -Milliseconds $stepMs }
          }
          $ptsTotal++
        }
        Start-Sleep -Milliseconds 70
        [ParvazNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 110
        $drawn++
      }
      "painted $drawn strokes on canvas $($cw)x$($ch) in $($sw.ElapsedMilliseconds) ms"
    }
    'guard_on' {
      $ttl = 15000
      if ($null -ne $a.ttlMs) { $ttl = [int]$a.ttlMs }
      [ParvazGuard]::Arm($ttl)
      "guard armed for $ttl ms"
    }
    'guard_off' {
      [ParvazGuard]::Release()
      "guard released"
    }
    'guard_state' {
      "active=$([ParvazGuard]::Active)"
    }
    'raw_drag2' {
      $x1 = [int]$a.x1; $y1 = [int]$a.y1; $x2 = [int]$a.x2
      if ($a.color) {
        $p0 = Get-Process mspaint -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
        if ($p0) {
          $r0 = [System.Windows.Automation.AutomationElement]::FromHandle($p0.MainWindowHandle)
          $pal = Get-PaintPalette $r0
          Select-PaintColor $pal ([string]$a.color)
        }
      }
      [ParvazNative]::MoveAbsolute($x1, $y1)
      Start-Sleep -Milliseconds 120
      [ParvazNative]::MoveAbsolute($x1, $y1)
      Start-Sleep -Milliseconds 80
      [ParvazNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 100
      [ParvazNative]::MoveAbsolute($x1 + 3, $y1)
      Start-Sleep -Milliseconds 40
      for ($x = $x1 + 3; $x -le $x2; $x += 6) {
        [ParvazNative]::MoveAbsolute($x, $y1)
        Start-Sleep -Milliseconds 12
      }
      Start-Sleep -Milliseconds 80
      [ParvazNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 100
      "dragged2 $x1,$y1 to $x2,$y1"
    }
    'raw_drag' {
      $x1 = [int]$a.x1; $y1 = [int]$a.y1; $x2 = [int]$a.x2
      if ($a.color) {
        $p0 = Get-Process mspaint -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
        if ($p0) {
          $r0 = [System.Windows.Automation.AutomationElement]::FromHandle($p0.MainWindowHandle)
          $pal = Get-PaintPalette $r0
          Select-PaintColor $pal ([string]$a.color)
        }
      }
      [void][ParvazNative]::SetCursorPos($x1, $y1)
      Start-Sleep -Milliseconds 80
      [ParvazNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 80
      for ($x = $x1; $x -le $x2; $x += 8) {
        [ParvazNative]::MoveAbsolute($x, $y1)
        Start-Sleep -Milliseconds 10
      }
      Start-Sleep -Milliseconds 60
      [ParvazNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
      "dragged $x1,$y1 to $x2,$y1"
    }
    'paint_state' {
      $p1 = Get-Process mspaint -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
      $list = @()
      foreach ($pp in $p1) { $list += "$($pp.Id):$($pp.MainWindowHandle):$($pp.MainWindowTitle)" }
      $fg = [ParvazNative]::GetForeground()
      "paint=[$($list -join ' | ')] fg=$fg cursor=$([System.Windows.Forms.Cursor]::Position.X),$([System.Windows.Forms.Cursor]::Position.Y)"
    }
    'screen_info' {
      $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $p = [System.Windows.Forms.Cursor]::Position
      $si = "cursor=$($p.X),$($p.Y) vs=$($vs.X),$($vs.Y),$($vs.Width),$($vs.Height) cx=$([ParvazNative]::GetScreenMetric(0)) cy=$([ParvazNative]::GetScreenMetric(1)) vw=$([ParvazNative]::GetScreenMetric(78)) vh=$([ParvazNative]::GetScreenMetric(79))"
      if ($null -ne $a.moveToX -and $null -ne $a.moveToY) {
        [ParvazNative]::MoveAbsolute([int]$a.moveToX, [int]$a.moveToY)
        Start-Sleep -Milliseconds 80
        $p2 = [System.Windows.Forms.Cursor]::Position
        $si += " after=$($p2.X),$($p2.Y)"
      }
      $si
    }
    'guard_debug' {
      "lastMsg=$([ParvazGuard]::LastMsg) lastFlags=$([ParvazGuard]::LastFlags) blocked=$([ParvazGuard]::BlockedCount) active=$([ParvazGuard]::Active)"
    }
    default { throw "Unknown action: $action" }
  }
}

# One-shot mode (used as a fallback): arguments arrive in PARVAZ_ARGS.
if ($env:PARVAZ_ARGS) {
  Invoke-ParvazAction $env:PARVAZ_ARGS
  exit 0
}

# Daemon mode: keep this PowerShell process alive and handle one JSON request per line.
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }
  try {
    $out = Invoke-ParvazAction $line
    $resp = @{ ok = $true; out = [string]$out } | ConvertTo-Json -Compress
  } catch {
    $resp = @{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
  }
  [Console]::Out.WriteLine($resp)
  [Console]::Out.Flush()
}

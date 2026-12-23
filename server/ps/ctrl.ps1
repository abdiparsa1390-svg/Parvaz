$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ParvazNative {
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);
}
"@

$script:ExtKeys = @(0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x90, 0xA3, 0xA5)
$script:VkMap = @{
  'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B; 'space' = 0x20;
  'backspace' = 0x08; 'delete' = 0x2E; 'del' = 0x2E; 'insert' = 0x2D; 'ins' = 0x2D;
  'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27;
  'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22;
  'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B; 'windows' = 0x5B;
  'capslock' = 0x14; 'printscreen' = 0x2C;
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
      $down = 0x0002; $up = 0x0004
      if ($btn -eq 'right') { $down = 0x0008; $up = 0x0010 }
      elseif ($btn -eq 'middle') { $down = 0x0020; $up = 0x0040 }
      for ($i = 0; $i -lt $count; $i++) {
        [ParvazNative]::mouse_event([uint32]$down, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 25
        [ParvazNative]::mouse_event([uint32]$up, 0, 0, 0, [UIntPtr]::Zero)
        if ($i -lt ($count - 1)) { Start-Sleep -Milliseconds 80 }
      }
      "clicked $btn ($count time(s))"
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

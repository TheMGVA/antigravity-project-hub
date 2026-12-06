param(
  [Parameter(Mandatory=$true)][string]$DataDir,
  [int]$ParentPid = 0
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Enforce singleton tray process across daemon restarts
$mutex = New-Object System.Threading.Mutex($false, "Local\AntigravityProjectHubTray")
$acquired = $false
try {
  $acquired = $mutex.WaitOne(0, $false)
} catch [System.Threading.AbandonedMutexException] {
  $acquired = $true
}
if (-not $acquired) {
  exit 0
}

Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

public static class HubTrayNative {
  [StructLayout(LayoutKind.Sequential)]
  public struct FLASHWINFO {
    public uint cbSize;
    public IntPtr hwnd;
    public uint dwFlags;
    public uint uCount;
    public uint dwTimeout;
  }

  public const uint FLASHW_ALL = 3;
  public const uint FLASHW_TIMERNOFG = 12;
  public const int SW_RESTORE = 9;

  [DllImport("user32.dll")]
  public static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Auto)]
  public static extern bool DestroyIcon(IntPtr handle);

  public static void FlashHwnd(IntPtr hwnd, uint count, bool forceForeground) {
    if (hwnd == IntPtr.Zero) return;
    var fi = new FLASHWINFO {
      cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO)),
      hwnd = hwnd,
      dwFlags = forceForeground ? FLASHW_ALL : (FLASHW_ALL | FLASHW_TIMERNOFG),
      uCount = count,
      dwTimeout = 0
    };
    FlashWindowEx(ref fi);
  }

  public static void ActivateHwnd(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return;
    if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
    SetForegroundWindow(hwnd);
  }

  public static Icon CreateBadgeIcon(Color bg, Color ring, string badgeText) {
    using (var bmp = new Bitmap(32, 32))
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      g.Clear(Color.Transparent);

      using (var brush = new SolidBrush(bg)) {
        g.FillEllipse(brush, 2, 2, 28, 28);
      }
      using (var pen = new Pen(ring, 2.5f)) {
        g.DrawEllipse(pen, 2, 2, 28, 28);
      }

      if (!string.IsNullOrEmpty(badgeText)) {
        float fontSize = badgeText.Length > 1 ? 10.5f : 13.0f;
        using (var font = new Font("Segoe UI", fontSize, FontStyle.Bold, GraphicsUnit.Pixel))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
        using (var textBrush = new SolidBrush(Color.White)) {
          g.DrawString(badgeText, font, textBrush, new RectangleF(1, 2, 30, 29), sf);
        }
      }

      IntPtr hIcon = bmp.GetHicon();
      Icon temp = Icon.FromHandle(hIcon);
      Icon cloned = (Icon)temp.Clone();
      temp.Dispose();
      DestroyIcon(hIcon);
      return cloned;
    }
  }
}
"@ -ReferencedAssemblies System.Windows.Forms, System.Drawing

$statePath = Join-Path $DataDir "overlay-state.json"
$prefsPath = Join-Path $DataDir "overlay-prefs.json"

function Get-AntigravityHwnds {
  $all = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
  $exact = @($all | Where-Object { $_.ProcessName -match '^antigravity$' })
  if ($exact.Count -gt 0) {
    return @($exact | ForEach-Object { $_.MainWindowHandle })
  }
  $fallback = @($all | Where-Object { $_.ProcessName -match 'antigravity' -or $_.MainWindowTitle -match 'Antigravity' })
  return @($fallback | ForEach-Object { $_.MainWindowHandle })
}

function Get-NormalizedPrefs($raw) {
  $vis = $true
  $mut = $false
  if ($raw) {
    if ($null -ne $raw.PSObject.Properties['visible']) { $vis = [bool]$raw.visible }
    if ($null -ne $raw.PSObject.Properties['muted']) { $mut = [bool]$raw.muted }
  }
  return [PSCustomObject]@{ visible = $vis; muted = $mut }
}

function Truncate-Safe([string]$text, [int]$maxLen) {
  if (-not $text) { return "" }
  if ($text.Length -le $maxLen) { return $text }
  $cut = [Math]::Max(0, $maxLen - 3)
  if ($cut -gt 0 -and [char]::IsHighSurrogate($text[$cut - 1])) { $cut -= 1 }
  return $text.Substring(0, $cut) + "..."
}

function Save-Json($path, $obj) {
  try {
    $json = ($obj | ConvertTo-Json -Depth 4) + "`n"
    $tmp = "$path.tmp.$PID.$([System.Guid]::NewGuid().ToString('N').Substring(0,6))"
    [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tmp -Destination $path -Force
  } catch {
    try {
      if ($tmp -and (Test-Path -LiteralPath $tmp)) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    } catch {}
  }
}

function Load-Json($path) {
  if (-not (Test-Path $path)) { return $null }
  try {
    return Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return $null
  }
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Visible = $true
$script:iconCache = @{}
$script:currentIcon = $null

function Set-TrayIcon($bg, $ring, $badge) {
  $key = "$($bg.ToArgb())|$($ring.ToArgb())|$badge"
  if (-not $script:iconCache.ContainsKey($key)) {
    if ($script:iconCache.Count -ge 24) {
      foreach ($k in @($script:iconCache.Keys)) {
        $ic = $script:iconCache[$k]
        if ($ic -and ($ic -ne $script:currentIcon)) {
          try { $ic.Dispose() } catch {}
          $script:iconCache.Remove($k)
        }
      }
    }
    $script:iconCache[$key] = [HubTrayNative]::CreateBadgeIcon($bg, $ring, $badge)
  }
  $next = $script:iconCache[$key]
  if ($script:currentIcon -ne $next) {
    $tray.Icon = $next
    $script:currentIcon = $next
  }
}

Set-TrayIcon ([System.Drawing.Color]::FromArgb(39, 39, 42)) ([System.Drawing.Color]::FromArgb(148, 163, 184)) "P"
$tray.Text = "Project Hub · 空闲"

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miStatus = $menu.Items.Add("状态：Project Hub · 空闲")
$miStatus.Enabled = $false
$menu.Items.Add("-") | Out-Null
$miOpen = $menu.Items.Add("打开 Antigravity")
$miMute = $menu.Items.Add("静音提示音")
$miHide = $menu.Items.Add("隐藏任务栏图标（保留 Toast）")
$tray.ContextMenuStrip = $menu

$appCtx = New-Object System.Windows.Forms.ApplicationContext

$activateAction = {
  $hwnds = Get-AntigravityHwnds
  if ($hwnds.Count -gt 0 -and $hwnds[0] -ne [IntPtr]::Zero) {
    [HubTrayNative]::ActivateHwnd($hwnds[0])
  }
}

$miOpen.Add_Click($activateAction)
$tray.Add_MouseClick({
  param($s, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
    & $activateAction
  }
})

$miMute.Add_Click({
  $prefs = Get-NormalizedPrefs (Load-Json $prefsPath)
  $prefs.muted = -not [bool]$prefs.muted
  Save-Json $prefsPath $prefs
  $miMute.Text = if ($prefs.muted) { "恢复提示音" } else { "静音提示音" }
})

$miHide.Add_Click({
  $prefs = Get-NormalizedPrefs (Load-Json $prefsPath)
  $prefs.visible = $false
  Save-Json $prefsPath $prefs
  $tray.Visible = $false
  $appCtx.ExitThread()
})

$initState = Load-Json $statePath
$initFresh = $false
if ($initState -and $initState.updatedAt) {
  try {
    $dt = [DateTimeOffset]::Parse([string]$initState.updatedAt)
    $ageMs = ([DateTimeOffset]::UtcNow - $dt).TotalMilliseconds
    if ($ageMs -ge -5000 -and $ageMs -le 5000) { $initFresh = $true }
  } catch {}
}
$rawFlashSeq = if ($initState -and $initState.flashSeq) { [int]$initState.flashSeq } else { 0 }
$rawBalloonSeq = if ($initState -and $initState.balloonSeq) { [int]$initState.balloonSeq } else { 0 }
$script:lastFlashSeq = if ($initFresh -and $rawFlashSeq -gt 0) { $rawFlashSeq - 1 } else { $rawFlashSeq }
$script:lastBalloonSeq = if ($initFresh -and $rawBalloonSeq -gt 0) { $rawBalloonSeq - 1 } else { $rawBalloonSeq }
$script:lastSig = ""
$script:pulseTick = $false
$script:tickCounter = 0
$script:scriptPath = $MyInvocation.MyCommand.Path
$script:scriptMtime = if ($script:scriptPath -and (Test-Path $script:scriptPath)) { (Get-Item $script:scriptPath).LastWriteTimeUtc.Ticks } else { 0 }

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 900

$timer.Add_Tick({
  $script:tickCounter += 1

  # Exit cleanly if parent hub-daemon process died unexpectedly (prevents orphan tray icon)
  if ($ParentPid -gt 1 -and ($script:tickCounter % 5 -eq 0)) {
    $parentAlive = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
    if (-not $parentAlive) {
      $tray.Visible = $false
      $appCtx.ExitThread()
      return
    }
  }

  # Self-exit cleanly if overlay.ps1 was updated on disk so daemon restarts the newest version
  if ($script:scriptPath -and (Test-Path $script:scriptPath)) {
    $curMtime = (Get-Item $script:scriptPath).LastWriteTimeUtc.Ticks
    if ($curMtime -ne $script:scriptMtime) {
      $tray.Visible = $false
      $appCtx.ExitThread()
      return
    }
  }

  $prefsRaw = Load-Json $prefsPath
  $prefs = Get-NormalizedPrefs $prefsRaw
  if ($prefsRaw -and ($prefs.visible -eq $false)) {
    $tray.Visible = $false
    $appCtx.ExitThread()
    return
  }
  $miMute.Text = if ($prefs.muted) { "恢复提示音" } else { "静音提示音" }

  $st = Load-Json $statePath
  if (-not $st) { return }

  $waiting = [int]$st.waitingCount
  $working = [int]$st.workingCount
  $ready = [int]$st.readyCount
  $flashSeq = [int]$st.flashSeq
  $balloonSeq = if ($st.balloonSeq) { [int]$st.balloonSeq } else { 0 }
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $isTestActive = ($st.testAlertUntilMs -and ([int64]$st.testAlertUntilMs -gt $nowMs))

  if ($flashSeq -gt $script:lastFlashSeq) {
    $script:lastFlashSeq = $flashSeq
    $hwnds = Get-AntigravityHwnds
    $forceFg = [bool]$st.forceFlash
    foreach ($hwnd in $hwnds) {
      if ($hwnd -ne [IntPtr]::Zero) {
        [HubTrayNative]::FlashHwnd($hwnd, 6, $forceFg)
      }
    }
  }

  if ($balloonSeq -gt $script:lastBalloonSeq) {
    $script:lastBalloonSeq = $balloonSeq
    if (-not $prefs.muted) {
      $bTitle = if ($st.balloonTitle) { [string]$st.balloonTitle } else { "Project Hub" }
      $bBody = if ($st.balloonBody) { [string]$st.balloonBody } else { "有新的项目状态提醒" }
      $bIcon = if ($st.balloonLevel -eq "error") {
        [System.Windows.Forms.ToolTipIcon]::Error
      } elseif ($st.balloonLevel -eq "waiting") {
        [System.Windows.Forms.ToolTipIcon]::Warning
      } else {
        [System.Windows.Forms.ToolTipIcon]::Info
      }
      try {
        $tray.ShowBalloonTip(5000, $bTitle, $bBody, $bIcon)
      } catch {}
    }
  }

  $script:pulseTick = -not $script:pulseTick
  $pulseKey = if ($waiting -gt 0 -or $isTestActive) { if ($script:pulseTick) { "1" } else { "0" } } else { "0" }
  $sig = "$waiting|$working|$ready|$isTestActive|$pulseKey|$($st.highlightText)"

  if ($sig -ne $script:lastSig) {
    $script:lastSig = $sig
    if ($waiting -gt 0 -or $isTestActive) {
      $bg = if ($script:pulseTick) { [System.Drawing.Color]::FromArgb(234, 88, 12) } else { [System.Drawing.Color]::FromArgb(180, 83, 9) }
      $ring = [System.Drawing.Color]::FromArgb(253, 224, 71)
      $badge = if ($waiting -gt 9) { "9+" } elseif ($waiting -gt 0) { "$waiting" } else { "!" }
      Set-TrayIcon $bg $ring $badge
      $hl = if ($st.highlightText) { $st.highlightText } else { "有讨论串等待您处理" }
      $tip = if ($waiting -gt 0) { "Project Hub · 待处理 $waiting · $hl" } else { "Project Hub · 测试提醒 · $hl" }
      $statusLine = if ($waiting -gt 0) { "⚠ 待处理 $waiting · $hl" } else { "🔔 测试提醒 · $hl" }
      $miStatus.Text = Truncate-Safe $statusLine 60
    } elseif ($working -gt 0) {
      $bg = [System.Drawing.Color]::FromArgb(37, 99, 235)
      $ring = [System.Drawing.Color]::FromArgb(147, 197, 253)
      $badge = if ($working -gt 9) { "9+" } else { "$working" }
      Set-TrayIcon $bg $ring $badge
      $tip = "Project Hub · 运行 $working" + $(if ($ready -gt 0) { " · 待查 $ready" } else { "" })
      $miStatus.Text = $tip
    } elseif ($ready -gt 0) {
      $bg = [System.Drawing.Color]::FromArgb(22, 163, 74)
      $ring = [System.Drawing.Color]::FromArgb(134, 239, 172)
      $badge = if ($ready -gt 9) { "9+" } else { "$ready" }
      Set-TrayIcon $bg $ring $badge
      $tip = "Project Hub · 待查收 $ready"
      $miStatus.Text = $tip
    } else {
      $bg = [System.Drawing.Color]::FromArgb(39, 39, 42)
      $ring = [System.Drawing.Color]::FromArgb(148, 163, 184)
      Set-TrayIcon $bg $ring "P"
      $tip = "Project Hub · 空闲"
      $miStatus.Text = "状态：Project Hub · 空闲"
    }
    # NotifyIcon.Text limit is 63 chars on Windows (avoid splitting UTF-16 surrogate pairs)
    $tray.Text = Truncate-Safe $tip 63
  }
})

$timer.Start()
try {
  [System.Windows.Forms.Application]::Run($appCtx)
} finally {
  $timer.Stop()
  $timer.Dispose()
  $tray.Visible = $false
  $tray.ContextMenuStrip = $null
  $tray.Dispose()
  $menu.Dispose()
  foreach ($ic in @($script:iconCache.Values)) {
    try { if ($ic) { $ic.Dispose() } } catch {}
  }
  $script:iconCache.Clear()
  $appCtx.Dispose()
  try { $mutex.ReleaseMutex() } catch {}
  $mutex.Dispose()
}

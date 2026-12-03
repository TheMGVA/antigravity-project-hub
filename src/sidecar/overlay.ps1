param(
  [Parameter(Mandatory=$true)][string]$DataDir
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

function Get-AntigravityHwnd {
  $p = Get-Process | Where-Object {
    $_.MainWindowHandle -ne [IntPtr]::Zero -and (
      $_.ProcessName -match 'antigravity' -or $_.MainWindowTitle -match 'Antigravity'
    )
  } | Select-Object -First 1
  if ($p) { return $p.MainWindowHandle }
  return [IntPtr]::Zero
}

function Save-Json($path, $obj) {
  try {
    $obj | ConvertTo-Json -Depth 4 | Set-Content -Path $path -Encoding UTF8
  } catch {}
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
$script:currentIcon = [HubTrayNative]::CreateBadgeIcon(
  [System.Drawing.Color]::FromArgb(39, 39, 42),
  [System.Drawing.Color]::FromArgb(148, 163, 184),
  "P"
)
$tray.Icon = $script:currentIcon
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
  $hwnd = Get-AntigravityHwnd
  if ($hwnd -ne [IntPtr]::Zero) { [HubTrayNative]::ActivateHwnd($hwnd) }
}

$miOpen.Add_Click($activateAction)
$tray.Add_MouseClick({
  param($s, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
    & $activateAction
  }
})

$miMute.Add_Click({
  $prefs = Load-Json $prefsPath
  if (-not $prefs) { $prefs = [PSCustomObject]@{ visible = $true; muted = $false } }
  $prefs.muted = -not [bool]$prefs.muted
  Save-Json $prefsPath $prefs
  $miMute.Text = if ($prefs.muted) { "恢复提示音" } else { "静音提示音" }
})

$miHide.Add_Click({
  $prefs = Load-Json $prefsPath
  if (-not $prefs) { $prefs = [PSCustomObject]@{ visible = $true; muted = $false } }
  $prefs.visible = $false
  Save-Json $prefsPath $prefs
  $tray.Visible = $false
  $appCtx.ExitThread()
})

function Set-TrayIcon($bg, $ring, $badge) {
  $next = [HubTrayNative]::CreateBadgeIcon($bg, $ring, $badge)
  $old = $script:currentIcon
  $tray.Icon = $next
  $script:currentIcon = $next
  if ($old) { $old.Dispose() }
}

$initState = Load-Json $statePath
$script:lastFlashSeq = if ($initState -and $initState.flashSeq) { [int]$initState.flashSeq } else { 0 }
$script:lastBalloonSeq = if ($initState -and $initState.balloonSeq) { [int]$initState.balloonSeq } else { 0 }
$script:lastSig = ""
$script:pulseTick = $false
$script:scriptPath = $MyInvocation.MyCommand.Path
$script:scriptMtime = if ($script:scriptPath -and (Test-Path $script:scriptPath)) { (Get-Item $script:scriptPath).LastWriteTimeUtc.Ticks } else { 0 }

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 900

$timer.Add_Tick({
  # Self-exit cleanly if overlay.ps1 was updated on disk so daemon restarts the newest version
  if ($script:scriptPath -and (Test-Path $script:scriptPath)) {
    $curMtime = (Get-Item $script:scriptPath).LastWriteTimeUtc.Ticks
    if ($curMtime -ne $script:scriptMtime) {
      $tray.Visible = $false
      $appCtx.ExitThread()
      return
    }
  }

  $prefs = Load-Json $prefsPath
  if ($prefs -and ($prefs.visible -eq $false)) {
    $tray.Visible = $false
    $appCtx.ExitThread()
    return
  }
  if ($prefs) {
    $miMute.Text = if ($prefs.muted) { "恢复提示音" } else { "静音提示音" }
  }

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
    $hwnd = Get-AntigravityHwnd
    if ($hwnd -ne [IntPtr]::Zero) {
      $forceFg = [bool]$st.forceFlash
      [HubTrayNative]::FlashHwnd($hwnd, 6, $forceFg)
    }
  }

  if ($balloonSeq -gt $script:lastBalloonSeq) {
    $script:lastBalloonSeq = $balloonSeq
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
      $miStatus.Text = $statusLine.Substring(0, [Math]::Min(60, $statusLine.Length))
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
    # NotifyIcon.Text limit is 63 chars on Windows
    if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 60) + "..." }
    $tray.Text = $tip
  }
})

$timer.Start()
try {
  [System.Windows.Forms.Application]::Run($appCtx)
} finally {
  $timer.Stop()
  $tray.Visible = $false
  $tray.Dispose()
  if ($script:currentIcon) { $script:currentIcon.Dispose() }
  try { $mutex.ReleaseMutex() } catch {}
  $mutex.Dispose()
}

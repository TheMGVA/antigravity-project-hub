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
using System.Drawing.Imaging;
using System.IO;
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
  public const int SM_CXSMICON = 49;

  [DllImport("user32.dll")]
  public static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern int GetSystemMetrics(int nIndex);

  [DllImport("user32.dll")]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

  [DllImport("user32.dll")]
  public static extern bool SetProcessDPIAware();

  [DllImport("user32.dll", CharSet = CharSet.Auto)]
  public static extern bool DestroyIcon(IntPtr handle);

  public static void EnableCrispDpi() {
    try {
      // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
      if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
    } catch {}
    try {
      SetProcessDPIAware();
    } catch {}
  }

  public static int GetNativeTrayIconSize() {
    try {
      int sz = GetSystemMetrics(SM_CXSMICON);
      if (sz >= 16 && sz <= 64) return sz;
    } catch {}
    return 32;
  }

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

  private static GraphicsPath CreateRoundedRectPath(RectangleF rect, float radius) {
    var path = new GraphicsPath();
    float r = Math.Min(radius, Math.Min(rect.Width, rect.Height) / 2f);
    if (r <= 0.25f) {
      path.AddRectangle(rect);
      return path;
    }
    float d = r * 2f;
    path.AddArc(rect.X, rect.Y, d, d, 180, 90);
    path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
    path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
    path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
    path.CloseFigure();
    return path;
  }

  private static void FillRoundedRect(Graphics g, Brush brush, RectangleF rect, float radius) {
    using (var path = CreateRoundedRectPath(rect, radius)) {
      g.FillPath(brush, path);
    }
  }

  public static Bitmap RenderHubTrayBitmap(int size, bool isLightTaskbar, string mode, bool pulse, string badgeText) {
    int s = Math.Max(16, Math.Min(128, size));
    var bmp = new Bitmap(s, s, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      g.Clear(Color.Transparent);

      // Clean pixel-aligned 2x2 Hub grid geometry (matching assets/logo.svg & macOS menubar)
      float pad = Math.Max(1.0f, (float)Math.Round(s * 0.08f));
      float gap = Math.Max(2.0f, (float)Math.Round(s * 0.11f));
      float cell = (s - pad * 2f - gap) / 2f;
      float r = Math.Max(1.6f, cell * 0.30f);

      Color primaryFill = isLightTaskbar ? Color.FromArgb(255, 24, 24, 27) : Color.FromArgb(255, 244, 244, 245);
      Color softFill = isLightTaskbar ? Color.FromArgb(105, 24, 24, 27) : Color.FromArgb(102, 244, 244, 245);
      Color accentTop;
      Color accentBot;

      if (mode == "waiting") {
        accentTop = pulse ? Color.FromArgb(255, 251, 146, 60) : Color.FromArgb(255, 245, 158, 11);
        accentBot = pulse ? Color.FromArgb(255, 234, 88, 12) : Color.FromArgb(255, 217, 119, 6);
      } else if (mode == "ready") {
        accentTop = Color.FromArgb(255, 52, 211, 153);
        accentBot = Color.FromArgb(255, 16, 185, 129);
      } else {
        accentTop = isLightTaskbar ? Color.FromArgb(255, 59, 130, 246) : Color.FromArgb(255, 96, 165, 250);
        accentBot = Color.FromArgb(255, 37, 99, 235);
      }

      var rTL = new RectangleF(pad, pad, cell, cell);
      var rTR = new RectangleF(pad + cell + gap, pad, cell, cell);
      var rBL = new RectangleF(pad, pad + cell + gap, cell, cell);
      var rBR = new RectangleF(pad + cell + gap, pad + cell + gap, cell, cell);

      using (var accentBrush = new LinearGradientBrush(rTL, accentTop, accentBot, LinearGradientMode.ForwardDiagonal)) {
        FillRoundedRect(g, accentBrush, rTL, r);
      }
      using (var solidBrush = new SolidBrush(primaryFill)) {
        FillRoundedRect(g, solidBrush, rTR, r);
        FillRoundedRect(g, solidBrush, rBL, r);
      }

      if (mode == "idle") {
        using (var softBrush = new SolidBrush(softFill)) {
          FillRoundedRect(g, softBrush, rBR, r);
        }
      } else {
        // Bottom-right quadrant cleanly transforms into a circular status badge (zero chipped tiles!)
        Color badgeBg;
        if (mode == "waiting") {
          badgeBg = pulse ? Color.FromArgb(255, 234, 88, 12) : Color.FromArgb(255, 217, 119, 6);
        } else if (mode == "working") {
          badgeBg = Color.FromArgb(255, 37, 99, 235);
        } else {
          badgeBg = Color.FromArgb(255, 22, 163, 74);
        }

        bool showDigit = (s >= 22) && !string.IsNullOrEmpty(badgeText);
        float expand = Math.Min(pad * 0.65f, s * 0.045f);
        float badgeDiam = cell + expand * 2f;
        float bx = rBR.X - expand * 0.4f;
        float by = rBR.Y - expand * 0.4f;
        if (bx + badgeDiam > s - 0.5f) bx = s - badgeDiam - 0.5f;
        if (by + badgeDiam > s - 0.5f) by = s - badgeDiam - 0.5f;

        using (var bBrush = new SolidBrush(badgeBg)) {
          g.FillEllipse(bBrush, bx, by, badgeDiam, badgeDiam);
        }

        if (showDigit) {
          float fontSize = badgeText.Length > 1 ? badgeDiam * 0.56f : badgeDiam * 0.72f;
          using (var font = new Font("Segoe UI", fontSize, FontStyle.Bold, GraphicsUnit.Pixel))
          using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap })
          using (var tBrush = new SolidBrush(Color.White)) {
            g.DrawString(badgeText, font, tBrush, new RectangleF(bx, by + 0.5f, badgeDiam, badgeDiam), sf);
          }
        }
      }
    }
    return bmp;
  }

  public static Icon CreateHubTrayIcon(int size, bool isLightTaskbar, string mode, bool pulse, string badgeText) {
    using (var bmp = RenderHubTrayBitmap(size, isLightTaskbar, mode, pulse, badgeText)) {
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

[HubTrayNative]::EnableCrispDpi()
$script:nativeIconSize = [HubTrayNative]::GetNativeTrayIconSize()

$statePath = Join-Path $DataDir "overlay-state.json"
$prefsPath = Join-Path $DataDir "overlay-prefs.json"

function Get-IsLightTaskbar {
  try {
    $reg = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" -Name "SystemUsesLightTheme" -ErrorAction SilentlyContinue
    if ($null -ne $reg -and $null -ne $reg.SystemUsesLightTheme) {
      return ([int]$reg.SystemUsesLightTheme -eq 1)
    }
  } catch {}
  return $false
}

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
$script:isLightTaskbar = Get-IsLightTaskbar

function Set-HubTrayIcon([string]$mode, [bool]$pulse, [string]$badge) {
  $lightFlag = if ($script:isLightTaskbar) { "L" } else { "D" }
  $pulseFlag = if ($pulse) { "1" } else { "0" }
  $key = "$($script:nativeIconSize)|$lightFlag|$mode|$pulseFlag|$badge"
  if (-not $script:iconCache.ContainsKey($key)) {
    if ($script:iconCache.Count -ge 28) {
      foreach ($k in @($script:iconCache.Keys)) {
        $ic = $script:iconCache[$k]
        if ($ic -and ($ic -ne $script:currentIcon)) {
          try { $ic.Dispose() } catch {}
          $script:iconCache.Remove($k)
        }
      }
    }
    $script:iconCache[$key] = [HubTrayNative]::CreateHubTrayIcon($script:nativeIconSize, $script:isLightTaskbar, $mode, $pulse, $badge)
  }
  $next = $script:iconCache[$key]
  if ($script:currentIcon -ne $next) {
    $tray.Icon = $next
    $script:currentIcon = $next
  }
}

Set-HubTrayIcon "idle" $false ""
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

  # Periodically re-check Windows 11 taskbar light/dark theme & icon DPI metric
  if ($script:tickCounter % 6 -eq 0) {
    $script:isLightTaskbar = Get-IsLightTaskbar
    $script:nativeIconSize = [HubTrayNative]::GetNativeTrayIconSize()
  }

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
  if (-not $st) {
    $idleSig = "idle|$($script:isLightTaskbar)|$($script:nativeIconSize)"
    if ($idleSig -ne $script:lastSig) {
      $script:lastSig = $idleSig
      Set-HubTrayIcon "idle" $false ""
    }
    return
  }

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
  $sig = "$waiting|$working|$ready|$isTestActive|$pulseKey|$($script:isLightTaskbar)|$($script:nativeIconSize)|$($st.highlightText)"

  if ($sig -ne $script:lastSig) {
    $script:lastSig = $sig
    if ($waiting -gt 0 -or $isTestActive) {
      $badge = if ($waiting -gt 9) { "9+" } elseif ($waiting -gt 0) { "$waiting" } else { "!" }
      Set-HubTrayIcon "waiting" $script:pulseTick $badge
      $hl = if ($st.highlightText) { $st.highlightText } else { "有讨论串等待您处理" }
      $tip = if ($waiting -gt 0) { "Project Hub · 待处理 $waiting · $hl" } else { "Project Hub · 测试提醒 · $hl" }
      $statusLine = if ($waiting -gt 0) { "待处理 $waiting · $hl" } else { "测试提醒 · $hl" }
      $miStatus.Text = Truncate-Safe $statusLine 60
    } elseif ($working -gt 0) {
      $badge = if ($working -gt 9) { "9+" } else { "$working" }
      Set-HubTrayIcon "working" $false $badge
      $tip = "Project Hub · 运行 $working" + $(if ($ready -gt 0) { " · 待查 $ready" } else { "" })
      $miStatus.Text = $tip
    } elseif ($ready -gt 0) {
      $badge = if ($ready -gt 9) { "9+" } else { "$ready" }
      Set-HubTrayIcon "ready" $false $badge
      $tip = "Project Hub · 待查收 $ready"
      $miStatus.Text = $tip
    } else {
      Set-HubTrayIcon "idle" $false ""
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

param(
  [int]$Count = 5
)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WinFlashHelper {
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

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

  public static bool Flash(IntPtr hwnd, uint count) {
    if (hwnd == IntPtr.Zero) return false;
    FLASHWINFO fi = new FLASHWINFO();
    fi.cbSize = (uint)Marshal.SizeOf(fi);
    fi.hwnd = hwnd;
    fi.dwFlags = FLASHW_ALL | FLASHW_TIMERNOFG;
    fi.uCount = count;
    fi.dwTimeout = 0;
    return FlashWindowEx(ref fi);
  }
}
"@

$procs = Get-Process | Where-Object {
  $_.MainWindowHandle -ne [IntPtr]::Zero -and (
    $_.ProcessName -match 'antigravity' -or $_.MainWindowTitle -match 'Antigravity'
  )
}
foreach ($p in $procs) {
  [WinFlashHelper]::Flash($p.MainWindowHandle, [uint32]$Count) | Out-Null
}

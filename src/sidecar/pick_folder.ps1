param(
  [string]$Title = "选择文件夹",
  [string]$InitialDir = "",
  [switch]$CheckCompileOnly
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms

$csharp = @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class ProjectHubFolderPicker {
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int ERROR_CANCELLED = unchecked((int)0x800704C7);

    [ComImport]
    [Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialogCom {}

    [ComImport]
    [Guid("42f85136-db7e-439c-85f1-e4075d135fc8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int alignment);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    [ComImport]
    [Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHCreateItemFromParsingName(
        [MarshalAs(UnmanagedType.LPWStr)] string pszPath,
        IntPtr pbc,
        ref Guid riid,
        out IShellItem ppv
    );

    public static string PickFolder(string title, string initialDir) {
        using (var owner = new Form()) {
            owner.TopMost = true;
            owner.ShowInTaskbar = false;
            owner.Opacity = 0;
            owner.StartPosition = FormStartPosition.Manual;
            owner.Location = new System.Drawing.Point(0, 0);
            owner.Size = new System.Drawing.Size(1, 1);
            owner.Show();
            owner.Activate();

            IFileDialog dlg = null;
            IShellItem initItem = null;
            IShellItem resultItem = null;
            try {
                dlg = (IFileDialog)new FileOpenDialogCom();
                uint opts;
                dlg.GetOptions(out opts);
                dlg.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
                if (!string.IsNullOrEmpty(title)) {
                    dlg.SetTitle(title);
                }
                if (!string.IsNullOrEmpty(initialDir)) {
                    string normDir = initialDir;
                    try { normDir = System.IO.Path.GetFullPath(initialDir); } catch {}
                    if (System.IO.Directory.Exists(normDir)) {
                        Guid shellItemGuid = typeof(IShellItem).GUID;
                        if (SHCreateItemFromParsingName(normDir, IntPtr.Zero, ref shellItemGuid, out initItem) == 0 && initItem != null) {
                            dlg.SetFolder(initItem);
                        }
                    }
                }
                int hr = dlg.Show(owner.Handle);
                if (hr == ERROR_CANCELLED) return "";
                if (hr != 0) Marshal.ThrowExceptionForHR(hr);
                dlg.GetResult(out resultItem);
                if (resultItem == null) return "";
                string path;
                resultItem.GetDisplayName(SIGDN_FILESYSPATH, out path);
                return path ?? "";
            } finally {
                if (resultItem != null) Marshal.ReleaseComObject(resultItem);
                if (initItem != null) Marshal.ReleaseComObject(initItem);
                if (dlg != null) Marshal.ReleaseComObject(dlg);
                owner.Close();
            }
        }
    }
}
'@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies System.Windows.Forms, System.Drawing

if ($CheckCompileOnly) {
  Write-Output "COMPILE_OK"
  exit 0
}

$normInitialDir = ""
if ($InitialDir) {
  try { $normInitialDir = [System.IO.Path]::GetFullPath($InitialDir) } catch { $normInitialDir = $InitialDir }
}

try {
  $picked = [ProjectHubFolderPicker]::PickFolder($Title, $normInitialDir)
  if ($picked) {
    Write-Output $picked
  }
} catch {
  # Fallback to classic WinForms FolderBrowserDialog if COM dialog unavailable
  $fbd = New-Object System.Windows.Forms.FolderBrowserDialog
  $owner = New-Object System.Windows.Forms.Form
  try {
    $fbd.Description = $Title
    $fbd.ShowNewFolderButton = $true
    if ($normInitialDir -and (Test-Path -LiteralPath $normInitialDir -PathType Container)) {
      $fbd.SelectedPath = $normInitialDir
    }
    $owner.TopMost = $true
    $owner.ShowInTaskbar = false
    $owner.Opacity = 0
    $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
    $owner.Location = New-Object System.Drawing.Point(0, 0)
    $owner.Size = New-Object System.Drawing.Size(1, 1)
    $owner.Show()
    $owner.Activate()
    $res = $fbd.ShowDialog($owner)
    if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $fbd.SelectedPath) {
      Write-Output $fbd.SelectedPath
    }
  } finally {
    try { $owner.Close() } catch {}
    $owner.Dispose()
    $fbd.Dispose()
  }
}

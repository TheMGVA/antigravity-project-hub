param(
  [Parameter(Mandatory=$true)][string]$Title,
  [Parameter(Mandatory=$true)][string]$Body,
  [switch]$Silent
)

try {
  if (-not $Silent) {
    try {
      [System.Media.SystemSounds]::Exclamation.Play()
    } catch {}
  }

  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $escTitle = [System.Security.SecurityElement]::Escape($Title)
  $escBody = [System.Security.SecurityElement]::Escape($Body)
  $audioTag = if ($Silent) { '<audio silent="true" />' } else { '<audio src="ms-winsoundevent:Notification.Default" />' }

  $xmlStr = @"
<toast scenario="reminder">
  <visual>
    <binding template="ToastGeneric">
      <text>$escTitle</text>
      <text>$escBody</text>
    </binding>
  </visual>
  $audioTag
</toast>
"@

  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($xmlStr)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml

  $appIds = @(
    'electron.app.Antigravity',
    '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
  )
  $shown = $false
  foreach ($appId in $appIds) {
    try {
      [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
      $shown = $true
      break
    } catch {}
  }
  if (-not $shown) {
    throw "No ToastNotifier AppID succeeded"
  }
} catch {
  Write-Error "Toast failed: $($_.Exception.Message)"
  exit 1
}

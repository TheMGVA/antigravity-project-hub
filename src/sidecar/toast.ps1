param(
  [Parameter(Mandatory=$true)][string]$Title,
  [AllowEmptyString()][string]$Body = "",
  [string]$Scenario = "default",
  [switch]$Silent
)

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  # Strip illegal XML 1.0 control characters before escaping so LoadXml never fails
  $cleanTitle = [regex]::Replace($Title, '[\x00-\x08\x0B\x0C\x0E-\x1F]', '')
  $cleanBody = [regex]::Replace($Body, '[\x00-\x08\x0B\x0C\x0E-\x1F]', '')
  $escTitle = [System.Security.SecurityElement]::Escape($cleanTitle)
  $escBody = [System.Security.SecurityElement]::Escape($cleanBody)
  $scenarioAttr = if ($Scenario -eq "reminder") { ' scenario="reminder"' } else { '' }
  # Use native WinRT audio so Windows Focus Assist / Do Not Disturb is always respected
  $audioTag = if ($Silent) { '<audio silent="true" />' } else { '<audio src="ms-winsoundevent:Notification.Default" />' }

  $xmlStr = @"
<toast$scenarioAttr>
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

  $psAppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
  $hasAgyAumid = (Test-Path 'HKCU:\Software\Classes\AppUserModelId\electron.app.Antigravity') -or
                 (Test-Path 'HKLM:\Software\Classes\AppUserModelId\electron.app.Antigravity')
  $appIds = if ($hasAgyAumid) {
    @('electron.app.Antigravity', $psAppId)
  } else {
    @($psAppId, 'electron.app.Antigravity')
  }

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

# Drive only a common file dialog owned by the launched Captiva process.
# No global SendKeys, clipboard, app IPC, or synthetic dialog results.
param(
  [Parameter(Mandatory = $true)][int]$AppProcessId,
  [Parameter(Mandatory = $true)][string]$FilePath,
  [Parameter(Mandatory = $true)][ValidateSet('Open', 'Save')][string]$Mode
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ae = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]::Descendants
$root = $ae::RootElement
$deadline = [DateTime]::UtcNow.AddSeconds(25)
$owned = New-Object System.Windows.Automation.PropertyCondition($ae::ProcessIdProperty, $AppProcessId)
$dialogClass = New-Object System.Windows.Automation.PropertyCondition($ae::ClassNameProperty, '#32770')
$condition = New-Object System.Windows.Automation.AndCondition($owned, $dialogClass)
$dialog = $null
while ([DateTime]::UtcNow -lt $deadline) {
  Get-Process -Id $AppProcessId -ErrorAction Stop | Out-Null
  $dialog = $root.FindFirst($scope, $condition)
  if ($dialog) { break }
  Start-Sleep -Milliseconds 100
}
if (!$dialog) { throw "$Mode dialog did not appear for process $AppProcessId" }
# The dialog window is registered before its shell controls are populated.
# Wait for the editable filename, not just the window. Never target the
# address bar or search box, which are also editable.
$editCondition = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
$buttonId = New-Object System.Windows.Automation.PropertyCondition($ae::AutomationIdProperty, '1')
$buttonType = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$buttonCondition = New-Object System.Windows.Automation.AndCondition($buttonId, $buttonType)
$field = $null
while ([DateTime]::UtcNow -lt $deadline) {
  $edits = $dialog.FindAll($scope, $editCondition)
  foreach ($edit in $edits) {
    if ($edit.Current.AutomationId -ne '1001' -and $edit.Current.Name -notmatch '^File name:?$') { continue }
    $pattern = $null
    if ($edit.Current.IsEnabled -and $edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and !$pattern.Current.IsReadOnly) {
      $field = $pattern
      break
    }
  }
  if ($field) { break }
  Start-Sleep -Milliseconds 100
}
if (!$field) {
  $controls = $edits | ForEach-Object { "$($_.Current.AutomationId):$($_.Current.Name)" }
  throw "No writable filename in '$($dialog.Current.Name)'. Edits: $($controls -join ', ')"
}
$field.SetValue($FilePath)
$invoke = $null
while ([DateTime]::UtcNow -lt $deadline) {
  $button = $dialog.FindFirst($scope, $buttonCondition)
  if ($button -and $button.Current.IsEnabled -and $field.Current.Value -eq $FilePath) {
    $invoke = $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    break
  }
  Start-Sleep -Milliseconds 100
}
if (!$invoke) { throw "Cannot confirm the selected filename in the $Mode dialog" }
$invoke.Invoke()
while ([DateTime]::UtcNow -lt $deadline) {
  if (!$root.FindFirst($scope, $condition)) {
    Write-Output "$Mode completed: $FilePath"
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
throw "$Mode dialog did not close after confirming '$FilePath'"

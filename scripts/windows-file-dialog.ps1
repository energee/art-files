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
# The modern common dialog exposes its filename edit as 1001; older versions
# use the 1148 filename combo. Scope both to this one process-owned dialog.
$field = $null
foreach ($id in @('1001', '1148')) {
  $idCondition = New-Object System.Windows.Automation.PropertyCondition($ae::AutomationIdProperty, $id)
  $candidate = $dialog.FindFirst($scope, $idCondition)
  if (!$candidate) { continue }
  $pattern = $null
  if ($candidate.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
    $field = $pattern
    break
  }
  $editCondition = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $edit = $candidate.FindFirst($scope, $editCondition)
  if ($edit -and $edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
    $field = $pattern
    break
  }
}
if (!$field) { throw "Cannot find the filename ValuePattern in '$($dialog.Current.Name)'" }
$field.SetValue($FilePath)
$buttonCondition = New-Object System.Windows.Automation.PropertyCondition($ae::AutomationIdProperty, '1')
$button = $dialog.FindFirst($scope, $buttonCondition)
if (!$button -or !$button.Current.IsEnabled) { throw "No enabled $Mode confirmation button" }
$invoke = $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
$invoke.Invoke()
while ([DateTime]::UtcNow -lt $deadline) {
  if (!$root.FindFirst($scope, $condition)) {
    Write-Output "$Mode completed: $FilePath"
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
throw "$Mode dialog did not close after confirming '$FilePath'"

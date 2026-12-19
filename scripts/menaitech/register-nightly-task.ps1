# Registers (or replaces) the two daily Menaitech tasks, both as SYSTEM:
#  - 'SWiSH KPI - Menaitech nightly sync' 02:30: re-syncs the current and the
#    previous month and repairs any month that differs (menaitech-sync.ts
#    --recent). Does nothing while paused on the Menaitech Sync screen.
#    Output: logs\menaitech-nightly.log
#  - 'SWiSH KPI - Menaitech positions sync' 03:00: overwrites every KPI
#    employee's position with Menaitech's (menaitech-sync.ts --positions).
#    Output: logs\menaitech-positions.log
#
# Run as Administrator:  powershell -ExecutionPolicy Bypass -File scripts\menaitech\register-nightly-task.ps1
# Remove:                Unregister-ScheduledTask -TaskName '<task name>' -Confirm:$false

$ErrorActionPreference = 'Stop'
$app = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$node = (Get-Command node).Source
$tsx = Join-Path $app 'node_modules\tsx\dist\cli.mjs'
New-Item -ItemType Directory -Force (Join-Path $app 'logs') | Out-Null

$cmd = "/c cd /d `"$app`" && `"$node`" `"$tsx`" scripts\menaitech-sync.ts --recent >> logs\menaitech-nightly.log 2>&1"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $cmd -WorkingDirectory $app
$trigger = New-ScheduledTaskTrigger -Daily -At '02:30'
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 2) -StartWhenAvailable -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName 'SWiSH KPI - Menaitech nightly sync' -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Force `
  -Description 'Re-syncs approved KPI results (current + previous month) to Menaitech. See scripts/menaitech-sync.ts.' | Out-Null

$cmd = "/c cd /d `"$app`" && `"$node`" `"$tsx`" scripts\menaitech-sync.ts --positions >> logs\menaitech-positions.log 2>&1"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $cmd -WorkingDirectory $app
$trigger = New-ScheduledTaskTrigger -Daily -At '03:00'
Register-ScheduledTask -TaskName 'SWiSH KPI - Menaitech positions sync' -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Force `
  -Description 'Overwrites KPI employee positions with Menaitech positions. See src/lib/menaitechPositions.ts.' | Out-Null

Get-ScheduledTask -TaskName 'SWiSH KPI - Menaitech*' | Select-Object TaskName, State

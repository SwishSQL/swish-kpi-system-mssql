# Registers (or replaces) the nightly Menaitech safety-net sync as a Windows
# scheduled task: every day at 02:30, as SYSTEM, re-syncs the current and the
# previous month (scripts/menaitech-sync.ts --recent). Catches anything an
# approval-time push missed. Does nothing while paused on the Menaitech Sync
# screen. Output: logs\menaitech-nightly.log in the app folder.
#
# Run as Administrator:  powershell -ExecutionPolicy Bypass -File scripts\menaitech\register-nightly-task.ps1
# Remove:                Unregister-ScheduledTask -TaskName 'SWiSH KPI - Menaitech nightly sync' -Confirm:$false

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
Get-ScheduledTask -TaskName 'SWiSH KPI - Menaitech nightly sync' | Select-Object TaskName, State

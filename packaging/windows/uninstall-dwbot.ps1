param(
  [string]$TestRegistrySoftwareRoot = '',
  [string]$TestDesktopPath = '',
  [ValidateSet('KeepData','RemoveData')][string]$TestChoice = ''
)
$ErrorActionPreference='Stop'
$programRoot=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\DWBOT'))
$expected=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\DWBOT'))
if($programRoot -ne $expected -or (Split-Path -Leaf $programRoot) -ne 'DWBOT'){ throw 'Refusing to remove an unexpected program path.' }
$dataRoot=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'DWBOT3\data'))
$backupsRoot=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'DWBOT3\backups'))
$expectedRuntime=[IO.Path]::GetFullPath((Join-Path $programRoot 'node\node.exe'))
$instanceLockPath=Join-Path $dataRoot 'run\dwbot-instance.json'
try { $nodeProcesses=@(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop) }
catch { throw 'Windows could not verify whether DWBOT is running. Nothing was uninstalled. Save your work, use Stop DWBOT if it is available, then retry.' }
foreach($process in $nodeProcesses){
  $processPath=[string]$process.ExecutablePath
  if([string]::IsNullOrWhiteSpace($processPath)){ throw 'Windows could not verify a running Node process identity. Nothing was uninstalled; close DWBOT normally and retry.' }
  try { $processPath=[IO.Path]::GetFullPath($processPath) } catch { throw 'Windows returned an invalid process identity. Nothing was uninstalled.' }
  if($processPath.Equals($expectedRuntime,[StringComparison]::OrdinalIgnoreCase)){
    throw 'DWBOT is still running. Save your work, use the Stop DWBOT shortcut in the Desktop or Start menu, wait for it to close, then run Uninstall DWBOT again. The uninstaller will not interrupt an active event.'
  }
}
if(Test-Path -LiteralPath $instanceLockPath -PathType Leaf){
  $instanceLock=$null
  try { if((Get-Item -LiteralPath $instanceLockPath).Length -gt 4096){ throw 'oversized instance record' }; $instanceLock=Get-Content -LiteralPath $instanceLockPath -Raw | ConvertFrom-Json -ErrorAction Stop }
  catch { throw 'The DWBOT process record is unreadable or malformed. Nothing was uninstalled. Close DWBOT normally; if it is already closed, include the local process record and uninstall details when requesting help.' }
  $lockPid=0
  if($instanceLock -isnot [pscustomobject] -or -not [int]::TryParse([string]$instanceLock.pid,[ref]$lockPid) -or $lockPid -lt 1){ throw 'The DWBOT process record is malformed. Nothing was uninstalled.' }
  $recordedProcesses=@()
  try { $recordedProcesses=@(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $lockPid" -ErrorAction Stop) }
  catch { throw 'Windows could not verify the process in the DWBOT record. Nothing was uninstalled; close DWBOT normally and retry.' }
  if($recordedProcesses.Count -gt 1){ throw 'Windows returned an ambiguous DWBOT process record. Nothing was uninstalled.' }
  if($recordedProcesses.Count -eq 1){
    $recordedPath=[string]$recordedProcesses[0].ExecutablePath
    if([string]::IsNullOrWhiteSpace($recordedPath)){ throw 'Windows could not identify the process in the DWBOT record. Nothing was uninstalled; close DWBOT normally and retry.' }
    try { $recordedPath=[IO.Path]::GetFullPath($recordedPath) } catch { throw 'Windows returned an invalid process identity. Nothing was uninstalled.' }
    if($recordedPath.Equals($expectedRuntime,[StringComparison]::OrdinalIgnoreCase)){
      throw 'DWBOT is still running. Save your work, use the Stop DWBOT shortcut in the Desktop or Start menu, wait for it to close, then run Uninstall DWBOT again. The uninstaller will not interrupt an active event.'
    }
  }
}
$registrySoftwareRoot='HKCU:\Software'
if($TestRegistrySoftwareRoot){
  if($TestRegistrySoftwareRoot -notmatch '^HKCU:\\Software\\DWBOT-Install-Test-[A-Za-z0-9._-]+$'){ throw 'The test registry root must be a dedicated HKCU DWBOT test key.' }
  if(-not $TestDesktopPath){ throw 'An isolated test desktop path is required with a test registry root.' }
  $registrySoftwareRoot=$TestRegistrySoftwareRoot
} elseif($TestDesktopPath -or $TestChoice){
  throw 'Uninstaller test options require a dedicated test registry root.'
}
Add-Type -AssemblyName System.Windows.Forms
$choice=if($TestChoice -eq 'KeepData'){[Windows.Forms.DialogResult]::No}elseif($TestChoice -eq 'RemoveData'){[Windows.Forms.DialogResult]::Yes}else{[Windows.Forms.MessageBox]::Show('Remove DWBOT program files, local event data, and managed backups? Choose No to remove program files only. Backups saved outside the default DWBOT folder are kept.','Uninstall DWBOT',[Windows.Forms.MessageBoxButtons]::YesNoCancel,[Windows.Forms.MessageBoxIcon]::Warning)}
if($choice -eq [Windows.Forms.DialogResult]::Cancel){ exit 0 }
$removeData=($choice -eq [Windows.Forms.DialogResult]::Yes)
if($backupsRoot -ne [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'DWBOT3\backups'))){ throw 'Refusing to inspect an unexpected backup path.' }
# Older shortcuts start PowerShell inside the directory being removed.
$parent=Split-Path -Parent $programRoot
Set-Location -LiteralPath $parent
[Environment]::CurrentDirectory=$parent
if(Test-Path -LiteralPath $programRoot){ Remove-Item -LiteralPath $programRoot -Recurse -Force }
$menu=Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\DWBOT'
$runCommand=Join-Path $programRoot 'run-dwbot.cmd'
$stopCommand=Join-Path $programRoot 'stop-dwbot.cmd'
$uninstallerPath=Join-Path $programRoot 'uninstall-dwbot.ps1'
$shell=New-Object -ComObject WScript.Shell
function Remove-OwnedShortcut([string]$shortcutPath,[string]$expectedTarget,[string]$expectedArguments=''){
  if(-not (Test-Path -LiteralPath $shortcutPath -PathType Leaf)){ return }
  try {
    $shortcut=$shell.CreateShortcut($shortcutPath)
    $target=[IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables([string]$shortcut.TargetPath))
    $expected=[IO.Path]::GetFullPath($expectedTarget)
    if(-not $target.Equals($expected,[StringComparison]::OrdinalIgnoreCase)){ return }
    if($shortcut.Arguments -cne $expectedArguments){ return }
    Remove-Item -LiteralPath $shortcutPath -Force
  } catch { throw ('Could not safely inspect shortcut '+$shortcutPath+'. No unrelated shortcut will be removed.') }
}
Remove-OwnedShortcut (Join-Path $menu 'DWBOT.lnk') $runCommand
Remove-OwnedShortcut (Join-Path $menu 'Stop DWBOT.lnk') $stopCommand
Remove-OwnedShortcut (Join-Path $menu 'Uninstall DWBOT.lnk') (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') ('-NoProfile -ExecutionPolicy Bypass -File "'+$uninstallerPath+'"')
$desktopDirectory=if($TestDesktopPath){[IO.Path]::GetFullPath($TestDesktopPath)}else{[Environment]::GetFolderPath('Desktop')}
Remove-OwnedShortcut (Join-Path $desktopDirectory 'DWBOT.lnk') $runCommand
Remove-OwnedShortcut (Join-Path $desktopDirectory 'Stop DWBOT.lnk') $stopCommand
if((Test-Path -LiteralPath $menu -PathType Container) -and -not (Get-ChildItem -LiteralPath $menu -Force)){ Remove-Item -LiteralPath $menu -Force }
$runKey=Join-Path $registrySoftwareRoot 'Microsoft\Windows\CurrentVersion\Run'
$uninstallKey=Join-Path $registrySoftwareRoot 'Microsoft\Windows\CurrentVersion\Uninstall\DWBOT'
if(Test-Path -LiteralPath $runKey){
  $legacyAutoStart=(Get-ItemProperty -LiteralPath $runKey -ErrorAction Stop).DWBOT
  $ownedAutoStart='cmd.exe /c "'+$runCommand+'"'
  if($legacyAutoStart -is [string] -and $legacyAutoStart -ceq $ownedAutoStart){
    Remove-ItemProperty -LiteralPath $runKey -Name DWBOT -ErrorAction Stop
  }
}
Remove-Item -LiteralPath $uninstallKey -Recurse -Force -ErrorAction SilentlyContinue

if($removeData){
  if($dataRoot -ne [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'DWBOT3\data'))){ throw 'Refusing to remove an unexpected data path.' }
  if(Test-Path -LiteralPath $dataRoot){ Remove-Item -LiteralPath $dataRoot -Recurse -Force }
  if(Test-Path -LiteralPath $backupsRoot -PathType Container){
    $backupRootItem=Get-Item -LiteralPath $backupsRoot -Force
    if(-not ($backupRootItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){
      foreach($bundle in Get-ChildItem -LiteralPath $backupsRoot -Directory -Force){
        $manifestPath=Join-Path $bundle.FullName 'manifest.json'
        if(-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)){ continue }
        $manifest=$null
        try { if((Get-Item -LiteralPath $manifestPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){ continue }; if((Get-Item -LiteralPath $manifestPath).Length -gt 16MB){ continue }; $manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json -ErrorAction Stop } catch { continue }
        $bundlePath=[IO.Path]::GetFullPath($bundle.FullName)
        if($manifest.format -ne 'DWBOT plaintext data backup v2' -or [string]$manifest.destinationPath -ine $bundlePath){ continue }
        $reparseItems=@(Get-ChildItem -LiteralPath $bundle.FullName -Force -Recurse | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
        if($reparseItems.Count){ continue }
        Remove-Item -LiteralPath $bundlePath -Recurse -Force
      }
      if(-not (Get-ChildItem -LiteralPath $backupsRoot -Force)){ Remove-Item -LiteralPath $backupsRoot -Force }
    }
  }
  $dataParent=Join-Path $env:LOCALAPPDATA 'DWBOT3'
  if((Test-Path -LiteralPath $dataParent) -and -not (Get-ChildItem -LiteralPath $dataParent -Force)){ Remove-Item -LiteralPath $dataParent -Force }
}
if(-not $TestChoice){ [Windows.Forms.MessageBox]::Show($(if($removeData){'DWBOT program files, local event data, and managed backups were removed. Backups stored elsewhere were kept.'}else{'DWBOT program files were removed. Local data and backups were kept.'}),'Uninstall DWBOT',[Windows.Forms.MessageBoxButtons]::OK,[Windows.Forms.MessageBoxIcon]::Information) | Out-Null }

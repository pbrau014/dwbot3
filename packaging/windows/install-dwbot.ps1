param(
  [Parameter(Mandatory=$true)][string]$PayloadArchive,
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\DWBOT'),
  [Parameter(Mandatory=$true)][string]$LogPath,
  [string]$TestRegistrySoftwareRoot = '',
  [string]$TestDesktopPath = '',
  [ValidateSet('On','Off')][string]$TestAutoStartChoice = 'Off',
  [switch]$SkipFirstLaunch
)
$ErrorActionPreference='Stop'
function Fail($message){ throw $message }
function Assert-Contained([string]$parent,[string]$child){
  $p=[IO.Path]::GetFullPath($parent).TrimEnd('\')+'\'
  $c=[IO.Path]::GetFullPath($child)
  if(-not $c.StartsWith($p,[StringComparison]::OrdinalIgnoreCase)){ Fail 'The requested path is outside the approved DWBOT directory.' }
}
function Get-FileSha256([string]$Path){
  $stream=[IO.File]::OpenRead($Path)
  try { $sha=[Security.Cryptography.SHA256]::Create(); try { ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() } }
  finally { $stream.Dispose() }
}
$localBase=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs'))
$InstallRoot=[IO.Path]::GetFullPath($InstallRoot)
$dataRoot=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'DWBOT3\data'))
$uninstallerSource=Join-Path $PSScriptRoot 'uninstall-dwbot.ps1'
$enableAutoStart=$false
$promptAutoStart=$true
$registrySoftwareRoot='HKCU:\Software'
if($TestRegistrySoftwareRoot){
  if(-not $TestRegistrySoftwareRoot.StartsWith('HKCU:\Software\DWBOT-Install-Test-',[StringComparison]::OrdinalIgnoreCase)){ Fail 'The test registry root must be a dedicated HKCU DWBOT test key.' }
  $registrySoftwareRoot=$TestRegistrySoftwareRoot
  $promptAutoStart=$false
  $enableAutoStart=($TestAutoStartChoice -eq 'On')
} elseif($TestAutoStartChoice -eq 'On'){
  Fail 'The AutoStart test choice requires a dedicated DWBOT test registry root.'
}
$desktopPath=if($TestDesktopPath){ [IO.Path]::GetFullPath($TestDesktopPath) }else{ [Environment]::GetFolderPath('Desktop') }
$parent=Split-Path -Parent $InstallRoot
# Keep staging paths the same length as the final DWBOT paths.
$staged=Join-Path $parent ('~'+[IO.Path]::GetRandomFileName().Substring(0,4))
$stageCreated=$false
$previous=$null
$committed=$false
$installSucceeded=$false
$transcriptStarted=$false
$setupPhase='startup'
$resultCode=1
function Write-SetupLog([string]$message){
  $line='['+[DateTime]::UtcNow.ToString('o')+'] ['+$setupPhase+'] '+$message+[Environment]::NewLine
  try { [IO.File]::AppendAllText($LogPath,$line,[Text.UTF8Encoding]::new($false)) } catch { }
}
function Rotate-ApplicationLauncherLog([string]$path){
  $maximumBytes=5MB
  for($index=2;$index -ge 1;$index--){
    $source=if($index -eq 1){$path}else{$path+'.'+($index-1)}
    $destination=$path+'.'+$index
    if(Test-Path -LiteralPath $destination -PathType Leaf){Remove-Item -LiteralPath $destination -Force}
    if(Test-Path -LiteralPath $source -PathType Leaf){
      if((Get-Item -LiteralPath $source).Length -le $maximumBytes){Move-Item -LiteralPath $source -Destination $destination}
      else{Remove-Item -LiteralPath $source -Force}
    }
  }
}
# The launcher detaches before a slow organizer has written its instance lock.
function Test-LauncherChild([string]$OutputText, [string]$RuntimePath) {
  if ($OutputText -notmatch '(?m)^DWBOT_CHILD=([1-9][0-9]{0,9}):([0-9]{1,19})\r?$') { return $false }
  try {
    $child=Get-Process -Id ([int]$Matches[1]) -ErrorAction Stop
    return ($child.StartTime.ToUniversalTime().Ticks -eq [long]$Matches[2] -and
      [IO.Path]::GetFullPath($child.Path).Equals([IO.Path]::GetFullPath($RuntimePath),[StringComparison]::OrdinalIgnoreCase) -and
      -not $child.HasExited)
  } catch { return $false }
}
function Test-InstalledOwnerProcess {
  try {
    $lockPath=Join-Path $dataRoot 'run\dwbot-instance.json'
    if(-not (Test-Path -LiteralPath $lockPath -PathType Leaf) -or (Get-Item -LiteralPath $lockPath).Length -gt 4096){ return $false }
    $instance=Get-Content -LiteralPath $lockPath -Raw | ConvertFrom-Json -ErrorAction Stop
    $instancePid=0
    if($instance -isnot [pscustomobject] -or -not [int]::TryParse([string]$instance.pid,[ref]$instancePid) -or $instancePid -lt 1 -or
      [string]$instance.instanceId -notmatch '^[a-f0-9-]{36}$' -or [string]$instance.activationSecret -notmatch '^[a-f0-9]{64}$'){ return $false }
    $expectedRuntime=[IO.Path]::GetFullPath((Join-Path $InstallRoot 'node\node.exe'))
    if(-not (Test-Path -LiteralPath $expectedRuntime -PathType Leaf) -or
      -not [IO.Path]::GetFullPath([string]$instance.executablePath).Equals($expectedRuntime,[StringComparison]::OrdinalIgnoreCase)){ return $false }
    $owner=Get-Process -Id $instancePid -ErrorAction Stop
    $ownerPath=[IO.Path]::GetFullPath([string]$owner.Path)
    if(-not $ownerPath.Equals($expectedRuntime,[StringComparison]::OrdinalIgnoreCase)){ return $false }
    $lockStartedAt=[DateTime]::Parse([string]$instance.startedAt,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
    $ownerStartedAt=$owner.StartTime.ToUniversalTime()
    return [Math]::Abs(($ownerStartedAt-$lockStartedAt).TotalSeconds) -le 2
  } catch { return $false }
}
function Set-SetupPhase([string]$phase){ $script:setupPhase=$phase; Write-SetupLog ('begin '+$phase) }
try {
  $logParent=Split-Path -Parent $LogPath
  if($logParent -and -not (Test-Path -LiteralPath $logParent -PathType Container)){ New-Item -ItemType Directory -Path $logParent -Force | Out-Null }
  Write-SetupLog 'PowerShell installer process started.'
  Start-Transcript -Path $LogPath -Force -ErrorAction Stop | Out-Null
  $transcriptStarted=$true
  Write-SetupLog 'Transcript started; durable phase logging is active.'
  Set-SetupPhase 'validate-install-location-and-runtime-data'
  if($InstallRoot -ne [IO.Path]::GetFullPath((Join-Path $localBase 'DWBOT'))){ Fail 'The program location must be %LOCALAPPDATA%\Programs\DWBOT.' }
  $oneDrivePath=[Environment]::GetEnvironmentVariable('OneDrive')
  if($oneDrivePath -and $dataRoot.StartsWith([IO.Path]::GetFullPath($oneDrivePath),[StringComparison]::OrdinalIgnoreCase)){ Fail 'The runtime data path must not be inside OneDrive.' }
  if(-not (Test-Path -LiteralPath $PayloadArchive -PathType Leaf)){ Fail 'The application payload is missing.' }
  $payloadSha256=Get-FileSha256 $PayloadArchive
  Write-SetupLog ('Payload SHA-256 verified: '+$payloadSha256)
  if(Test-Path -LiteralPath $InstallRoot -PathType Container){
    $installedPayloadMarker=Join-Path $InstallRoot '.dwbot-install-payload.sha256'
    if(Test-Path -LiteralPath $installedPayloadMarker -PathType Leaf){
      $installedPayloadSha256=(Get-Content -LiteralPath $installedPayloadMarker -Raw).Trim()
      if($installedPayloadSha256 -match '^[a-f0-9]{64}$' -and $installedPayloadSha256.Equals($payloadSha256,[StringComparison]::OrdinalIgnoreCase)){
        Fail 'The same package is already installed. Setup stopped without interrupting DWBOT. Open DWBOT from its Desktop or Start menu shortcut; use a newer package only when you intend to update it.'
      }
    }
  }
  if(-not (Test-Path -LiteralPath $uninstallerSource -PathType Leaf)){ Fail 'The setup package is missing uninstall-dwbot.ps1.' }
  Set-SetupPhase 'extract-and-validate-package'
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  New-Item -ItemType Directory -Path $staged -ErrorAction Stop | Out-Null
  $stageCreated=$true
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($PayloadArchive,$staged)
  $manifestPath=Join-Path $staged 'application-stage-manifest.json'
  if(-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)){ Fail 'The package has no application-stage manifest.' }
  $manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if($manifest.packageKind -ne 'windows-application-stage' -or $manifest.files.Count -lt 1){ Fail 'The application-stage manifest is invalid.' }
  $requiredBytes=0L
  foreach($entry in $manifest.files){
    if($null -eq $entry.bytes -or [long]$entry.bytes -lt 0){ Fail 'The package manifest is missing a valid file size.' }
    $requiredBytes += [long]$entry.bytes
  }
  $payloadBytes=(Get-Item -LiteralPath $PayloadArchive).Length
  $requiredBytes += $payloadBytes + [Math]::Max(67108864L,[long]($requiredBytes * 0.15))
  $driveRoot=[IO.Path]::GetPathRoot([IO.Path]::GetFullPath($parent))
  $available=([IO.DriveInfo]::new($driveRoot)).AvailableFreeSpace
  if($available -lt $requiredBytes){ Fail ('Not enough free space to update safely. Required about '+[Math]::Ceiling($requiredBytes/1MB)+' MiB; available '+[Math]::Floor($available/1MB)+' MiB on '+$driveRoot+'. Free disk space and retry.') }
  Write-SetupLog ('Package manifest accepted; required temporary space estimate is '+[Math]::Ceiling($requiredBytes/1MB)+' MiB.')
  foreach($entry in $manifest.files){
    $relative=([string]$entry.path).Replace('/','\')
    if([IO.Path]::IsPathRooted($relative) -or $relative.Split('\') -contains '..'){ Fail 'The package manifest contains an unsafe path.' }
    $file=Join-Path $staged $relative
    Assert-Contained $staged $file
    if(-not (Test-Path -LiteralPath $file -PathType Leaf)){ Fail ('A packaged file is missing: '+$relative) }
    $actual=Get-FileSha256 $file
    if($actual -ne ([string]$entry.sha256).ToLowerInvariant()){ Fail ('A packaged file failed its hash check: '+$relative) }
  }
  foreach($required in @('run-dwbot.cmd','src\runtime\start.js','node\node.exe','python\python.exe')){
    if(-not (Test-Path -LiteralPath (Join-Path $staged $required) -PathType Leaf)){ Fail ('Required application file is missing: '+$required) }
  }
  Copy-Item -LiteralPath $uninstallerSource -Destination (Join-Path $staged 'uninstall-dwbot.ps1') -Force
  [IO.File]::WriteAllText((Join-Path $staged '.dwbot-install-payload.sha256'),$payloadSha256+"`r`n",[Text.Encoding]::ASCII)
  if($promptAutoStart){
    Add-Type -AssemblyName System.Windows.Forms
    $autoStartChoice=[Windows.Forms.MessageBox]::Show('Start DWBOT automatically when you sign in to Windows? Choose Yes to keep live participant features available after sign-in. Choose No to open DWBOT yourself; No is the default.','DWBOT AutoStart',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question,[Windows.Forms.MessageBoxDefaultButton]::Button2)
    $enableAutoStart=($autoStartChoice -eq [Windows.Forms.DialogResult]::Yes)
  }
  Set-SetupPhase 'prepare-runtime-data-and-safe-update'
  New-Item -ItemType Directory -Path $dataRoot,(Join-Path $dataRoot 'sqlite'),(Join-Path $dataRoot 'originals'),(Join-Path $dataRoot 'derivatives'),(Join-Path $dataRoot 'provider-artifacts'),(Join-Path $dataRoot 'exports'),(Join-Path $dataRoot 'logs'),(Join-Path $dataRoot 'backups') -Force | Out-Null
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  if(Test-Path -LiteralPath $InstallRoot){
    $instanceLockPath=Join-Path $dataRoot 'run\dwbot-instance.json'
    if(Test-Path -LiteralPath $instanceLockPath -PathType Leaf){
      Write-SetupLog 'Existing DWBOT runtime record found; verifying process identity before changing installed files.'
      $instanceLock=$null
      try { $instanceLock=Get-Content -LiteralPath $instanceLockPath -Raw | ConvertFrom-Json -ErrorAction Stop }
      catch { Fail 'The existing DWBOT process record cannot be read. Setup stopped without replacing the installation. Close DWBOT if it is open, then retry; if it is not open, include this setup log when requesting help.' }
      $lockPid=0
      if($instanceLock -isnot [pscustomobject] -or -not [int]::TryParse([string]$instanceLock.pid,[ref]$lockPid) -or $lockPid -lt 1){
        Fail 'The existing DWBOT process record is malformed. Setup stopped without replacing the installation. Close DWBOT if it is open, then retry; if it is not open, include this setup log when requesting help.'
      }
      $runningProcess=$null
      try { $runningProcess=[Diagnostics.Process]::GetProcessById($lockPid) }
      catch [ArgumentException] { $runningProcess=$null }
      catch { Fail 'Windows could not verify the process recorded by DWBOT. Setup stopped without replacing the installation. Close DWBOT if it is open, then retry; if it is not open, include this setup log when requesting help.' }
      $expectedRuntime=[IO.Path]::GetFullPath((Join-Path $InstallRoot 'node\node.exe'))
      if($runningProcess){
        $processPath=''
        $processStartedAt=$null
        try { $processPath=[string]$runningProcess.Path } catch { }
        try { $processStartedAt=$runningProcess.StartTime.ToUniversalTime() } catch { }
        if([string]::IsNullOrWhiteSpace($processPath)){ Fail 'Windows cannot read the executable path for the process recorded by DWBOT. Setup stopped without replacing the installation; close DWBOT normally and retry.' }
        $lockStartedAt=[DateTime]::MinValue
        $lockStartedAtParsed=[DateTime]::TryParse([string]$instanceLock.startedAt,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind,[ref]$lockStartedAt)
        if($lockStartedAtParsed){ $lockStartedAt=$lockStartedAt.ToUniversalTime() }
        $sameExecutable=[IO.Path]::GetFullPath($processPath).Equals($expectedRuntime,[StringComparison]::OrdinalIgnoreCase)
        $sameProcess=$sameExecutable -and $processStartedAt -and ($lockStartedAt -eq [DateTime]::MinValue -or $processStartedAt -le $lockStartedAt.AddSeconds(2))
        Write-SetupLog ('Existing process identity verification result: '+[bool]$sameProcess+'.')
        if($sameProcess){
          Write-SetupLog ('Confirmed the installed DWBOT process is active (PID '+$lockPid+'); requesting the approved safe stop.')
          $stopScript=Join-Path $InstallRoot 'src\runtime\stop.js'
          if(-not (Test-Path -LiteralPath $stopScript -PathType Leaf)){ Fail 'DWBOT is running, but its safe-stop component is missing. Setup stopped without replacing the installation. Close DWBOT normally and retry.' }
          Add-Type -AssemblyName System.Windows.Forms
          $prompt='DWBOT is still running. Setup must close it safely before updating the program. This briefly pauses Discord commands and publishing. If a game, submission review, or publication is in progress, choose No and update later. Choose Yes to request DWBOT shutdown; setup will wait for it to exit and will not force-close it.'
          $answer=[System.Windows.Forms.MessageBox]::Show($prompt,'DWBOT Setup',[System.Windows.Forms.MessageBoxButtons]::YesNo,[System.Windows.Forms.MessageBoxIcon]::Warning,[System.Windows.Forms.MessageBoxDefaultButton]::Button2)
          if($answer -ne [System.Windows.Forms.DialogResult]::Yes){ Fail 'Setup cancelled. DWBOT remains running and the installed program was not replaced.' }
          $previousDataDir=$env:DWBOT_DATA_DIR
          $stopExit=1
          try {
            $env:DWBOT_DATA_DIR=$dataRoot
            Push-Location -LiteralPath $InstallRoot
            try { & $expectedRuntime $stopScript; $stopExit=$LASTEXITCODE }
            finally { Pop-Location }
          } finally { $env:DWBOT_DATA_DIR=$previousDataDir }
          if($stopExit -ne 0){ Fail 'DWBOT did not accept the safe-stop request. Setup stopped without replacing the installation; close DWBOT normally and retry.' }
          $stopDeadline=(Get-Date).AddSeconds(25)
          $processStillRunning=$true
          while((Get-Date) -lt $stopDeadline){
            $remaining=$null
            try { $remaining=[Diagnostics.Process]::GetProcessById($lockPid) } catch [ArgumentException] { $remaining=$null } catch { }
            if(-not $remaining){ $processStillRunning=$false; break }
            $remainingPath=''
            try { $remainingPath=[string]$remaining.Path } catch { }
            if($remainingPath -and -not [IO.Path]::GetFullPath($remainingPath).Equals($expectedRuntime,[StringComparison]::OrdinalIgnoreCase)){ $processStillRunning=$false; break }
            Start-Sleep -Milliseconds 300
          }
          if($processStillRunning){ Fail 'DWBOT acknowledged the safe-stop request but did not exit within 25 seconds. Setup stopped without replacing the installation. Restart Windows normally or close DWBOT through its own controls, then retry.' }
          Write-Output 'DWBOT safe shutdown confirmed; continuing the update.'
          Write-SetupLog 'Approved safe stop completed; process exit was confirmed.'
        } elseif(-not $sameExecutable -or ($processStartedAt -and $lockStartedAt -ne [DateTime]::MinValue -and $processStartedAt -gt $lockStartedAt.AddSeconds(2))){
          Write-SetupLog ('The lock PID is stale or reused by another process; no unrelated process was stopped.')
        } else { Fail 'Windows could not establish that the recorded PID is the same DWBOT process. Setup stopped without replacing the installation.' }
      }
    }
    Set-SetupPhase 'preserve-previous-installation-and-commit-update'
    $previous=Join-Path $parent ('DWBOT-previous-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
    Move-Item -LiteralPath $InstallRoot -Destination $previous
  }
  try { Move-Item -LiteralPath $staged -Destination $InstallRoot; $committed=$true }
  catch {
    if($previous -and (Test-Path -LiteralPath $previous) -and -not (Test-Path -LiteralPath $InstallRoot)){ Move-Item -LiteralPath $previous -Destination $InstallRoot; $previous=$null }
    throw
  }
  Write-SetupLog 'The application files were committed to the install location.'
  Set-SetupPhase 'register-shortcuts-and-first-launch'
  $shell=New-Object -ComObject WScript.Shell
  $menu=Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\DWBOT'
  New-Item -ItemType Directory -Path $menu -Force | Out-Null
  $uninstaller=Join-Path $InstallRoot 'uninstall-dwbot.ps1'
  $stopLauncher=Join-Path $InstallRoot 'stop-dwbot.cmd'
  $stopLauncherText=(@('@echo off','setlocal','cd /d "%~dp0"','if not defined DWBOT_DATA_DIR set "DWBOT_DATA_DIR=%LOCALAPPDATA%\DWBOT3\data"','"%~dp0node\node.exe" "%~dp0src\runtime\stop.js"','if errorlevel 1 echo DWBOT was not stopped. No process was terminated.','echo.','pause') -join "`r`n")+"`r`n"
  [IO.File]::WriteAllText($stopLauncher,$stopLauncherText,[Text.Encoding]::ASCII)
  $shortcut=$shell.CreateShortcut((Join-Path $menu 'DWBOT.lnk'))
  $shortcut.TargetPath=Join-Path $InstallRoot 'run-dwbot.cmd'; $shortcut.WorkingDirectory=$InstallRoot; $shortcut.Save()
  $stopShortcut=$shell.CreateShortcut((Join-Path $menu 'Stop DWBOT.lnk'))
  $stopShortcut.TargetPath=$stopLauncher; $stopShortcut.WorkingDirectory=$InstallRoot; $stopShortcut.Save()
  $unShortcut=$shell.CreateShortcut((Join-Path $menu 'Uninstall DWBOT.lnk'))
  $unShortcut.TargetPath='powershell.exe'; $unShortcut.Arguments='-NoProfile -ExecutionPolicy Bypass -File "'+$uninstaller+'"'; $unShortcut.WorkingDirectory=$parent; $unShortcut.Save()
  if($desktopPath -and -not (Test-Path -LiteralPath $desktopPath -PathType Container)){ New-Item -ItemType Directory -Path $desktopPath -Force | Out-Null }
  $desktop=$shell.CreateShortcut((Join-Path $desktopPath 'DWBOT.lnk'))
  $desktop.TargetPath=Join-Path $InstallRoot 'run-dwbot.cmd'; $desktop.WorkingDirectory=$InstallRoot; $desktop.Save()
  $desktopStop=$shell.CreateShortcut((Join-Path $desktopPath 'Stop DWBOT.lnk'))
  $desktopStop.TargetPath=$stopLauncher; $desktopStop.WorkingDirectory=$InstallRoot; $desktopStop.Save()
  $uninstallKey=Join-Path $registrySoftwareRoot 'Microsoft\Windows\CurrentVersion\Uninstall\DWBOT'
  New-Item -Path $uninstallKey -Force | Out-Null
  $appVersion=([string](Get-Content -LiteralPath (Join-Path $InstallRoot 'package.json') -Raw | ConvertFrom-Json).version)
  New-ItemProperty -Path $uninstallKey -Name DisplayName -Value 'DWBOT' -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $uninstallKey -Name DisplayVersion -Value $appVersion -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $uninstallKey -Name InstallLocation -Value $InstallRoot -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $uninstallKey -Name UninstallString -Value ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "'+$uninstaller+'"') -PropertyType String -Force | Out-Null
  $runKey=Join-Path $registrySoftwareRoot 'Microsoft\Windows\CurrentVersion\Run'
  $ownedAutoStart='cmd.exe /c "'+(Join-Path $InstallRoot 'run-dwbot.cmd')+'"'
  $existingAutoStart=$null
  $hasAutoStart=$false
  if(Test-Path -LiteralPath $runKey){
    $runValues=Get-ItemProperty -LiteralPath $runKey -ErrorAction Stop
    $hasAutoStart=($null -ne $runValues.PSObject.Properties['DWBOT'])
    if($hasAutoStart){ $existingAutoStart=$runValues.DWBOT }
  }
  $isOwnedAutoStart=$hasAutoStart -and ($existingAutoStart -is [string]) -and ($existingAutoStart -ceq $ownedAutoStart)
  if($hasAutoStart -and -not $isOwnedAutoStart){
    Write-Warning 'An existing customized DWBOT Windows sign-in entry was preserved. Review it separately if you want to change AutoStart.'
  } elseif($enableAutoStart){
    if(-not $hasAutoStart){
      New-Item -Path $runKey -Force | Out-Null
      New-ItemProperty -Path $runKey -Name DWBOT -Value $ownedAutoStart -PropertyType String -Force | Out-Null
    }
  } elseif($isOwnedAutoStart){
    Remove-ItemProperty -LiteralPath $runKey -Name DWBOT -ErrorAction Stop
  }
  if(-not $SkipFirstLaunch){
    try {
      $launcher=Join-Path $InstallRoot 'run-dwbot.cmd'
      $startupStdoutLog=Join-Path $dataRoot 'logs\application-launcher.stdout.log'
      $startupStderrLog=Join-Path $dataRoot 'logs\application-launcher.stderr.log'
      Rotate-ApplicationLauncherLog $startupStdoutLog
      Rotate-ApplicationLauncherLog $startupStderrLog
      $firstLaunchProcess=Start-Process -FilePath $env:ComSpec -ArgumentList @('/c',('"'+$launcher+'"')) -WorkingDirectory $InstallRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $startupStdoutLog -RedirectStandardError $startupStderrLog -ErrorAction Stop
      $startupDeadline=[DateTime]::UtcNow.AddSeconds(15)
      do {
        Start-Sleep -Milliseconds 250
        $firstLaunchProcess.Refresh()
        if($firstLaunchProcess.HasExited){
          $launcherOutput=Get-Content -LiteralPath $startupStdoutLog -Raw -ErrorAction SilentlyContinue
          if($launcherOutput -match '(?m)^DWBOT is already running\. Requested that it reopen the owner interface in your default browser\.\s*$'){
            Write-Host 'DWBOT_FIRST_LAUNCH=ALREADY_RUNNING'
          } elseif((Test-InstalledOwnerProcess) -or (Test-LauncherChild $launcherOutput (Join-Path $InstallRoot 'node\node.exe'))){
            Write-Host 'DWBOT_FIRST_LAUNCH=PROCESS_RUNNING'
          } elseif([DateTime]::UtcNow -lt $startupDeadline){
            continue
          } else {
            Write-Warning ('DWBOT was installed, but its first-launch process exited with code '+$firstLaunchProcess.ExitCode+'. Startup output is available at '+$startupStdoutLog+' and '+$startupStderrLog+'.')
            Write-Host 'DWBOT_FIRST_LAUNCH=EXITED'
          }
          break
        }
        if([DateTime]::UtcNow -ge $startupDeadline){
          Write-Host ('DWBOT_FIRST_LAUNCH=PROCESS_RUNNING; startup output: '+$startupStdoutLog+'; '+$startupStderrLog)
          break
        }
      } while($true)
    } catch {
      Write-Warning ('DWBOT was installed, but its first launch could not be started. Open DWBOT from the Start menu or Desktop shortcut. Details: '+$_.Exception.Message)
      Write-Host 'DWBOT_FIRST_LAUNCH=START_FAILED'
    }
  }
  Write-Host 'DWBOT was installed. Runtime data remains in %LOCALAPPDATA%\DWBOT3\data.'
  Write-Host 'The previous program folder, if any, was preserved for rollback.'
  if($manifest.signed -eq $true){ Write-Host 'The package stage records signed application binaries. Smart App Control acceptance still requires verification on a clean Windows 11 enforcement-mode system.' }
  else { Write-Host 'This is an unsigned development package and is not a production release.' }
  $installSucceeded=$true
  $resultCode=0
  Write-SetupLog 'Installer completed successfully; first-launch outcome is recorded separately.'
} catch {
  if($stageCreated -and -not $committed -and (Test-Path -LiteralPath $staged)){
    $safeTemp=Join-Path $parent ([IO.Path]::GetFileName($staged))
    if([IO.Path]::GetFullPath($staged) -eq [IO.Path]::GetFullPath($safeTemp)){ Remove-Item -LiteralPath $staged -Recurse -Force }
  }
  Write-SetupLog ('Installer failed: '+$_.Exception.ToString())
  Write-Host ('DWBOT setup failed: '+$_.Exception.Message)
  Write-Host ('Setup details: '+$LogPath)
} finally {
  if($transcriptStarted){ try { Stop-Transcript | Out-Null } catch { } }
}
exit $resultCode

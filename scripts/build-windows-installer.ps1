param(
  [Parameter(Mandatory=$true)][string]$StagePath,
  [string]$OutputDirectory='',
  [string]$CompilerPath='',
  [switch]$Release,
  [string]$SignToolPath='',
  [string]$CertificateThumbprint='',
  [ValidateSet('CurrentUser','LocalMachine')][string]$CertificateStoreLocation='CurrentUser',
  [string]$ArtifactSigningLibrary='',
  [string]$ArtifactSigningMetadata='',
  [string]$TimestampUrl='http://timestamp.digicert.com'
)
$ErrorActionPreference='Stop'
function Get-Sha256([string]$Path){
  $stream=[IO.File]::OpenRead($Path)
  try { $sha=[Security.Cryptography.SHA256]::Create(); try { ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() } }
  finally { $stream.Dispose() }
}
function Invoke-ReleaseSign([string]$Path,[string[]]$SignerArguments){
  for($attempt=0;$attempt -lt 4;$attempt++){
    $signCommandArguments=@('sign')+@($SignerArguments)+@($Path)
    $output=& $script:signtool @signCommandArguments 2>&1
    if($LASTEXITCODE -eq 0){
      $signature=Get-AuthenticodeSignature -LiteralPath $Path
      if($signature.Status -eq 'Valid' -and $signature.TimeStamperCertificate){
        $verify=& $script:signtool verify /pa /v $Path 2>&1
        if($LASTEXITCODE -eq 0){ return }
        $output=@($output)+@($verify)
      }
    }
    if($attempt -eq 3){ throw ('Code signing/verification failed for '+(Split-Path -Leaf $Path)+': '+($output -join ' ')) }
    Start-Sleep -Seconds ([Math]::Min(30,[Math]::Pow(2,$attempt)))
  }
}
function New-ProductionInstallerScripts([string]$InstallSource,[string]$UninstallSource,[string]$WorkDirectory){
  $installText=Get-Content -LiteralPath $InstallSource -Raw
  $installParamReplacement=@'
param(
  [Parameter(Mandatory=$true)][string]$PayloadArchive,
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\DWBOT'),
  [Parameter(Mandatory=$true)][string]$LogPath
)
'@
  $installText=[regex]::Replace($installText,'(?ms)^param\(\r?\n.*?^\)\r?\n',$installParamReplacement)
  $installText=[regex]::Replace($installText,'(?ms)^\$registrySoftwareRoot=''HKCU:\\Software''\r?\nif\(\$TestRegistrySoftwareRoot\)\{.*?^\$desktopPath=if\(\$TestDesktopPath\).*?\r?\n',"`$registrySoftwareRoot='HKCU:\Software'`r`n`$desktopPath=[Environment]::GetFolderPath('Desktop')`r`n")
  $installText=$installText.Replace('if(-not $SkipFirstLaunch){','if($true){')
  if($installText -match 'TestRegistrySoftwareRoot|TestDesktopPath|TestAutoStartChoice|SkipFirstLaunch'){ throw 'Production installer transformation left a test-only parameter in the install script.' }

  $uninstallText=Get-Content -LiteralPath $UninstallSource -Raw
  $uninstallText=[regex]::Replace($uninstallText,'(?ms)^param\(\r?\n.*?^\)\r?\n',"param()`r`n")
  $uninstallText=[regex]::Replace($uninstallText,'(?ms)^\$registrySoftwareRoot=''HKCU:\\Software''\r?\nif\(\$TestRegistrySoftwareRoot\)\{.*?^Add-Type -AssemblyName System\.Windows\.Forms\r?\n',"`$registrySoftwareRoot='HKCU:\Software'`r`nAdd-Type -AssemblyName System.Windows.Forms`r`n")
  $uninstallText=[regex]::Replace($uninstallText,'(?m)^\$choice=if\(\$TestChoice.*\r?\n',"`$choice=[Windows.Forms.MessageBox]::Show('Remove DWBOT program files, local event data, and managed backups? Choose No to remove program files only. Backups saved outside the default DWBOT folder are kept.','Uninstall DWBOT',[Windows.Forms.MessageBoxButtons]::YesNoCancel,[Windows.Forms.MessageBoxIcon]::Warning)`r`n")
  $uninstallText=[regex]::Replace($uninstallText,'(?m)^\$desktopDirectory=if\(\$TestDesktopPath\).*\r?\n',"`$desktopDirectory=[Environment]::GetFolderPath('Desktop')`r`n")
  $uninstallText=$uninstallText.Replace('if(-not $TestChoice){','if($true){')
  if($uninstallText -match 'TestRegistrySoftwareRoot|TestDesktopPath|TestChoice'){ throw 'Production installer transformation left a test-only parameter in the uninstall script.' }
  $installOut=Join-Path $WorkDirectory 'install-dwbot.release.ps1'
  $uninstallOut=Join-Path $WorkDirectory 'uninstall-dwbot.release.ps1'
  Set-Content -LiteralPath $installOut -Value $installText -Encoding UTF8
  Set-Content -LiteralPath $uninstallOut -Value $uninstallText -Encoding UTF8
  return @($installOut,$uninstallOut)
}
$script:signtool=''
$script:signerArguments=@()
$projectRoot=[IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$stage=[IO.Path]::GetFullPath($StagePath)
if([string]::IsNullOrWhiteSpace($OutputDirectory)){ $OutputDirectory=Join-Path $projectRoot 'packaging\windows\dist' }
$out=[IO.Path]::GetFullPath($OutputDirectory)
$manifestPath=Join-Path $stage 'application-stage-manifest.json'
if(-not (Test-Path -LiteralPath $stage -PathType Container)){ throw 'Application stage folder was not found.' }
if(-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)){ throw 'Application stage manifest was not found.' }
$manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if($manifest.packageKind -ne 'windows-application-stage' -or $manifest.fullInstallerBuilt -ne $false){ throw 'Input must be an application stage, not an installer or arbitrary package.' }
if($Release){
  if($manifest.signed -ne $true){ throw 'Release packaging requires scripts/sign-binaries.ps1 to sign and update the application stage first.' }
  if($manifest.signing.productionQualified -eq $false -or $manifest.signing.channel -eq 'local-development'){ throw 'A self-signed local development stage cannot be used to build a production release.' }
  if($manifest.productionBuildGuards.syntheticTestModeEnabled -ne $false){ throw 'Release packaging refuses an application stage that can enable synthetic test mode.' }
  if([string]::IsNullOrWhiteSpace($TimestampUrl) -or $TimestampUrl -notmatch '^https?://'){ throw 'Release signing requires an RFC 3161 timestamp URL.' }
  if([string]::IsNullOrWhiteSpace($SignToolPath)){
    $signToolCommand=Get-Command signtool.exe -ErrorAction SilentlyContinue
    if($signToolCommand){ $SignToolPath=$signToolCommand.Source }
  }
  if([string]::IsNullOrWhiteSpace($SignToolPath) -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)){ throw 'Release packaging requires signtool.exe. Install the Windows SDK signing tools or pass -SignToolPath.' }
  $script:signtool=[IO.Path]::GetFullPath($SignToolPath)
  $artifactMode=(-not [string]::IsNullOrWhiteSpace($ArtifactSigningLibrary) -or -not [string]::IsNullOrWhiteSpace($ArtifactSigningMetadata))
  if($artifactMode -and ([string]::IsNullOrWhiteSpace($ArtifactSigningLibrary) -or [string]::IsNullOrWhiteSpace($ArtifactSigningMetadata))){ throw 'Artifact Signing requires both -ArtifactSigningLibrary and -ArtifactSigningMetadata.' }
  $script:signerArguments=@('/fd','SHA256','/tr',$TimestampUrl,'/td','SHA256','/d','DWBOT Application')
  if($artifactMode){
    foreach($path in @($ArtifactSigningLibrary,$ArtifactSigningMetadata)){ if(-not (Test-Path -LiteralPath $path -PathType Leaf)){ throw "Artifact Signing input file not found: $path" } }
    $script:signerArguments+=@('/dlib',[IO.Path]::GetFullPath($ArtifactSigningLibrary),'/dmdf',[IO.Path]::GetFullPath($ArtifactSigningMetadata))
  } else {
    $thumbprint=($CertificateThumbprint -replace '\s','').ToUpperInvariant()
    if($thumbprint -notmatch '^[A-F0-9]{40,64}$'){ throw 'Certificate thumbprint must be a 40- or 64-digit hexadecimal value.' }
    $script:signerArguments+=@('/sha1',$thumbprint,'/s','My')
    if($CertificateStoreLocation -eq 'LocalMachine'){ $script:signerArguments+='/sm' }
    $storePath=if($CertificateStoreLocation -eq 'LocalMachine'){'Cert:\LocalMachine\My'}else{'Cert:\CurrentUser\My'}
    $certificate=Get-ChildItem -Path $storePath | Where-Object { $_.Thumbprint -eq $thumbprint -and $_.HasPrivateKey } | Select-Object -First 1
    if(-not $certificate){ throw 'The requested code-signing certificate with accessible private-key access was not found.' }
    if(-not ($certificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })){ throw 'The selected certificate does not include the Code Signing EKU.' }
  }
}
if(-not ($manifest.files -is [array]) -or $manifest.files.Count -lt 1){ throw 'Application stage manifest has no file inventory.' }
if([string]$manifest.databaseSchemaMigrationVersion -notmatch '^\d{4,}$'){ throw 'The application stage must record its current database schema migration version.' }
if(-not $manifest.scoring -or [string]::IsNullOrWhiteSpace([string]$manifest.scoring.formulaVersion) -or [string]::IsNullOrWhiteSpace([string]$manifest.scoring.governanceVersion) -or [string]$manifest.scoring.policySha256 -notmatch '^[a-f0-9]{64}$'){ throw 'The application stage must record the scoring formula, governance, and policy hash.' }
if(-not $manifest.sourceRevision -or [string]::IsNullOrWhiteSpace([string]$manifest.sourceRevision.sourceKind)){ throw 'The application stage must identify its source revision status.' }
if([string]$manifest.dependencies.packageLockSha256 -notmatch '^[a-f0-9]{64}$' -or [string]$manifest.dependencies.runtimeLockSha256 -notmatch '^[a-f0-9]{64}$'){ throw 'The application stage must record its dependency-manifest hashes.' }
$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach($entry in $manifest.files){
  $relative=([string]$entry.path).Replace('/','\')
  if([string]::IsNullOrWhiteSpace($relative) -or [IO.Path]::IsPathRooted($relative) -or $relative.Split('\') -contains '..' -or -not $seen.Add($relative)){ throw 'The stage manifest contains an unsafe or duplicate path.' }
  $filePath=[IO.Path]::GetFullPath((Join-Path $stage $relative))
  $stagePrefix=$stage.TrimEnd('\')+'\'
  if(-not $filePath.StartsWith($stagePrefix,[StringComparison]::OrdinalIgnoreCase)){ throw 'A stage manifest path escapes the application stage.' }
  if(-not (Test-Path -LiteralPath $filePath -PathType Leaf)){ throw ('A staged file is missing: '+$relative) }
  $item=Get-Item -LiteralPath $filePath -Force
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw ('A staged file may not be a link: '+$relative) }
  $actual=Get-Sha256 $filePath
  if($actual -ne ([string]$entry.sha256).ToLowerInvariant()){ throw ('A staged file hash does not match its manifest: '+$relative) }
  if($null -ne $entry.bytes -and [long]$entry.bytes -ne [long]$item.Length){ throw ('A staged file size does not match its manifest: '+$relative) }
}
$actualStageFiles=Get-ChildItem -LiteralPath $stage -Recurse -File -Force
foreach($item in $actualStageFiles){
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'Application stages may not contain linked files.' }
  $relative=$item.FullName.Substring($stage.TrimEnd('\').Length+1).Replace('\','/')
  if($relative -ne 'application-stage-manifest.json' -and -not $seen.Contains($relative.Replace('/','\'))){ throw ('An unmanifested file would enter the installer: '+$relative) }
}
if($actualStageFiles.Count -ne ($manifest.files.Count+1) -or -not ($actualStageFiles | Where-Object { $_.FullName -eq $manifestPath })){ throw 'The application stage file inventory differs from its manifest.' }
if($Release){
  $signableExtensions=@('.exe','.dll','.pyd','.sys','.ocx','.ps1','.psm1','.psd1')
  foreach($item in $actualStageFiles | Where-Object { $signableExtensions -contains $_.Extension.ToLowerInvariant() }){
    $signature=Get-AuthenticodeSignature -LiteralPath $item.FullName
    if($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate){ throw ('Release stage contains an unsigned, untrusted, or untimestamped code file: '+$item.FullName) }
    $verify=& $script:signtool verify /pa /v $item.FullName 2>&1
    if($LASTEXITCODE -ne 0){ throw ('SignTool verification failed for a staged file: '+($verify -join ' ')) }
  }
}
$installScript=Join-Path $projectRoot 'packaging\windows\install-dwbot.ps1'
$uninstallScript=Join-Path $projectRoot 'packaging\windows\uninstall-dwbot.ps1'
foreach($required in @($installScript,$uninstallScript)){ if(-not (Test-Path -LiteralPath $required -PathType Leaf)){ throw 'An installer support script is missing.' } }
if([string]::IsNullOrWhiteSpace($CompilerPath)){
  $CompilerPath=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
}
$compiler=[IO.Path]::GetFullPath($CompilerPath)
if(-not (Test-Path -LiteralPath $compiler -PathType Leaf)){ throw 'The local .NET Framework C# compiler is unavailable; no network tool installation was attempted.' }
New-Item -ItemType Directory -Path $out -Force | Out-Null
$work=Join-Path $out ('.installer-work-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$exe=$null
$releasePath=$null
$completed=$false
$packagedInstallScript=$installScript
$packagedUninstallScript=$uninstallScript
try {
  if($Release){
    $releaseScripts=New-ProductionInstallerScripts $installScript $uninstallScript $work
    $packagedInstallScript=$releaseScripts[0]
    $packagedUninstallScript=$releaseScripts[1]
    Invoke-ReleaseSign $packagedInstallScript $script:signerArguments
    Invoke-ReleaseSign $packagedUninstallScript $script:signerArguments
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  # ZIP compression changes only archive representation; each signed file's bytes remain identical.
  $payload=Join-Path $work 'DWBOT-Application-Payload.zip'
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,$payload,[IO.Compression.CompressionLevel]::Optimal,$false)
  $payloadHash=Get-Sha256 $payload
  $source=Join-Path $work 'DWBOTBootstrapper.cs'
  $bootstrapperSource=@'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

internal static class DWBOTBootstrapper {
  private static readonly object LogLock = new object();
  private const long MaxLogBytes = 5L * 1024L * 1024L;
  private static void RotateLogIfNeeded(string path, long incomingBytes) {
    if (!File.Exists(path) || new FileInfo(path).Length + incomingBytes <= MaxLogBytes) return;
    for (int index = 2; index >= 1; index--) {
      string source = index == 1 ? path : path + "." + (index - 1).ToString();
      string destination = path + "." + index.ToString();
      if (File.Exists(destination)) File.Delete(destination);
      if (!File.Exists(source)) continue;
      if (new FileInfo(source).Length <= MaxLogBytes) File.Move(source, destination);
      else File.Delete(source);
    }
  }
  private static void Log(string path, string message) {
    try {
      Directory.CreateDirectory(Path.GetDirectoryName(path));
      string line = "[" + DateTime.UtcNow.ToString("o") + "] [bootstrap] " + message + Environment.NewLine;
      if (line.Length > 16384) line = line.Substring(0, 16384);
      lock (LogLock) { RotateLogIfNeeded(path, Encoding.UTF8.GetByteCount(line)); File.AppendAllText(path, line, new UTF8Encoding(false)); }
    } catch { }
  }
  private static string Hash(Stream input) {
    using (SHA256 sha = SHA256.Create()) {
      byte[] value = sha.ComputeHash(input);
      return BitConverter.ToString(value).Replace("-", "").ToLowerInvariant();
    }
  }
  private static string HashResource(string name, out long length) {
    using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
      if (stream == null) throw new InvalidOperationException("A required setup component is missing.");
      length = stream.Length;
      return Hash(stream);
    }
  }
  private static void Extract(string resourceName, string target) {
    using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName)) {
      if (input == null) throw new InvalidOperationException("A required setup component is missing.");
      using (FileStream output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) input.CopyTo(output);
    }
  }
  private static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
  private static int Verify() {
    long payloadLength, installLength, uninstallLength;
    string payloadHash = HashResource("DWBOT.ApplicationPayload.zip", out payloadLength);
    string installHash = HashResource("DWBOT.install-dwbot.ps1", out installLength);
    string uninstallHash = HashResource("DWBOT.uninstall-dwbot.ps1", out uninstallLength);
    Console.WriteLine("{\"verified\":true,\"payloadSha256\":\"" + payloadHash + "\",\"payloadBytes\":" + payloadLength +
      ",\"installScriptSha256\":\"" + installHash + "\",\"installScriptBytes\":" + installLength +
      ",\"uninstallScriptSha256\":\"" + uninstallHash + "\",\"uninstallScriptBytes\":" + uninstallLength + "}");
    return 0;
  }
  [STAThread]
  public static int Main(string[] args) {
    if (args.Length == 1 && String.Equals(args[0], "--verify-package", StringComparison.Ordinal)) {
      try { return Verify(); } catch (Exception error) { Console.Error.WriteLine("Package verification failed: " + error.Message); return 2; }
    }
    string localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
    if (String.IsNullOrWhiteSpace(localData)) localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string temp = Path.Combine(localData, "DWBOT-setup-" + Guid.NewGuid().ToString("N"));
    string logPath = Path.Combine(localData, "DWBOT3", "logs", "installer.log");
    string testRegistryRoot = Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_REGISTRY_ROOT");
    try {
      Directory.CreateDirectory(temp);
      Directory.CreateDirectory(Path.GetDirectoryName(logPath));
      Log(logPath, "Setup bootstrapper started; preparing to extract the embedded package.");
      string payload = Path.Combine(temp, "DWBOT-Application-Payload.zip");
      string install = Path.Combine(temp, "install-dwbot.ps1");
      Extract("DWBOT.ApplicationPayload.zip", payload);
      Log(logPath, "Application payload extracted.");
      Extract("DWBOT.install-dwbot.ps1", install);
      Log(logPath, "PowerShell installer extracted.");
      Extract("DWBOT.uninstall-dwbot.ps1", Path.Combine(temp, "uninstall-dwbot.ps1"));
      Log(logPath, "Uninstaller support file extracted.");
      ProcessStartInfo info = new ProcessStartInfo();
      info.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell\\v1.0\\powershell.exe");
      info.Arguments = "-NoProfile -ExecutionPolicy Bypass -File " + Quote(install) + " -PayloadArchive " + Quote(payload) + " -LogPath " + Quote(logPath);
      if (!String.IsNullOrWhiteSpace(testRegistryRoot)) {
        if (!testRegistryRoot.StartsWith("HKCU:\\Software\\DWBOT-Install-Test-", StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Installer test registry root is not isolated under the current user.");
        info.Arguments += " -TestRegistrySoftwareRoot " + Quote(testRegistryRoot);
        string testDesktop = Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_DESKTOP_PATH");
        if (!String.IsNullOrWhiteSpace(testDesktop)) info.Arguments += " -TestDesktopPath " + Quote(testDesktop);
        if (String.Equals(Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_SKIP_FIRST_LAUNCH"), "1", StringComparison.Ordinal)) info.Arguments += " -SkipFirstLaunch";
        if (String.Equals(Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_AUTOSTART"), "1", StringComparison.Ordinal)) info.Arguments += " -TestAutoStartChoice On";
      }
      info.UseShellExecute = false;
      info.CreateNoWindow = true;
      int exitCode;
      Log(logPath, "Starting the Windows installer process.");
      using (Process child = Process.Start(info)) { Log(logPath, "Windows installer process started with PID " + child.Id + "."); child.WaitForExit(); exitCode = child.ExitCode; }
      Log(logPath, "Windows installer process exited with code " + exitCode + ".");
      if (exitCode != 0) {
        string detail = "No detailed log was available.";
        try {
          if (File.Exists(logPath)) {
            detail = File.ReadAllText(logPath);
            if (detail.Length > 1800) detail = detail.Substring(detail.Length - 1800);
          }
        } catch { }
        string message = "DWBOT setup did not complete (exit code " + exitCode + "). No active DWBOT process was stopped.\n\nLatest setup details:\n" + detail + "\n\nFull setup log:\n" + logPath + "\n\nCorrect the reported issue and run the installer again.";
        if (String.IsNullOrWhiteSpace(testRegistryRoot)) MessageBox.Show(message, "DWBOT Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
        else Console.Error.WriteLine(message);
      } else if (String.IsNullOrWhiteSpace(testRegistryRoot)) {
        string installRoot = Path.Combine(localData, "Programs", "DWBOT");
        string dataRoot = Path.Combine(localData, "DWBOT3", "data");
        string firstLaunch = "The installer attempted to start DWBOT and saved separate application startup logs. A running process or browser-launch request does not prove that the questionnaire is visible.";
        try {
          string setupDetails = File.ReadAllText(logPath);
          if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=ALREADY_RUNNING")) firstLaunch = "DWBOT was already running, and setup asked it to reopen the organizer questionnaire. If it is not visible, use the existing app window or the Desktop or Start menu shortcut.";
          else if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=EXITED")) firstLaunch = "The launcher exited before setup could confirm startup. Allow time for the browser to open. If it stays closed, review the startup logs below.";
          else if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=START_FAILED")) firstLaunch = "DWBOT was installed, but its first-launch process could not be started. Open it from the Start menu or Desktop shortcut; review the setup log if that also fails.";
          else if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=PROCESS_RUNNING")) firstLaunch = "DWBOT's application process remained active during the startup check. The browser should open tournament control; if it is not visible, use the Desktop or Start menu shortcut and consult the startup logs.";
        } catch { }
        MessageBox.Show("DWBOT installation completed.\n\n" + firstLaunch + "\n\nKeep DWBOT running on this PC while participants use live Discord commands or submit evidence. AutoStart is optional and off by default. If you chose No during setup, open DWBOT after signing in to Windows. If the questionnaire is not visible, open DWBOT from the Start menu or double-click the Desktop shortcut. Any customized Windows sign-in entry was preserved.\n\nTo uninstall, open Windows Settings > Apps > Installed apps and select DWBOT. You can choose whether to keep local tournament data.\n\nProgram files: " + installRoot + "\nEvent data: " + dataRoot + "\nApplication startup logs: " + Path.Combine(dataRoot, "logs") + "\nSetup log: " + logPath, "DWBOT Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
      }
      return exitCode;
    } catch (Exception error) {
      Log(logPath, "Setup bootstrapper failure: " + error.ToString());
      string message = "DWBOT setup could not start: " + error.Message + "\n\nSetup log (if created):\n" + logPath;
      if (String.IsNullOrWhiteSpace(testRegistryRoot)) MessageBox.Show(message, "DWBOT Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
      else Console.Error.WriteLine(message);
      return 1;
    } finally {
      try { if (Directory.Exists(temp) && Path.GetFileName(temp).StartsWith("DWBOT-setup-", StringComparison.Ordinal)) Directory.Delete(temp, true); }
      catch { Console.Error.WriteLine("Temporary setup files could not be removed. Remove the DWBOT-setup-* folder from your Local AppData directory after closing setup."); }
    }
  }
}
'@
  if($Release){
    $bootstrapperSource=$bootstrapperSource.Replace('string testRegistryRoot = Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_REGISTRY_ROOT");','string testRegistryRoot = null;')
    $bootstrapperSource=[regex]::Replace($bootstrapperSource,'(?s)\s*if \(!String\.IsNullOrWhiteSpace\(testRegistryRoot\)\) \{.*?\n      \}\n      info\.UseShellExecute = false;',"`r`n      info.UseShellExecute = false;")
    if($bootstrapperSource -match 'DWBOT_INSTALL_TEST|DWBOT-Install-Test-|TestDesktopPath|SkipFirstLaunch'){ throw 'Production bootstrapper transformation left a test-only installer control in the EXE.' }
  }
  Set-Content -LiteralPath $source -Value $bootstrapperSource -Encoding ASCII
  $packageJson=Get-Content -LiteralPath (Join-Path $stage 'package.json') -Raw | ConvertFrom-Json
  $version=([string]$packageJson.version) -replace '[^A-Za-z0-9._-]',''
  if(-not $version){ throw 'The staged application version is invalid.' }
  $baseName='DWBOT-Setup-'+$version+$(if($Release){'-x64'}else{'-dev-x64'})
  $suffix=if(Test-Path -LiteralPath (Join-Path $out ($baseName+'.exe'))){ '-'+(Get-Date -Format 'yyyyMMdd-HHmmss') }else{''}
  $exe=Join-Path $out ($baseName+$suffix+'.exe')
  $releasePath=$exe+'.manifest.json'
  $compilerTarget=if($Release){'winexe'}else{'exe'}
  $compilerOutput=& $compiler /nologo /optimize+ "/target:$compilerTarget" /platform:x64 /reference:System.Windows.Forms.dll "/out:$exe" "/resource:$payload,DWBOT.ApplicationPayload.zip" "/resource:$packagedInstallScript,DWBOT.install-dwbot.ps1" "/resource:$packagedUninstallScript,DWBOT.uninstall-dwbot.ps1" $source 2>&1
  if($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exe -PathType Leaf)){ throw ('The local .NET Framework compiler failed: '+($compilerOutput -join ' ')) }
  if($Release){ Invoke-ReleaseSign $exe $script:signerArguments }
  $setupHash=Get-Sha256 $exe
  $releaseManifest=[ordered]@{
    schemaVersion=1; packageKind=$(if($Release){'signed-release-candidate'}else{'unsigned-development-installer'}); builtAt=[DateTime]::UtcNow.ToString('o')
    installer=(Split-Path -Leaf $exe); installerBytes=(Get-Item -LiteralPath $exe).Length
    installerSha256=$setupHash; signed=[bool]$Release; productionRelease=$false
    bootstrapper='DWBOT .NET Framework self-extractor'; bootstrapperTarget='Windows x64; built-in .NET Framework 4.x'
    sourceStage=(Split-Path -Leaf $stage)
    sourceStageManifestSha256=(Get-Sha256 $manifestPath)
    sourceRevision=$manifest.sourceRevision
    databaseSchemaMigrationVersion=$manifest.databaseSchemaMigrationVersion
    scoring=$manifest.scoring
    dependencies=$manifest.dependencies
    payloadZipSha256=$payloadHash; payloadZipBytes=(Get-Item -LiteralPath $payload).Length
    installScriptSha256=(Get-Sha256 $packagedInstallScript)
    uninstallScriptSha256=(Get-Sha256 $packagedUninstallScript)
    signature=$(if($Release){[ordered]@{digestAlgorithm='SHA256';timestampProtocol='RFC3161';timestampUrl=$TimestampUrl;signerSubject=(Get-AuthenticodeSignature -LiteralPath $exe).SignerCertificate.Subject;signerThumbprint=(Get-AuthenticodeSignature -LiteralPath $exe).SignerCertificate.Thumbprint}}else{$null})
    nodeVersion=$manifest.runtimes.node; pythonVersion=$manifest.runtimes.python
    shipCatalogState=$manifest.shipCatalogState
    limitations=$(if($Release){@('Signed release candidate; Smart App Control acceptance is not guaranteed by signing alone.','A successful package build does not establish installation or first-run behavior; verify this exact package on a clean Windows 11 enforcement-mode VM.','No automatic updater is implemented; distribute signed full installers using an authenticated release channel.','Clean-machine install, upgrade, restore, and full uninstall verification remain required.','Ship mapping remains unavailable until an authorized exact-build local catalog is configured.')}else{@('Unsigned; not a production release.','A successful package build does not establish installation or first-run behavior; consult dated installation evidence for this exact package.','Clean-machine install, upgrade, restore, and full uninstall verification remain required.','Ship mapping remains unavailable until an authorized exact-build local catalog is configured.')})
  }
  Set-Content -LiteralPath $releasePath -Value ($releaseManifest|ConvertTo-Json -Depth 8) -Encoding UTF8
  $completed=$true
  [pscustomobject]@{PackageKind=$(if($Release){'signed-release-candidate'}else{'unsigned-development-installer'});Signed=[bool]$Release;Installer=(Split-Path -Leaf $exe);Sha256=$setupHash;Bytes=(Get-Item -LiteralPath $exe).Length;PayloadSha256=$payloadHash;Manifest=(Split-Path -Leaf $releasePath)} | ConvertTo-Json -Compress
} finally {
  if(-not $completed){ foreach($partial in @($exe,$releasePath)){ if($partial -and (Test-Path -LiteralPath $partial -PathType Leaf)){ Remove-Item -LiteralPath $partial -Force } } }
  $rootFull=[IO.Path]::GetFullPath($out).TrimEnd('\')+'\'
  $workFull=[IO.Path]::GetFullPath($work)
  if($workFull.StartsWith($rootFull,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($workFull).StartsWith('.installer-work-')){
    if(Test-Path -LiteralPath $workFull){ Remove-Item -LiteralPath $workFull -Recurse -Force }
  }
}


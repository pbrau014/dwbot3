$ErrorActionPreference = 'Stop'
$nodeExe = (Get-Command node.exe).Source
$outputPath = [IO.Path]::GetTempFileName()
$errorPath = [IO.Path]::GetTempFileName()
$samples = [Collections.Generic.List[int]]::new()
try {
    $run = Start-Process -FilePath $nodeExe -ArgumentList 'soak_leak_test.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $outputPath -RedirectStandardError $errorPath
    try {
        while (!$run.WaitForExit(5000)) {
            $run.Refresh()
            try { $samples.Add($run.HandleCount) }
            catch [InvalidOperationException] { if (!$run.HasExited) { throw } }
        }
        $run.WaitForExit()
        $run.Refresh()
        $exitCode = $run.ExitCode
        $errorText = Get-Content -LiteralPath $errorPath -Raw
        $outputText = Get-Content -LiteralPath $outputPath -Raw
        $result = $null
        if ($outputText) {
            try { $result = $outputText | ConvertFrom-Json }
            catch { throw 'Soak worker output is not valid JSON.' }
        }
        if ($null -eq $exitCode -and $result -and $result.completed -eq $true -and [string]::IsNullOrWhiteSpace($errorText)) { $exitCode = 0 }
        if ($null -eq $exitCode -or $exitCode -ne 0) {
            Get-Content -LiteralPath $errorPath -Tail 20
            Get-Content -LiteralPath $outputPath -Tail 12
            throw "Soak worker exited with code $exitCode."
        }
        if (!$result -or $result.completed -ne $true) { throw 'Soak worker did not report a completed measurement set.' }
        $warm = @($samples | Select-Object -Skip 12)
        if ($warm.Count -lt 20) { throw 'Too few Windows handle samples.' }
        $peak = ($warm | Measure-Object -Maximum).Maximum
        [pscustomobject]@{
            RefreshTicks = $result.ticks
            Heartbeats = $result.heartbeats
            PeakWorkingSetBytes = ($result.samples.rss | Measure-Object -Maximum).Maximum
            WindowsHandleSamples = $warm.Count
            WarmHandles = $warm[0]
            PeakHandles = $peak
            FinalHandles = $warm[-1]
        } | ConvertTo-Json -Compress
        if ($peak -gt $warm[0] + 16) { throw 'Windows handle count exceeded the warmed baseline by 16.' }
    } finally {
        if (!$run.HasExited) { $run.Kill(); $run.WaitForExit() }
        $run.Dispose()
    }
} finally {
    Remove-Item -LiteralPath $outputPath,$errorPath -ErrorAction SilentlyContinue
}

param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Scenario,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference = 'Stop'
$sourcePath = (Resolve-Path -LiteralPath $Source).Path
$before = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($before -ne 'd3322510600d0fceeda28172eb54a56702e9ae437706a2da2930a4f5b518ec70') { throw 'Workbook authority hash differs.' }
$inputData = Get-Content -LiteralPath $Scenario -Raw | ConvertFrom-Json
$copyPath = Join-Path ([System.IO.Path]::GetTempPath()) ('dwbot-synthetic-' + [guid]::NewGuid().ToString('N') + '.xlsm')
Copy-Item -LiteralPath $sourcePath -Destination $copyPath
$excel = $null; $book = $null; $checks = [System.Collections.Generic.List[object]]::new()
function Set-Cell($Sheet, [string]$Address, $Value) {
    $range = $Sheet.Range($Address)
    try { $range.Value2 = $Value } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($range) }
}
function Read-Cell($Sheet, [string]$Address) {
    $range = $Sheet.Range($Address)
    try { return $range.Value2 } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($range) }
}
function Set-Matrix($Sheet, [string]$Address, [object[,]]$Values) {
    $range = $Sheet.Range($Address)
    try { $range.Value2 = $Values } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($range) }
}
function Compare-Score([string]$Name, $Actual, [double]$Expected) {
    $numeric = ($Actual -is [double]) -or ($Actual -is [int])
    $delta = if ($numeric) { [Math]::Abs([double]$Actual - $Expected) } else { $null }
    $passed = $numeric -and $delta -le ([Math]::Max(1.0,[Math]::Abs($Expected)) * 1e-11)
    $checks.Add([ordered]@{name=$Name;actual=$Actual;expected=$Expected;absoluteDifference=$delta;passed=$passed})
}
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AskToUpdateLinks = $false
    $excel.AutomationSecurity = 3
    $excel.EnableEvents = $false
    $book = $excel.Workbooks.Open($copyPath, 0, $true)
    $excelVersion = $excel.Version
    $scenarioNumber = 0
    foreach ($scenarioItem in $inputData.scenarios) {
        $scenarioNumber++
        foreach ($event in $scenarioItem.events) {
            $sheetName = switch ($event.kind) { 'damage' {'Event1-Damage'} 'kills' {'Event2-Kills'} 'race' {'Event3-Race'} 'grand' {'Event4-GrandYolo'} }
            $sheet = $book.Worksheets.Item($sheetName)
            try {
                Set-Cell $sheet 'C10' ([double]$event.settings.multiplier)
                Set-Cell $sheet 'S10' ([double]$scenarioItem.classWeights.DD / 4)
                Set-Cell $sheet 'S11' ([double]$scenarioItem.classWeights.CA / 3)
                Set-Cell $sheet 'S12' ([double]$scenarioItem.classWeights.BB / 2)
                if ($event.kind -eq 'grand') {
                    Set-Cell $sheet 'G10' ([double]$event.settings.tierWeight)
                    Set-Cell $sheet 'AJ10' ([double]$event.settings.damageWeight)
                    Set-Cell $sheet 'AJ11' ([double]$event.settings.killsWeight)
                    Set-Cell $sheet 'AJ12' ([double]$event.settings.timeWeight)
                } else {
                    Set-Cell $sheet 'F8' ([double]$event.settings.pool)
                    Set-Cell $sheet 'G10' ([double]$event.settings.tierPower)
                }
                $columns = if ($event.kind -eq 'grand') {42} else {28}
                $values = New-Object 'object[,]' 9,$columns
                $names = New-Object 'object[,]' 9,1
                for ($p=0; $p -lt 9; $p++) {
                    $names[$p,0] = $event.players[$p].id
                    for ($g=0; $g -lt 7; $g++) {
                        $game = $event.players[$p].games[$g]
                        $offset = $g * $(if ($event.kind -eq 'grand') {6} else {4})
                        $values[$p,$offset] = $game.shipClass
                        $values[$p,($offset+1)] = [double]$game.classWeight
                        $values[$p,($offset+2)] = [double]$game.tier
                        if ($event.kind -eq 'grand') {
                            $values[$p,($offset+3)] = [double]$game.damage
                            $values[$p,($offset+4)] = [double]$game.kills
                            $values[$p,($offset+5)] = [double]$game.time
                        } else { $values[$p,($offset+3)] = [double]$game.metric }
                    }
                }
                Set-Matrix $sheet 'B15:B23' $names
                Set-Matrix $sheet $(if ($event.kind -eq 'grand') {'C15:AR23'} else {'C15:AD23'}) $values
            } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($sheet) }
        }
        $excel.CalculateFullRebuild()
        foreach ($event in $scenarioItem.events) {
            $sheetName = switch ($event.kind) { 'damage' {'Event1-Damage'} 'kills' {'Event2-Kills'} 'race' {'Event3-Race'} 'grand' {'Event4-GrandYolo'} }
            $sheet = $book.Worksheets.Item($sheetName)
            try {
                for ($p=0; $p -lt 9; $p++) {
                    $cell = $(if ($event.kind -eq 'grand') {'AT'} else {'AF'}) + ($p+15)
                    Compare-Score ('scenario'+$scenarioNumber+':'+$sheetName+'!'+$cell) (Read-Cell $sheet $cell) ([double]$event.expected[$p].score)
                }
            } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($sheet) }
        }
        $totals = $book.Worksheets.Item('Tourney Totals')
        try {
            for ($p=0; $p -lt 9; $p++) {
                $expectedTotal = 0.0
                foreach ($event in $scenarioItem.events) { $expectedTotal += [double]$event.expected[$p].score }
                Compare-Score ('scenario'+$scenarioNumber+':Tourney Totals!G'+($p+3)) (Read-Cell $totals ('G'+($p+3))) $expectedTotal
                Compare-Score ('scenario'+$scenarioNumber+':Tourney Totals!H'+($p+3)) (Read-Cell $totals ('H'+($p+3))) (0.54 * $expectedTotal / 100)
            }
        } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($totals) }
    }
    $race = $book.Worksheets.Item('Event3-Race')
    $totals = $book.Worksheets.Item('Tourney Totals')
    try {
        foreach ($invalidTime in @('missing','zero','negative')) {
            $range = $race.Range('AD23')
            try {
                if ($invalidTime -eq 'missing') { [void]$range.ClearContents() }
                else { $range.Value2 = $(if ($invalidTime -eq 'zero') {0.0} else {-1.0}) }
            } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($range) }
            $excel.CalculateFullRebuild()
            foreach ($address in @('AG24') + @(15..23 | ForEach-Object {'AF'+$_})) {
                $actual = Read-Cell $race $address
                $checks.Add([ordered]@{name=$invalidTime+':Event3-Race!'+$address;actual=$actual;expected='';passed=($actual -is [string] -and $actual.Length -eq 0)})
            }
            foreach ($address in @(3..12 | ForEach-Object {'G'+$_;'H'+$_})) {
                $actual = Read-Cell $totals $address
                $checks.Add([ordered]@{name=$invalidTime+':Tourney Totals!'+$address;actual=$actual;expected='';passed=($actual -is [string] -and $actual.Length -eq 0)})
            }
        }
    } finally {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($race)
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($totals)
    }
    $record = [ordered]@{schemaVersion=1;checkedAt=[DateTime]::UtcNow.ToString('o');sourceSha256=$before;excelVersion=$excelVersion;macrosExecuted=$false;automationSecurity=3;eventsEnabled=$false;externalLinksUpdated=$false;synthetic=$true;checks=$checks;passed=($checks.Where({-not $_.passed}).Count -eq 0);limits='Synthetic formula recalculation only. No macro behavior, UI, Training Room or live replay acceptance certification.'}
    $record | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $Output -Encoding utf8
    Write-Output ('Checks: '+$checks.Count+'; passed: '+$record.passed+'; Excel: '+$excelVersion)
    if (-not $record.passed) { throw 'Native Excel scoring parity differs. See evidence output.' }
} finally {
    if ($null -ne $book) { $book.Close($false); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book) }
    if ($null -ne $excel) { $excel.Quit(); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel) }
    [GC]::Collect(); [GC]::WaitForPendingFinalizers()
    if (Test-Path -LiteralPath $copyPath) { Remove-Item -LiteralPath $copyPath }
    $after = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($before -ne $after) { throw 'Source workbook hash changed.' }
}

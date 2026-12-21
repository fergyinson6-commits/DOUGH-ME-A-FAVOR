[CmdletBinding()]
param(
    [switch]$ConfirmStart,
    [switch]$SelfTest,
    [string]$OutputPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:LogPath = $null
$ContainerName = 'doughmeafavor-kong-1'
$SampleCount = 30
$IntervalSeconds = 60

function Convert-DockerMemoryToMiB {
    param([Parameter(Mandatory = $true)][string]$Text)

    $match = [regex]::Match(
        $Text,
        '^\s*(?<value>\d+(?:\.\d+)?)\s*(?<unit>bytes|B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB)\s*/',
        [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
    )
    if (-not $match.Success) {
        throw "Could not parse Docker memory usage: $Text"
    }

    $value = [double]::Parse($match.Groups['value'].Value, [Globalization.CultureInfo]::InvariantCulture)
    switch ($match.Groups['unit'].Value.ToLowerInvariant()) {
        { $_ -in @('b', 'bytes') } { $factor = 1.0; break }
        { $_ -in @('kb', 'kib') } { $factor = 1024.0; break }
        { $_ -in @('mb', 'mib') } { $factor = 1024.0 * 1024.0; break }
        { $_ -in @('gb', 'gib') } { $factor = 1024.0 * 1024.0 * 1024.0; break }
        { $_ -in @('tb', 'tib') } { $factor = 1024.0 * 1024.0 * 1024.0 * 1024.0; break }
        default { throw "Unsupported Docker memory unit: $($match.Groups['unit'].Value)" }
    }

    return [math]::Round(($value * $factor) / 1MB, 3)
}

function Get-ProcessTotals {
    param([Parameter(Mandatory = $true)][object[]]$Processes)

    $masters = @($Processes | Where-Object { $_.Role -eq 'MASTER' })
    $workers = @($Processes | Where-Object { $_.Role -eq 'WORKER' })
    if ($masters.Count -ne 1 -or $workers.Count -lt 1) {
        throw "Expected one Nginx master and at least one worker; found $($masters.Count) master(s), $($workers.Count) worker(s)."
    }

    [long]$workerPssKB = 0
    [long]$workerPrivateKB = 0
    [long]$allPssKB = 0
    foreach ($process in $Processes) {
        $allPssKB += [long]$process.PssKB
        if ($process.Role -eq 'WORKER') {
            $workerPssKB += [long]$process.PssKB
            $workerPrivateKB += ([long]$process.PrivateCleanKB + [long]$process.PrivateDirtyKB)
        }
    }

    return [pscustomobject]@{
        MasterPid       = [long]$masters[0].Pid
        WorkerPids      = @($workers | ForEach-Object { [long]$_.Pid } | Sort-Object)
        WorkerCount     = $workers.Count
        WorkerPssKB     = $workerPssKB
        WorkerPrivateKB = $workerPrivateKB
        AllPssKB        = $allPssKB
    }
}

function Assert-ExactlyOneCgroupRecord {
    param([Parameter(Mandatory = $true)][int]$Count)

    if ($Count -ne 1) {
        throw "Expected exactly one CGROUP record; received $Count."
    }
}

function Write-JsonLine {
    param([Parameter(Mandatory = $true)][object]$Record)

    $json = ConvertTo-Json -InputObject $Record -Compress -Depth 6
    Add-Content -LiteralPath $script:LogPath -Value $json -Encoding UTF8 -ErrorAction Stop
    Write-Output $json
}

function Get-ContainerHealth {
    $result = @(& docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $ContainerName 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "docker inspect failed: $($result -join ' ')"
    }

    $state = (($result -join '').Trim())
    if ($state -ne 'running|healthy') {
        throw "Container must remain running and healthy; observed state: $state"
    }
}

function Get-HostMemory {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    if ($null -eq $os.FreePhysicalMemory -or $null -eq $os.TotalVisibleMemorySize) {
        throw 'Windows available/total memory fields are unavailable.'
    }

    return [pscustomobject]@{
        AvailableGiB = [math]::Round(([double]$os.FreePhysicalMemory * 1KB) / 1GB, 3)
        TotalGiB     = [math]::Round(([double]$os.TotalVisibleMemorySize * 1KB) / 1GB, 3)
    }
}

function Get-ProcProbeScript {
    $lines = @(
        'set -eu'
        'if [ -r /sys/fs/cgroup/memory.current ]; then cg=$(cat /sys/fs/cgroup/memory.current); elif [ -r /sys/fs/cgroup/memory/memory.usage_in_bytes ]; then cg=$(cat /sys/fs/cgroup/memory/memory.usage_in_bytes); else echo "cgroup memory usage file unavailable" >&2; exit 20; fi'
        'printf ''CGROUP|%s\n'' "$cg"'
        'for d in /proc/[0-9]*; do'
        '  pid=${d##*/}'
        '  [ -r "$d/cmdline" ] || continue'
        '  cmd=$(tr ''\000'' '' '' < "$d/cmdline" 2>/dev/null || true)'
        '  case "$cmd" in *"nginx: master process"*) role=MASTER ;; *"nginx: worker process"*) role=WORKER ;; *) continue ;; esac'
        '  [ -r "$d/smaps_rollup" ] || { echo "smaps_rollup unavailable for Nginx PID $pid" >&2; exit 21; }'
        '  metrics=$(awk ''$1=="Rss:" {rss=$2;n++} $1=="Pss:" {pss=$2;n++} $1=="Private_Clean:" {pc=$2;n++} $1=="Private_Dirty:" {pd=$2;n++} $1=="Shared_Clean:" {sc=$2;n++} $1=="Shared_Dirty:" {sd=$2;n++} $1=="Swap:" {sw=$2;n++} END {if(n!=7) exit 42; printf "%s|%s|%s|%s|%s|%s|%s",rss,pss,pc,pd,sc,sd,sw}'' "$d/smaps_rollup")'
        '  status_rss=NA; status_swap=NA; statm_resident=NA'
        '  if [ -r "$d/status" ]; then status_rss=$(awk ''$1=="VmRSS:" {print $2; exit}'' "$d/status" 2>/dev/null || true); status_swap=$(awk ''$1=="VmSwap:" {print $2; exit}'' "$d/status" 2>/dev/null || true); fi'
        '  if [ -r "$d/statm" ]; then statm_resident=$(awk ''{print $2; exit}'' "$d/statm" 2>/dev/null || true); fi'
        '  [ -n "$status_rss" ] || status_rss=NA; [ -n "$status_swap" ] || status_swap=NA; [ -n "$statm_resident" ] || statm_resident=NA'
        '  printf ''PROC|%s|%s|%s|%s|%s|%s\n'' "$role" "$pid" "$metrics" "$status_rss" "$status_swap" "$statm_resident"'
        'done'
    )
    return ($lines -join "`n")
}

function Get-CurrentDockerMemoryMiB {
    $result = @(& docker stats --no-stream --format '{{.MemUsage}}' $ContainerName 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "docker stats failed: $($result -join ' ')"
    }

    return Convert-DockerMemoryToMiB -Text (($result -join '').Trim())
}

function ConvertTo-AsciiShellInputBytes {
    param([Parameter(Mandatory = $true)][string]$ScriptText)

    if (-not $ScriptText.StartsWith('set -eu', [StringComparison]::Ordinal)) {
        throw 'Generated shell input must begin with plain ASCII "set -eu".'
    }
    if ($ScriptText.Contains("`r") -or $ScriptText -match '[^\x00-\x7F]') {
        throw 'Generated shell input must contain only ASCII characters and LF line endings.'
    }

    $bytes = [System.Text.Encoding]::ASCII.GetBytes($ScriptText + "`n")
    if ($bytes.Length -lt 3 -or $bytes[0] -ne 0x73 -or $bytes[1] -ne 0x65 -or $bytes[2] -ne 0x74) {
        throw 'Generated shell input has an invalid byte prefix.'
    }
    return ,$bytes
}

function Invoke-NativeProcessWithInputBytes {
    param(
        [Parameter(Mandatory = $true)][string]$FileName,
        [Parameter(Mandatory = $true)][string]$Arguments,
        [Parameter(Mandatory = $true)][byte[]]$InputBytes
    )

    $tempStem = Join-Path $env:TEMP ('kong-probe-' + [guid]::NewGuid().ToString('N'))
    $inputPath = $tempStem + '.in'
    $outputPath = $tempStem + '.out'
    $errorPath = $tempStem + '.err'
    foreach ($path in @($inputPath, $outputPath, $errorPath)) {
        if (Test-Path -LiteralPath $path) {
            throw "Refusing to overwrite existing probe stream file: $path"
        }
    }

    try {
        [System.IO.File]::WriteAllBytes($inputPath, $InputBytes)
        $process = Start-Process -FilePath $FileName -ArgumentList $Arguments `
            -RedirectStandardInput $inputPath -RedirectStandardOutput $outputPath `
            -RedirectStandardError $errorPath -Wait -PassThru -NoNewWindow -ErrorAction Stop

        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StandardOutput = [System.IO.File]::ReadAllText($outputPath)
            StandardError = [System.IO.File]::ReadAllText($errorPath)
        }
    } finally {
        foreach ($path in @($inputPath, $outputPath, $errorPath)) {
            if (Test-Path -LiteralPath $path) {
                Remove-Item -LiteralPath $path -Force -ErrorAction Stop
            }
        }
    }
}

function Invoke-SafeSelfTest {
    $memory = Convert-DockerMemoryToMiB '1.25GiB / 2GiB'
    if ($memory -ne 1280) {
        throw "Docker memory parser test failed: $memory MiB"
    }

    $metrics = '2000|1700|0|500|1000|100|0'
    $procLine = 'PROC|{0}|{1}|{2}|{3}|{4}|{5}' -f 'WORKER', '11', $metrics, '2000', '0', '500'
    $procFields = $procLine -split '\|'
    if ($procFields.Count -ne 13 -or $procFields[0] -ne 'PROC' -or $procFields[1] -ne 'WORKER') {
        throw "Synthetic PROC record did not produce 13 fields; received $($procFields.Count)."
    }

    Assert-ExactlyOneCgroupRecord -Count 1
    foreach ($invalidCount in @(0, 2)) {
        $rejected = $false
        try {
            Assert-ExactlyOneCgroupRecord -Count $invalidCount
        } catch {
            $rejected = $true
        }
        if (-not $rejected) {
            throw "CGROUP record-count test failed to reject $invalidCount record(s)."
        }
    }

    $probeText = Get-ProcProbeScript
    $expectedPrintf = 'printf ''PROC|%s|%s|%s|%s|%s|%s\n'''
    if (-not $probeText.Contains($expectedPrintf.Replace("''", "'"))) {
        throw 'Generated probe text does not contain the corrected six-placeholder PROC printf.'
    }
    $probeBytes = ConvertTo-AsciiShellInputBytes -ScriptText $probeText
    if ($probeBytes[0] -ne 0x73 -or $probeBytes[1] -ne 0x65 -or $probeBytes[2] -ne 0x74 -or $probeBytes[$probeBytes.Length - 1] -ne 0x0A) {
        throw 'Generated shell input must have a BOM-free ASCII prefix and LF ending.'
    }

    $fakeProcesses = @(
        [pscustomobject]@{ Role = 'MASTER'; Pid = 10; PssKB = 1000; PrivateCleanKB = 0; PrivateDirtyKB = 200 },
        [pscustomobject]@{ Role = 'WORKER'; Pid = 11; PssKB = 2000; PrivateCleanKB = 0; PrivateDirtyKB = 500 },
        [pscustomobject]@{ Role = 'WORKER'; Pid = 12; PssKB = 3000; PrivateCleanKB = 100; PrivateDirtyKB = 600 }
    )
    $totals = Get-ProcessTotals -Processes $fakeProcesses
    if ($totals.WorkerPssKB -ne 5000 -or $totals.WorkerPrivateKB -ne 1200 -or $totals.AllPssKB -ne 6000) {
        throw 'Synthetic aggregate validation failed.'
    }

    $serialized = ConvertTo-Json -InputObject ([pscustomobject]@{
        type = 'sample'
        sample = 1
        workerPids = @($totals.WorkerPids)
        workerPssMiB = [math]::Round($totals.WorkerPssKB / 1024, 3)
    }) -Compress -Depth 6
    $roundTrip = ConvertFrom-Json -InputObject $serialized
    if ($roundTrip.type -ne 'sample' -or $roundTrip.workerPssMiB -ne [math]::Round(5000 / 1024, 3) -or @($roundTrip.workerPids).Count -ne 2) {
        throw 'Synthetic JSONL serialization/round-trip validation failed.'
    }

    $previousLogPath = $script:LogPath
    $testLogPath = Join-Path $env:TEMP ("kong-sampler-selftest-" + [guid]::NewGuid().ToString('N') + '.jsonl')
    if (Test-Path -LiteralPath $testLogPath) {
        throw "Refusing to overwrite self-test output: $testLogPath"
    }
    try {
        New-Item -ItemType File -Path $testLogPath -ErrorAction Stop | Out-Null
        $script:LogPath = $testLogPath
        $syntheticRecord = [pscustomobject]@{ type = 'sample'; sample = 1; workerPssMiB = 4.883 }
        Write-JsonLine $syntheticRecord | Out-Null
        $jsonlLines = @(Get-Content -LiteralPath $testLogPath -ErrorAction Stop)
        if ($jsonlLines.Count -ne 1 -or (ConvertFrom-Json -InputObject $jsonlLines[0]).workerPssMiB -ne 4.883) {
            throw 'Synthetic JSONL file validation failed.'
        }
    } finally {
        $script:LogPath = $previousLogPath
        if (Test-Path -LiteralPath $testLogPath) {
            Remove-Item -LiteralPath $testLogPath -Force -ErrorAction Stop
        }
    }

    $offsets = @()
    for ($i = 1; $i -le $SampleCount; $i++) {
        $offsets += (($i - 1) * $IntervalSeconds)
    }
    if ($offsets.Count -ne 30 -or $offsets[0] -ne 0 -or $offsets[29] -ne 1740) {
        throw 'Thirty-sample, 60-second cadence validation failed.'
    }

    Write-Output 'SELFTEST|PASS|Docker unit conversion|13-field PROC record|exactly one CGROUP record|missing/duplicate CGROUP rejection|synthetic aggregation|JSONL serialization|30-sample cadence|no Docker or shell execution'
}

if ($SelfTest) {
    Invoke-SafeSelfTest
    return
}
if (-not $ConfirmStart) {
    throw 'Monitoring was not started. Obtain explicit user approval, then run with -ConfirmStart.'
}

if ([string]::IsNullOrWhiteSpace($OutputPath)) {
    $stamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture)
    $OutputPath = Join-Path $env:TEMP "kong-phase10-$stamp.jsonl"
}
$script:LogPath = [IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $script:LogPath) {
    throw "Refusing to overwrite existing output: $script:LogPath"
}

Get-ContainerHealth
$approval = Read-Host 'Confirm the four application pages are closed and no interaction will occur; type CLOSED'
if ($approval -cne 'CLOSED') {
    throw 'Sampling cancelled; the required closed-page confirmation was not provided.'
}
New-Item -ItemType File -Path $script:LogPath -ErrorAction Stop | Out-Null

$logReady = $true
$samples = New-Object 'System.Collections.Generic.List[object]'
$baselineMasterPid = $null
$baselineWorkerKey = $null
$clock = [Diagnostics.Stopwatch]::StartNew()
try {
    for ($sampleIndex = 1; $sampleIndex -le $SampleCount; $sampleIndex++) {
        if ($sampleIndex -gt 1) {
            $targetMilliseconds = ($sampleIndex - 1) * $IntervalSeconds * 1000
            $remainingMilliseconds = [int][math]::Max(0, $targetMilliseconds - $clock.ElapsedMilliseconds)
            if ($remainingMilliseconds -gt 0) {
                Start-Sleep -Milliseconds $remainingMilliseconds
            }
        }

        Get-ContainerHealth
        $timestamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-ddTHH:mm:ss.fffzzz', [Globalization.CultureInfo]::InvariantCulture)
        $probeScript = Get-ProcProbeScript
        $probeBytes = ConvertTo-AsciiShellInputBytes -ScriptText $probeScript
        $dockerCommands = @(Get-Command docker -CommandType Application -ErrorAction Stop | Where-Object { $_.Name -ieq 'docker.exe' })
        if ($dockerCommands.Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$dockerCommands[0].Source)) {
            throw "Expected exactly one non-empty docker.exe path; found $($dockerCommands.Count)."
        }
        $dockerPath = [string]$dockerCommands[0].Source
        $probeResult = Invoke-NativeProcessWithInputBytes -FileName $dockerPath -Arguments "exec -i $ContainerName sh -s" -InputBytes $probeBytes
        $probeExitCode = $probeResult.ExitCode
        if ($probeExitCode -ne 0) {
            throw "Read-only /proc or cgroup probe failed with exit code $probeExitCode. stdout: $($probeResult.StandardOutput) stderr: $($probeResult.StandardError)"
        }
        if (-not [string]::IsNullOrEmpty($probeResult.StandardError)) {
            throw "Read-only /proc or cgroup probe wrote to stderr: $($probeResult.StandardError)"
        }

        $stdout = $probeResult.StandardOutput
        if ($stdout.EndsWith("`r`n")) {
            $stdout = $stdout.Substring(0, $stdout.Length - 2)
        } elseif ($stdout.EndsWith("`n")) {
            $stdout = $stdout.Substring(0, $stdout.Length - 1)
        }
        $probeOutput = if ($stdout.Length -gt 0) { @($stdout -split '\r?\n') } else { @() }

        $processes = New-Object 'System.Collections.Generic.List[object]'
        $cgroupBytes = $null
        $cgroupRecordCount = 0
        foreach ($lineObject in $probeOutput) {
            $line = [string]$lineObject
            $fields = $line -split '\|'
            if ($fields[0] -eq 'CGROUP' -and $fields.Count -eq 2) {
                $cgroupRecordCount++
                if ($cgroupRecordCount -gt 1) {
                    throw 'Probe output contained multiple CGROUP records.'
                }
                $cgroupBytes = [long]::Parse($fields[1], [Globalization.CultureInfo]::InvariantCulture)
            } elseif ($fields[0] -eq 'PROC' -and $fields.Count -eq 13) {
                $processes.Add([pscustomobject]@{
                    Role = $fields[1]
                    Pid = [long]::Parse($fields[2], [Globalization.CultureInfo]::InvariantCulture)
                    RssKB = [long]::Parse($fields[3], [Globalization.CultureInfo]::InvariantCulture)
                    PssKB = [long]::Parse($fields[4], [Globalization.CultureInfo]::InvariantCulture)
                    PrivateCleanKB = [long]::Parse($fields[5], [Globalization.CultureInfo]::InvariantCulture)
                    PrivateDirtyKB = [long]::Parse($fields[6], [Globalization.CultureInfo]::InvariantCulture)
                    SharedCleanKB = [long]::Parse($fields[7], [Globalization.CultureInfo]::InvariantCulture)
                    SharedDirtyKB = [long]::Parse($fields[8], [Globalization.CultureInfo]::InvariantCulture)
                    SwapKB = [long]::Parse($fields[9], [Globalization.CultureInfo]::InvariantCulture)
                    StatusRssKB = if ($fields[10] -match '^\d+$') { [long]$fields[10] } else { $null }
                    StatusSwapKB = if ($fields[11] -match '^\d+$') { [long]$fields[11] } else { $null }
                    StatmResidentPages = if ($fields[12] -match '^\d+$') { [long]$fields[12] } else { $null }
                })
            } else {
                throw "Unexpected or malformed probe output: $line"
            }
        }

        Assert-ExactlyOneCgroupRecord -Count $cgroupRecordCount
        if ($null -eq $cgroupBytes -or $processes.Count -lt 2) {
            throw 'Required cgroup or Nginx process measurements are missing.'
        }

        $totals = Get-ProcessTotals -Processes @($processes)
        $workerPids = @($totals.WorkerPids)
        $workerKey = $workerPids -join ','
        if ($null -eq $baselineMasterPid) {
            $baselineMasterPid = $totals.MasterPid
            $baselineWorkerKey = $workerKey
        } elseif ($totals.MasterPid -ne $baselineMasterPid -or $workerKey -ne $baselineWorkerKey) {
            throw "Nginx PID stability failure at sample $sampleIndex. Master $($totals.MasterPid) (expected $baselineMasterPid); workers $workerKey (expected $baselineWorkerKey)."
        }

        [long]$checkWorkerPssKB = 0
        [long]$checkWorkerPrivateKB = 0
        [long]$checkAllPssKB = 0
        foreach ($process in $processes) {
            $checkAllPssKB += $process.PssKB
            if ($process.Role -eq 'WORKER') {
                $checkWorkerPssKB += $process.PssKB
                $checkWorkerPrivateKB += ($process.PrivateCleanKB + $process.PrivateDirtyKB)
            }
        }
        if ($totals.WorkerPssKB -ne $checkWorkerPssKB -or $totals.WorkerPrivateKB -ne $checkWorkerPrivateKB -or $totals.AllPssKB -ne $checkAllPssKB) {
            throw "Aggregate mismatch against individual process records at sample $sampleIndex."
        }

        $dockerMiB = Get-CurrentDockerMemoryMiB
        $hostMemory = Get-HostMemory
        foreach ($process in $processes) {
            Write-JsonLine ([pscustomobject]@{
                type = 'process'
                sample = $sampleIndex
                timestamp = $timestamp
                role = $process.Role
                pid = $process.Pid
                rssMiB = [math]::Round($process.RssKB / 1024, 3)
                pssMiB = [math]::Round($process.PssKB / 1024, 3)
                privateCleanMiB = [math]::Round($process.PrivateCleanKB / 1024, 3)
                privateDirtyMiB = [math]::Round($process.PrivateDirtyKB / 1024, 3)
                sharedCleanMiB = [math]::Round($process.SharedCleanKB / 1024, 3)
                sharedDirtyMiB = [math]::Round($process.SharedDirtyKB / 1024, 3)
                swapMiB = [math]::Round($process.SwapKB / 1024, 3)
                statusRssMiB = if ($null -ne $process.StatusRssKB) { [math]::Round($process.StatusRssKB / 1024, 3) } else { $null }
                statusSwapMiB = if ($null -ne $process.StatusSwapKB) { [math]::Round($process.StatusSwapKB / 1024, 3) } else { $null }
                statmResidentPages = $process.StatmResidentPages
            })
        }

        $summary = [pscustomobject]@{
            type = 'sample'
            sample = $sampleIndex
            timestamp = $timestamp
            masterPid = $totals.MasterPid
            workerPids = $workerPids
            workerCount = $totals.WorkerCount
            workerPssMiB = [math]::Round($totals.WorkerPssKB / 1024, 3)
            workerPrivateMiB = [math]::Round($totals.WorkerPrivateKB / 1024, 3)
            masterWorkersPssMiB = [math]::Round($totals.AllPssKB / 1024, 3)
            dockerMemoryMiB = $dockerMiB
            cgroupMemoryMiB = [math]::Round(($cgroupBytes / 1MB), 3)
            windowsAvailableGiB = $hostMemory.AvailableGiB
            windowsTotalGiB = $hostMemory.TotalGiB
        }
        Write-JsonLine $summary
        $samples.Add($summary)
    }

    if ($samples.Count -ne $SampleCount) {
        throw "Expected $SampleCount samples but recorded $($samples.Count)."
    }

    $firstTime = [DateTimeOffset]::Parse($samples[0].timestamp)
    $lastTime = [DateTimeOffset]::Parse($samples[$samples.Count - 1].timestamp)
    $elapsedMinutes = ($lastTime - $firstTime).TotalMinutes
    foreach ($metric in @('workerPssMiB', 'workerPrivateMiB', 'dockerMemoryMiB', 'cgroupMemoryMiB', 'windowsAvailableGiB')) {
        $values = @($samples | ForEach-Object { [double]$_.$metric })
        $measure = $values | Measure-Object -Minimum -Maximum -Average
        $change = $values[$values.Count - 1] - $values[0]
        Write-JsonLine ([pscustomobject]@{
            type = 'statistics'
            metric = $metric
            minimum = [math]::Round($measure.Minimum, 3)
            maximum = [math]::Round($measure.Maximum, 3)
            average = [math]::Round($measure.Average, 3)
            first = [math]::Round($values[0], 3)
            last = [math]::Round($values[$values.Count - 1], 3)
            change = [math]::Round($change, 3)
            growthPerMinute = if ($elapsedMinutes -gt 0) { [math]::Round($change / $elapsedMinutes, 4) } else { $null }
        })
    }

    $firstProcesses = @{}
    $lastProcesses = @{}
    foreach ($record in (Get-Content -LiteralPath $script:LogPath -ErrorAction Stop)) {
        $parsed = ConvertFrom-Json -InputObject $record
        if ($parsed.type -eq 'process' -and $parsed.role -eq 'WORKER') {
            if ($parsed.sample -eq 1) {
                $firstProcesses[[string]$parsed.pid] = [double]$parsed.privateCleanMiB + [double]$parsed.privateDirtyMiB
            }
            if ($parsed.sample -eq $SampleCount) {
                $lastProcesses[[string]$parsed.pid] = [double]$parsed.privateCleanMiB + [double]$parsed.privateDirtyMiB
            }
        }
    }
    foreach ($pidKey in ($firstProcesses.Keys | Sort-Object)) {
        if (-not $lastProcesses.ContainsKey($pidKey)) {
            throw "Final per-worker record missing for PID $pidKey."
        }
        Write-JsonLine ([pscustomobject]@{
            type = 'workerDelta'
            pid = [long]$pidKey
            privateFirstMiB = [math]::Round($firstProcesses[$pidKey], 3)
            privateLastMiB = [math]::Round($lastProcesses[$pidKey], 3)
            privateChangeMiB = [math]::Round(($lastProcesses[$pidKey] - $firstProcesses[$pidKey]), 3)
        })
    }

    Write-JsonLine ([pscustomobject]@{
        type = 'complete'
        sampleCount = $samples.Count
        elapsedMinutes = [math]::Round($elapsedMinutes, 2)
        outputPath = $script:LogPath
    })
} catch {
    $message = $_.Exception.Message
    if ($logReady) {
        try {
            Write-JsonLine ([pscustomobject]@{
                type = 'error'
                timestamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
                completedSamples = $samples.Count
                message = $message
            })
        } catch {
            throw "Monitoring stopped: $message. Additionally, failed to record the error: $($_.Exception.Message)"
        }
    }
    throw "Monitoring stopped after $($samples.Count) complete sample(s): $message"
}

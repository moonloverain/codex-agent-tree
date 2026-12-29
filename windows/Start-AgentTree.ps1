# Optional, explicit launcher. Use Windows PowerShell 5.1. No autostart or forced restart.
[CmdletBinding(DefaultParameterSetName='Start')]
param(
    [Parameter(ParameterSetName='Check')][switch]$Check,
    [Parameter(ParameterSetName='Shortcut')][switch]$CreateShortcut
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop') {
    throw 'Run this launcher with Windows PowerShell 5.1 (powershell.exe).'
}

function Get-AgentTreeDesktop {
    $apps = @(Get-AppxPackage -Name OpenAI.Codex | Where-Object {
        $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and
        $_.SignatureKind -eq 'Store' -and !$_.IsDevelopmentMode
    })
    if ($apps.Count -ne 1) { throw 'Expected one official Microsoft Store installation of Codex.' }
    $pkg = $apps[0]
    $exe = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Unknown desktop executable.' }
    $xml = Get-AppxPackageManifest -Package $pkg.PackageFullName
    $entry = @($xml.SelectNodes('/*[local-name()="Package"]/*[local-name()="Applications"]/*[local-name()="Application"]') | Where-Object {
        ($_.GetAttribute('Executable') -replace '/', '\') -ieq 'app\ChatGPT.exe' -and
        $_.GetAttribute('EntryPoint') -eq 'Windows.FullTrustApplication' -and
        $_.GetAttribute('Id') -match '^[a-z][a-z0-9.-]{0,63}$' -and
        $_.GetAttribute('Id') -ine 'Skydive' -and
        $_.SelectNodes('@*[local-name()="Parameters" and normalize-space(.)!=""]').Count -eq 0 -and
        $_.SelectNodes('.//*[local-name()="Protocol" and @Name="codex"]').Count -gt 0
    })
    if ($entry.Count -ne 1) { throw 'Could not identify the normal Codex protocol handler.' }
    [pscustomobject]@{ Id=$pkg.PackageFamilyName+'!'+$entry[0].GetAttribute('Id'); Path=$exe; Version=$pkg.Version }
}

function Get-AgentTreeBrowser([int]$Port, [int]$Owner, $App) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    if (!$listeners.Count) { return }
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or
        $listeners[0].OwningProcess -ne $Owner) { throw 'Unexpected listener. Quit Codex and use its normal shortcut.' }
    $main = Get-CimInstance Win32_Process -Filter "ProcessId=$Owner"
    if (!$main -or $main.SessionId -ne (Get-Process -Id $PID).SessionId -or $main.ExecutablePath -ine $App.Path -or
        $main.CommandLine -notmatch "(?:^|\s)--remote-debugging-port=$Port(?:\s|$)" -or
        $main.CommandLine -notmatch '(?:^|\s)--remote-debugging-address=127\.0\.0\.1(?:\s|$)' -or
        $main.CommandLine -match '(?:^|\s)--(?:type|user-data-dir)(?:=|\s)') {
        throw 'Unexpected desktop process.'
    }
    try {
        $meta = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 -MaximumRedirection 0
    } catch { return }
    if ($meta.webSocketDebuggerUrl -notmatch "^ws://127\.0\.0\.1:$Port/devtools/browser/([a-zA-Z0-9._-]{1,200})$") {
        throw 'Unexpected browser identity.'
    }
    return $Matches[1]
}

$app = Get-AgentTreeDesktop
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$major = & $node -p "process.versions.node.split('.')[0]"
if ($LASTEXITCODE -ne 0 -or [int]$major -lt 22) { throw 'Node.js 22 or later required.' }
foreach ($module in 'window-watch.mjs','tree-button.mjs','tree-signal.mjs','window-ui.mjs') {
    & $node --check (Join-Path $PSScriptRoot $module)
    if ($LASTEXITCODE -ne 0) { throw "Invalid module: $module" }
}
$watch = Join-Path $PSScriptRoot 'window-watch.mjs'
$report = Join-Path $PSScriptRoot 'window-status.json'
$active = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq (Get-Process -Id $PID).SessionId })
if ($Check) {
    $state = 'inactive'
    if (Test-Path -LiteralPath $report -PathType Leaf) {
        $last = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
        $job = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$last.pid)"
        if ($job -and $job.ExecutablePath -ieq $node -and $job.CommandLine.Contains($watch) -and
            $active.Id -contains $last.ownerPid -and $last.stage -eq 'listening' -and
            (Get-AgentTreeBrowser $last.port $last.ownerPid $app)) {
            $state = if ($last.attached -gt 0) {'attached'} else {'waiting for toolbar'}
        }
    }
    [pscustomobject]@{Desktop=$app.Version; Entry=$app.Id; NodeMajor=$major; Running=[bool]$active.Count; Button=$state}
    return
}
if ($CreateShortcut) {
    $path = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Codex - Agent Tree.lnk'
    if (Test-Path -LiteralPath $path) { throw 'Shortcut already exists. Remove it first if you want to replace it.' }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    $link.TargetPath = Join-Path $PSHOME 'powershell.exe'
    $link.Arguments = '-NoProfile -File "' + $PSCommandPath + '"'
    $link.WorkingDirectory = $PSScriptRoot
    $link.Save()
    Write-Output $path
    return
}
if ($active.Count) { throw 'Codex is already open. Use More tools or quit Codex completely and try again.' }
Add-Type -Path (Join-Path $PSScriptRoot 'Activate.cs')
$tcp = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
try {
    $tcp.Start()
    $port = $tcp.LocalEndpoint.Port
} finally { $tcp.Stop() }
$owner = [AgentTreeActivation]::Open($app.Id, $port)
$deadline = [DateTime]::UtcNow.AddSeconds(45)
do {
    Start-Sleep -Milliseconds 600
    $browser = Get-AgentTreeBrowser $port $owner $app
} until ($browser -or [DateTime]::UtcNow -gt $deadline)
if (!$browser) { throw 'Toolbar unavailable. Use More tools. To close the debugging port, quit Codex.' }
$worker = Start-Process -FilePath $node -WindowStyle Hidden -WorkingDirectory $PSScriptRoot -PassThru -ArgumentList @(
    ('"'+$watch+'"'),"$port",$browser,"$owner"
)
try {
    $until = [DateTime]::UtcNow.AddSeconds(12)
    do {
        Start-Sleep -Milliseconds 300
        if ($worker.HasExited) { throw 'Toolbar helper exited.' }
        try { $live = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json } catch { continue }
        if ($live.pid -eq $worker.Id -and $live.ownerPid -eq $owner -and $live.stage -eq 'listening') {
            if ($live.attached -gt 0) { Write-Output 'Agent Tree toolbar attached.' }
            else { Write-Output 'Waiting for a Codex toolbar.' }
            return
        }
    } until ([DateTime]::UtcNow -gt $until)
    Write-Warning 'No confirmation yet. Use -Check after the desktop has loaded.'
} finally { $worker.Dispose() }

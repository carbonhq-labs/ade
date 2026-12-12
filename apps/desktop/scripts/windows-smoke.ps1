$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'Carbon smoke'
$env:CARBON_HOME = Join-Path $root 'Home with spaces'
$env:CARBON_NO_ANALYTICS = '1'
$install = Join-Path $root 'App'
$installer = @(Get-ChildItem 'src-tauri/target/release/bundle/nsis/*-setup.exe')
if ($installer.Count -ne 1) { throw 'Expected one NSIS setup executable' }
$gui = Join-Path $install 'CarbonDesktop.exe'
$cli = Join-Path $install 'bin/carbon.exe'
$receipt = Join-Path $env:CARBON_HOME 'serve-port'

function Invoke-InstalledProgram([string] $File, [string] $Arguments) {
    $proc = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    if (!$proc.WaitForExit(90000)) { throw "$File timed out" }
    if ($proc.ExitCode -ne 0) { throw "$File exited with $($proc.ExitCode)" }
}

function Wait-CarbonServer {
    for ($i = 0; $i -lt 60; $i++) {
        if (Test-Path $receipt) {
            $sessions = & $cli session ls --all --json 2>$null
            if ($LASTEXITCODE -eq 0) {
                $null = $sessions | ConvertFrom-Json
                $serverId = [int]((Get-Content $receipt)[2])
                if ($serverId -gt 0 -and (Get-Process -Id $serverId -ErrorAction SilentlyContinue)) {
                    return $serverId
                }
            }
        }
        Start-Sleep -Seconds 1
    }
    throw 'The installed CLI could not connect to its server'
}

function Test-StopDuringBackoff {
    # Only the disposable hosted runner can exercise the installed CLI's default home.
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:CARBON_TEST_RUNNER -ne 'github-hosted') {
        throw 'This test requires an isolated GitHub-hosted runner'
    }
    $previous = $env:CARBON_HOME
    $receipt = Join-Path $env:USERPROFILE '.carbon/serve-port'
    if (Test-Path $receipt) { throw 'Expected an unused default Carbon home' }
    try {
        Remove-Item Env:CARBON_HOME
        $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
        $childId = Wait-CarbonServer
        $child = Get-Process -Id $childId
        $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId=$childId").ParentProcessId
        if ($child.Path -ne $gui -or $parentId -ne $supervisor.Id) { throw 'Unexpected test server process' }
        $child.Kill()
        if (!$child.WaitForExit(5000) -or $supervisor.HasExited) { throw 'Failed to enter restart backoff' }
        Invoke-InstalledProgram $cli 'server stop'
        if (!$supervisor.WaitForExit(5000)) { throw 'Stop during restart backoff left a supervisor' }
        if ((Get-Content $receipt)[2] -ne "$childId") { throw 'Backoff restarted a stopped server' }
        & "$PSScriptRoot/../../cli/scripts/windows-ssh-test.ps1" -Cli $cli -Receipt $receipt
        $restarted = Wait-CarbonServer
        if ($restarted -eq $childId) { throw 'Explicit CLI start did not replace the crashed server' }
        Invoke-InstalledProgram $cli 'server stop'
        Write-Host 'Verified installed CLI stop during backoff and explicit restart'
    } finally {
        $env:CARBON_HOME = $previous
    }
}

# Keep the optional encoder on the test runner, outside the installed app.
function Install-TestEncoder {
    $wheel = Join-Path $root 'imageio-ffmpeg.zip'
    $url = 'https://files.pythonhosted.org/packages/2c/c6/fa760e12a2483469e2bf5058c5faff664acf66cadb4df2ad6205b016a73d/imageio_ffmpeg-0.6.0-py3-none-win_amd64.whl'
    Invoke-WebRequest $url -OutFile $wheel
    if ((Get-FileHash $wheel -Algorithm SHA256).Hash -ne '02fa47c83703c37df6bfe4896aab339013f62bf02c5ebf2dce6da56af04ffc0a') {
        throw 'Unexpected FFmpeg archive'
    }
    $tools = Join-Path $root 'encoder'
    Expand-Archive -LiteralPath $wheel -DestinationPath $tools
    Copy-Item "$tools/imageio_ffmpeg/binaries/ffmpeg*.exe" "$tools/ffmpeg.exe"
    $env:PATH = "$tools;$env:PATH"
}

function Test-Browser([string] $sessionId, [string] $mode) {
    $site = New-Item -ItemType Directory -Path (Join-Path $root 'site') -Force
    $marker = [guid]::NewGuid().ToString()
    Set-Content (Join-Path $site 'index.html') "<main id='result'></main><script>document.querySelector('main').textContent = '$marker'</script>"
    $address = Join-Path $root "address-$mode.txt"
    $siteServer = Start-Process -FilePath python -ArgumentList '-u -m http.server 0 --bind 127.0.0.1' `
        -WorkingDirectory $site.FullName -RedirectStandardOutput $address -PassThru
    try {
        for ($i = 0; $i -lt 50; $i++) {
            if ((Get-Content $address -Raw) -match 'port (\d+)') { break }
            Start-Sleep -Milliseconds 200
        }
        if ($i -eq 50) { throw 'Local test page failed to start' }
        $url = "http://127.0.0.1:$($Matches[1])/"
        $deadline = [DateTime]::UtcNow.AddMinutes(3)
        do {
            $reply = & $cli browser --session $sessionId open $url 2>&1
            if ($LASTEXITCODE -eq 0) { break }
            if ($mode -ne 'headless' -or "$reply" -notmatch 'Chromium is still downloading' -or [DateTime]::UtcNow -gt $deadline) {
                throw "$mode browser did not open the local page: $reply"
            }
            Start-Sleep -Seconds 2
        } while ($true)
        $result = & $cli browser --session $sessionId text '#result'
        if ($LASTEXITCODE -ne 0 -or $result -ne $marker) { throw "$mode browser missed the rendered text" }
        if ($mode -eq 'embedded') {
            $helpers = Get-Process -Name carbon-helper -ErrorAction SilentlyContinue
            if (!$helpers -or $helpers.Path -notcontains (Join-Path $install 'carbon-helper.exe')) {
                throw 'The packaged Chromium helper did not run'
            }
        }
        & $cli browser --session $sessionId record start
        if ($LASTEXITCODE -ne 0) { throw "$mode browser did not start recording" }
        & $cli browser --session $sessionId record stop $mode
        if ($LASTEXITCODE -ne 0) { throw "$mode browser did not save its recording" }
        $clip = Join-Path $env:CARBON_HOME "browser/recordings/$sessionId/$mode.mp4"
        & ffmpeg.exe -v error -xerror -i $clip -map 0:v:0 -abort_on empty_output -f null -
        if ($LASTEXITCODE -ne 0) { throw "$mode recording did not decode" }
        & $cli browser --session $sessionId close
        if ($LASTEXITCODE -ne 0) { throw "$mode browser did not close the tab" }
        Write-Host "Verified $mode browser and MP4 playback"
    } finally {
        if (!$siteServer.HasExited) { $siteServer.Kill() }
    }
}

function Invoke-SSHScript([string] $Body, [string] $InputFile, [int] $ExpectedExit = 0) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Body))
    $info = [Diagnostics.ProcessStartInfo]::new('powershell.exe', "-NoLogo -NoProfile -NonInteractive -EncodedCommand $encoded")
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $info.RedirectStandardOutput = $true
    $process = [Diagnostics.Process]::Start($info)
    try {
        $output = $process.StandardOutput.ReadToEndAsync()
        if ($InputFile) {
            $file = [IO.File]::OpenRead($InputFile)
            try { $file.CopyTo($process.StandardInput.BaseStream) }
            finally { $file.Dispose() }
        }
        $process.StandardInput.Close()
        if (!$process.WaitForExit(120000)) { throw 'Windows SSH script timed out' }
        if ($process.ExitCode -ne $ExpectedExit) {
            if ($InputFile) { Write-Host $output.GetAwaiter().GetResult() }
            throw "Windows SSH script failed ($($process.ExitCode))"
        }
        return $output.GetAwaiter().GetResult() -split '\r?\n'
    } finally { $process.Dispose() }
}

# Feed setup the same binary stream as a non-interactive SSH login, in an isolated install directory.
$receiver = Get-Content src-tauri/src/ssh/install-windows.ps1 -Raw
$receiver = $receiver.Replace("'/S'", "'/S /D=$install'")
$hash = (Get-FileHash $installer[0].FullName -Algorithm SHA256).Hash
$truncated = Join-Path $env:RUNNER_TEMP 'incomplete-setup.bin'
[IO.File]::WriteAllBytes($truncated, [byte[]](77, 90))
$refused = Invoke-SSHScript "`$expected = '$hash'; $receiver" $truncated 1
if ($refused -notcontains 'The Windows installer transfer was incomplete.') {
    throw 'The Windows SSH receiver did not detect the incomplete transfer'
}
$null = Invoke-SSHScript "`$expected = '$hash'; $receiver" $installer[0].FullName
try {
    foreach ($file in @('carbon-helper.exe', 'CarbonDesktop.exe', 'bin/carbon.exe', 'bin/carbon-serve.exe')) {
        if (!(Test-Path (Join-Path $install $file))) { throw "Missing $file" }
    }
    $config = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
    $shell = New-Object -ComObject Shell.Application
    $programs = $shell.NameSpace([Environment]::GetFolderPath('Programs'))
    $shortcut = $programs.ParseName("$($config.productName).lnk")
    if (!$shortcut -or $shortcut.GetLink.Path -ne $gui) { throw 'Missing or incorrect Start menu shortcut' }
    $appId = $shortcut.ExtendedProperty('System.AppUserModel.ID')
    if ($appId -cne $config.identifier) { throw "Unexpected notification identity '$appId'" }
    Write-Host "Verified Start menu shortcut and notification identity $appId"
    & $cli --version
    if ($LASTEXITCODE -ne 0) { throw 'CLI version failed' }
    # Exercise the real session engine without putting vendor credentials on the runner.
    $env:CLAUDE_CONFIG_DIR = Join-Path $env:CARBON_HOME 'claude'
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $env:CLAUDE_CONFIG_DIR 'projects/fixture')
    $fixture = New-Item -ItemType Directory -Force -Path (Join-Path $root 'Test agent')
    Copy-Item 'scripts/fixtures/inbox-claude.py' $fixture.FullName
    # A generated npm launcher takes multiline prompts directly through Node.
    Set-Content (Join-Path $fixture 'claude.cmd') '@node "%~dp0agent.cjs" %*' -Encoding ascii
    @'
const { spawnSync } = require('node:child_process');
const script = require('node:path').join(__dirname, 'inbox-claude.py');
const result = spawnSync('python', [script, ...process.argv.slice(2)], {stdio: 'inherit'});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
'@ | Set-Content (Join-Path $fixture 'agent.cjs') -Encoding ascii
    Install-TestEncoder
    $env:PATH = "$($fixture.FullName);$env:PATH"
    $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
    $server = Wait-CarbonServer
    Invoke-InstalledProgram $gui '--background'
    if ((Wait-CarbonServer) -ne $server) { throw 'A second launch replaced the server' }
    $paths = Get-Content src-tauri/src/ssh/path-windows.ps1 -Raw
    $connect = Get-Content src-tauri/src/ssh/connect-windows.ps1 -Raw
    $reply = Invoke-SSHScript "$paths`n$connect" ''
    $expectedPort = (Get-Content $receipt)[0]
    $expectedToken = (Get-Content (Join-Path $env:CARBON_HOME 'serve-token') -Raw).Trim()
    if (!$expectedToken -or $reply -notcontains "CARBON-SSH token $expectedToken" -or $reply -notcontains "CARBON-SSH port $expectedPort") {
        $reply | Where-Object { $_ -match '^CARBON-SSH (hello|starting|missing|failed|notoken|port [0-9]+)$' } | Write-Host
        throw 'SSH handshake did not return this server and token'
    }
    $env:CARBON_SERVER = "ws://127.0.0.1:$((Get-Content $receipt)[0])"
    $env:GIT_AUTHOR_NAME = $env:GIT_COMMITTER_NAME = 'Carbon CI'
    $env:GIT_AUTHOR_EMAIL = $env:GIT_COMMITTER_EMAIL = 'carbon@example.test'
    node scripts/serve-smoke.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Native project and agent turn failed' }
    $turn = Get-Content (Join-Path $env:CARBON_HOME 'received.jsonl') | ConvertFrom-Json | Where-Object { ($_ | ConvertTo-Json -Depth 10) -match 'pong' } | Select-Object -First 1
    if (!$turn.id) {
        throw 'The Windows agent did not receive the prompt'
    }
    $sessions = & $cli session ls --all --json
    if ($LASTEXITCODE -ne 0 -or ($sessions -join '') -notmatch $turn.id) { throw 'Missing local session' }
    $window = Start-Process -FilePath $gui -PassThru
    try {
        for ($i = 0; $i -lt 60; $i++) {
            $window.Refresh()
            if ($window.HasExited) { throw "Carbon exited during desktop startup with $($window.ExitCode)" }
            if ($window.MainWindowHandle -ne 0 -and $window.Responding) { break }
            Start-Sleep -Seconds 1
        }
        if ($window.MainWindowHandle -eq 0 -or !$window.Responding) { throw 'Carbon did not show a responsive window' }
        # A wildcard also sees the .part directory while Chromium is unpacking.
        $version = Select-String -Path src-tauri/src/chromium.rs -Pattern '^pub const VERSION: &str = "([^"]+)"'
        $runtime = Join-Path $env:USERPROFILE ".carbon/cef/$($version.Matches[0].Groups[1].Value)/runtime"
        for ($i = 0; $i -lt 240; $i++) {
            if ($window.HasExited) { throw "Carbon exited during Chromium setup with $($window.ExitCode)" }
            if (Test-Path -LiteralPath "$runtime/libcef.dll") { break }
            Start-Sleep -Seconds 1
        }
        foreach ($file in @('libcef.dll', 'icudtl.dat', 'resources.pak', 'locales/en-US.pak')) {
            if (!(Test-Path -LiteralPath "$runtime/$file")) { throw "Chromium setup failed to install $file" }
        }
        Test-Browser $turn.id 'embedded'
        if ((Wait-CarbonServer) -ne $server) { throw 'The desktop replaced the running server' }
        Invoke-InstalledProgram $gui '--stop-server'
        if (!$supervisor.WaitForExit(5000)) { throw 'Stop with an open window left a supervisor' }
        if (Test-Path $receipt) { Remove-Item $receipt }
        $delayed = Start-Process -FilePath $gui -ArgumentList '--recover-server' -PassThru
        if (!$delayed.WaitForExit(5000) -or $delayed.ExitCode -ne 0) { throw 'Delayed recovery ignored stop' }
        Start-Sleep -Seconds 3
        if ($window.HasExited -or !$window.Responding) { throw 'Stopping the server closed the desktop' }
        if (Test-Path $receipt) { throw 'Desktop reconnected after an explicit stop' }
        $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
        $server = Wait-CarbonServer
        Write-Host 'Verified stop with the desktop open, delayed recovery and explicit restart'
    } finally {
        if (!$window.HasExited) {
            $null = $window.CloseMainWindow()
            if (!$window.WaitForExit(3000)) {
                $null = $window.CloseMainWindow()
                if (!$window.WaitForExit(15000)) { throw 'The desktop failed to close' }
            }
        }
    }
    if ((Wait-CarbonServer) -ne $server) { throw 'Closing the window interrupted the server' }
    Test-Browser $turn.id 'headless'
    Invoke-InstalledProgram $gui '--prepare-update'
    if (!$supervisor.WaitForExit(15000)) { throw 'Idle shutdown failed' }
    if (Test-Path $receipt) { Remove-Item $receipt }
    $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
    $null = Wait-CarbonServer
    Invoke-InstalledProgram $gui '--stop-server'
    if (!$supervisor.WaitForExit(15000)) { throw 'Complete quit failed' }
    if ($env:GITHUB_ACTIONS -eq 'true') { Test-StopDuringBackoff }
} finally {
    $log = Join-Path $env:CARBON_HOME 'server.log'
    if (Test-Path $log) { Get-Content $log -Tail 30 }
    Invoke-InstalledProgram (Join-Path $install 'uninstall.exe') '/S'
}
for ($i = 0; $i -lt 30 -and (Test-Path $gui); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path $gui) { throw 'Uninstall left Carbon installed' }

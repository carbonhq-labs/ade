# Exercise the real package in a disposable Windows account. Only GitHub downloads are substituted.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Run this test on a disposable GitHub runner.' }
$root = Join-Path $env:RUNNER_TEMP "Carbon's Windows CLI"
$env:CARBON_HOME = Join-Path $root 'Home'
$env:CARBON_INSTALL_DIR = Join-Path $root 'Bin'
$env:CARBON_NO_ANALYTICS = '1'
$env:CARBON_CHANNEL = 'stable'
$env:CARBON_UPDATING = '1'
$env:CARBON_CURRENT_VERSION = $null
$env:CARBON_VERSION = $null
$command = Join-Path $env:CARBON_INSTALL_DIR 'carbon.exe'
$service = Join-Path $env:CARBON_INSTALL_DIR 'carbon-serve.exe'
$receipt = Join-Path $env:CARBON_HOME 'serve-port'
$replica = Join-Path $env:CARBON_HOME 'atoms-shared-state/replica'
$installer = (Resolve-Path '../web/public/install.ps1').Path
$package = (Resolve-Path 'target/windows-package').Path
$version = (Select-String '^version = "([^"]+)"' Cargo.toml).Matches[0].Groups[1].Value
$realTag = "cli-v$version"
$remote = @{ Downloads = 0; BadHash = $false; Wanted = $realTag }
$assetName = 'carbon-x86_64-pc-windows-msvc.zip'

$manifest = [IO.File]::ReadAllText((Join-Path $package "$assetName.sha256"))
if ($manifest -cnotmatch ('^[a-f0-9]{64}  ' + [regex]::Escape($assetName) + '\n\z')) {
    throw 'The checksum must be readable by shasum on macOS as well as Windows.'
}

function Invoke-RestMethod([string] $Uri, [switch] $UseBasicParsing) {
    if ($Uri -ne 'https://api.github.com/repos/matthieu-pm/carbonhq/releases?per_page=100') { throw $Uri }
    $files = @(@{ name = $assetName }, @{ name = "$assetName.sha256" })
    foreach ($releaseTag in 'v40.0.0','cli-v1.2.0-beta.2','cli-v1.1.3','cli-v1.1.3-beta.1','cli-v1.2.0-beta.11','cli-v1.0.0') {
        @{ tag_name = $releaseTag; assets = $files }
    }
    @{ tag_name = 'cli-v9.0.0'; assets = @() }
    @{ tag_name = 'cli-v8.0.0'; assets = $files; draft = $true }
}

function Invoke-WebRequest([string] $Uri, [string] $OutFile, [switch] $UseBasicParsing) {
    $base = "https://github.com/matthieu-pm/carbonhq/releases/download/$($remote.Wanted)/$assetName"
    if ($Uri -notin $base,"$base.sha256") { throw "Unexpected download $Uri" }
    $remote.Downloads++
    [IO.File]::Copy((Join-Path $package ([IO.Path]::GetFileName($Uri))), $OutFile)
    if ($remote.BadHash -and $Uri -eq "$base.sha256") { [IO.File]::WriteAllText($OutFile, ('0' * 64)) }
}

function Expect-Failure([string] $Reason) {
    try { & $installer }
    catch {
        if ($_.Exception.Message -notlike "*$Reason*") { throw }
        return
    }
    throw "Expected installer failure mentioning $Reason"
}

$env:CARBON_CHANNEL = 'nightly'
Expect-Failure 'CARBON_CHANNEL'
$env:CARBON_CHANNEL = 'stable'
$env:CARBON_VERSION = '../invalid'
Expect-Failure 'Invalid Carbon CLI tag'
$env:CARBON_VERSION = 'latest'
$env:CARBON_CURRENT_VERSION = 'cli-v1.2.0-beta.1'
& $installer
$env:CARBON_CHANNEL = 'beta'
$env:CARBON_CURRENT_VERSION = 'cli-v1.2.0-beta.11'
& $installer
if ($remote.Downloads) { throw 'A stable downgrade or same-version install was attempted.' }

$env:CARBON_CURRENT_VERSION = 'cli-v1.2.0-beta.2'
$remote.Wanted = 'cli-v1.2.0-beta.11'
$remote.BadHash = $true
Expect-Failure 'checksum mismatch'
$env:CARBON_CHANNEL = 'stable'
$env:CARBON_CURRENT_VERSION = 'cli-v1.1.3-beta.1'
$remote.Wanted = 'cli-v1.1.3'
Expect-Failure 'checksum mismatch'
if ([IO.File]::Exists($command) -or [IO.File]::Exists($service)) { throw 'Installed a corrupted package.' }
$remote.BadHash = $false
Expect-Failure 'Unexpected version'

$env:CARBON_VERSION = $realTag
$remote.Wanted = $realTag
& $installer
if ((& $command --version) -ne "carbon $version" -or (& $service --version) -ne "carbon-serve $version") {
    throw 'The pinned pair did not install.'
}
if (Test-Path $receipt) { throw 'An update ran first-time setup.' }

# Force the second rename to fail after the server has already moved.
$stamp = [IO.File]::GetLastWriteTimeUtc($service)
$guard = [IO.File]::Open($command, 'Open', 'Read', 'Read')
try {
    Expect-Failure 'Move'
    if ([IO.File]::GetLastWriteTimeUtc($service) -ne $stamp) { throw 'Rollback lost the old server.' }
} finally { $guard.Dispose() }

try {
    & "$PSScriptRoot/windows-ssh-test.ps1" -Cli $command -Receipt $receipt
    for ($i = 0; $i -lt 100 -and !(Test-Path $replica); $i++) { Start-Sleep -Milliseconds 100 }
    $identity = [Guid]::Parse([IO.File]::ReadAllText($replica))
    $before = [IO.File]::ReadAllLines($receipt)[2]
    & $installer
    if (!($before -as [int]) -or $before -ne [IO.File]::ReadAllLines($receipt)[2]) {
        throw 'Installing replaced a live server process.'
    }
    $null = Get-Process -Id $before
    & $command session ls --all --json
    if ($LASTEXITCODE) { throw 'The upgraded CLI lost contact with the running server.' }
} finally {
    & $command server stop
    if ($LASTEXITCODE) { throw 'The upgraded CLI could not stop the old server.' }
}

# First-time setup puts the pair on PATH, starts it, and can retire old images once unlocked.
$env:CARBON_UPDATING = $null
$original = [Environment]::GetEnvironmentVariable('Path', 'User')
$originalShell = $env:PATH
try {
    [Environment]::SetEnvironmentVariable('Path', '%USERPROFILE%\keep me', 'User')
    & $installer
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    try {
        $raw = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if ($raw -ne "%USERPROFILE%\keep me;$env:CARBON_INSTALL_DIR") { throw 'User PATH entries changed.' }
    } finally { $key.Dispose() }
    & $command server status
    if ($LASTEXITCODE) { throw 'First-time setup did not start the server.' }
    if ([Guid]::Parse([IO.File]::ReadAllText($replica)) -ne $identity) { throw 'Atoms lost its shared folder identity.' }
    if ([IO.Directory]::GetDirectories($env:CARBON_INSTALL_DIR, '.carbon-install-*').Length) {
        throw 'An old install image was left behind.'
    }
} finally {
    [Environment]::SetEnvironmentVariable('Path', $original, 'User')
    $env:PATH = $originalShell
    & $command server stop
    if ($LASTEXITCODE) { throw 'Could not stop the restarted server.' }
}

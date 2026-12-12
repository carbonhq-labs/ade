# Standalone Windows CLI and server. The desktop installer owns its bundled pair.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $repo = 'matthieu-pm/carbonhq'
    $asset = 'carbon-x86_64-pc-windows-msvc.zip'
    $channel = if ($env:CARBON_CHANNEL) { $env:CARBON_CHANNEL } else { 'stable' }
    $pinned = $env:CARBON_VERSION -and $env:CARBON_VERSION -ne 'latest'
    $dir = if ($env:CARBON_INSTALL_DIR) { $env:CARBON_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.local\bin' }
    $dir = [IO.Path]::GetFullPath($dir).TrimEnd('\')
    if ($dir.Contains(';') -or !$dir -or $dir.EndsWith(':')) { throw 'Choose a Carbon install directory outside the drive root, without semicolons.' }
    if ($channel -notin 'stable','beta') { throw 'CARBON_CHANNEL must be stable or beta.' }
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($arch -ne 'AMD64') { throw 'This Carbon CLI build requires Windows x64.' }
    $cli = Join-Path $dir 'carbon.exe'
    $server = Join-Path $dir 'carbon-serve.exe'
    if ([IO.File]::Exists((Join-Path $dir '..\CarbonDesktop.exe'))) { throw 'Update this CLI through the Carbon desktop app.' }

    # Stable sorts after every beta of the same version.
    function Get-CarbonVersion([string] $Tag) {
        if ($Tag -cnotmatch '^cli-v([0-9]+\.[0-9]+\.[0-9]+)(?:-beta\.([0-9]+))?\z') {
            throw "Invalid Carbon CLI tag: $Tag"
        }
        $rank = if ($Matches[2]) { [int]$Matches[2] } else { [int]::MaxValue }
        return [version]::Parse("$($Matches[1]).$rank")
    }

    function Get-CarbonRelease {
        if ($pinned) {
            $null = Get-CarbonVersion $env:CARBON_VERSION
            return $env:CARBON_VERSION
        }
        $latest = $null
        $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=100" -UseBasicParsing
        foreach ($release in $releases) {
            $tag = $release.tag_name
            if ($release.draft -or $tag -cnotmatch '^cli-v[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?\z') { continue }
            if ($channel -eq 'stable' -and $tag.Contains('-beta.')) { continue }
            $assets = $release.assets.name
            if ($asset -notin $assets -or "$asset.sha256" -notin $assets) { continue }
            if (!$latest -or (Get-CarbonVersion $tag) -gt (Get-CarbonVersion $latest)) { $latest = $tag }
        }
        if (!$latest) { throw "No Windows x64 CLI release is available on the $channel channel." }
        return $latest
    }

    function Save-CarbonPair([string] $Tag, [string] $Stage) {
        $url = "https://github.com/$repo/releases/download/$Tag/$asset"
        $zip = Join-Path $Stage $asset
        Invoke-WebRequest -UseBasicParsing -Uri "$url.sha256" -OutFile "$zip.sha256"
        $expected = ([IO.File]::ReadAllText("$zip.sha256").Trim() -split '\s+')[0]
        if ($expected -notmatch '^[a-f0-9]{64}$') { throw 'Missing or invalid Windows CLI checksum.' }
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
        $sha = [Security.Cryptography.SHA256]::Create()
        $reader = [IO.File]::OpenRead($zip)
        try { $actual = [BitConverter]::ToString($sha.ComputeHash($reader)).Replace('-', '') }
        finally { $reader.Dispose(); $sha.Dispose() }
        if ($actual -ne $expected) { throw 'Windows CLI checksum mismatch.' }

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($zip)
        try {
            foreach ($name in 'carbon.exe','carbon-serve.exe') {
                $entry = $archive.GetEntry($name)
                if (!$entry -or !$entry.Length) { throw "The release is missing $name." }
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $Stage $name))
            }
        } finally { $archive.Dispose() }
        $version = $Tag.Substring(5)
        foreach ($binary in 'carbon','carbon-serve') {
            $reported = & (Join-Path $Stage "$binary.exe") --version
            if ($LASTEXITCODE -ne 0 -or $reported -ne "$binary $version") { throw "Unexpected version for $binary in $Tag." }
        }
    }

    function Install-CarbonPair([string] $Stage) {
        # Rename running images on the same volume. An active server keeps its image until its idle restart.
        $saved = @()
        $placed = @()
        try {
            foreach ($name in 'carbon-serve.exe','carbon.exe') {
                $dest = Join-Path $dir $name
                if ([IO.File]::Exists($dest)) {
                    [IO.File]::Move($dest, (Join-Path $Stage "$name.old"))
                    $saved += $name
                }
                [IO.File]::Move((Join-Path $Stage $name), $dest)
                $placed += $name
            }
        } catch {
            foreach ($name in $placed) { [IO.File]::Move((Join-Path $dir $name), (Join-Path $Stage $name)) }
            foreach ($name in $saved) { [IO.File]::Move((Join-Path $Stage "$name.old"), (Join-Path $dir $name)) }
            throw
        }
    }

    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $null = [IO.Directory]::CreateDirectory($dir)
    $lock = [IO.File]::Open((Join-Path $dir '.carbon-install.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try {
        $tag = Get-CarbonRelease
        $keep = !$pinned -and $env:CARBON_CURRENT_VERSION -and
            (Get-CarbonVersion $env:CARBON_CURRENT_VERSION) -ge (Get-CarbonVersion $tag)
        if ($keep) {
            Write-Output "Keeping Carbon $env:CARBON_CURRENT_VERSION."
        } else {
            $stage = Join-Path $dir ('.carbon-install-' + [Guid]::NewGuid().ToString('N'))
            $null = [IO.Directory]::CreateDirectory($stage)
            try {
                Save-CarbonPair $tag $stage
                Install-CarbonPair $stage
                [IO.File]::WriteAllText((Join-Path $stage 'retired'), '')
                Write-Output "Installed Carbon $tag in $dir."
            } finally {
                foreach ($name in $asset, "$asset.sha256", 'carbon.exe', 'carbon-serve.exe') {
                    Remove-Item -LiteralPath (Join-Path $stage $name) -Force -ErrorAction SilentlyContinue
                }
                if (![IO.Directory]::GetFileSystemEntries($stage).Length) { [IO.Directory]::Delete($stage) }
            }
        }
        # A running image can be renamed but may only become deletable on a later update.
        foreach ($old in [IO.Directory]::GetDirectories($dir, '.carbon-install-*')) {
            if ([IO.Path]::GetFileName($old) -notmatch '^\.carbon-install-[a-f0-9]{32}$' -or
                ([IO.File]::GetAttributes($old) -band [IO.FileAttributes]::ReparsePoint) -or
                ![IO.File]::Exists((Join-Path $old 'retired'))) { continue }
            try {
                [IO.File]::Delete((Join-Path $old 'carbon.exe.old'))
                [IO.File]::Delete((Join-Path $old 'carbon-serve.exe.old'))
                [IO.File]::Delete((Join-Path $old 'retired'))
                [IO.Directory]::Delete($old)
            } catch [IO.IOException] { continue } catch [UnauthorizedAccessException] { continue }
        }
        if ([IO.File]::Exists($cli)) {
            & $cli skill install
            if ($LASTEXITCODE -ne 0) { Write-Warning 'Run carbon skill install to retry skill installation.' }
        }
    } finally { $lock.Dispose() }

    if (!$env:CARBON_UPDATING -and !$keep) {
        # Preserve unexpanded references such as %USERPROFILE% and the registry value type.
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
            $raw = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $kind = if ($null -eq $raw) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $key.GetValueKind('Path') }
            $entries = [Environment]::ExpandEnvironmentVariables([string]$raw) -split ';'
            if ($dir -notin $entries) {
                $sep = if ($raw -and !$raw.EndsWith(';')) { ';' } else { '' }
                $key.SetValue('Path', "$raw$sep$dir", $kind)
            }
        } finally { $key.Dispose() }
        if ($dir -notin ($env:PATH -split ';')) { $env:PATH = "$dir;$env:PATH" }
        & $cli setup
        if ($LASTEXITCODE -ne 0) { throw 'Carbon was installed, but setup failed. Run carbon setup to retry.' }
    }
}

$ErrorActionPreference = 'Stop'
$cli = '../target/cli/release/carbon.exe'
$server = '../desktop/src-tauri/target/release/carbon-serve.exe'
if (!$env:CARBON_CLI_VERSION -or (& $cli --version) -ne "carbon $env:CARBON_CLI_VERSION" -or
    (& $server --version) -ne "carbon-serve $env:CARBON_CLI_VERSION") {
    throw 'The Windows CLI and server must report the same release version.'
}
$dir = New-Item -ItemType Directory -Force -Path 'target/windows-package'
$name = 'carbon-x86_64-pc-windows-msvc.zip'
$archive = Join-Path $dir.FullName $name
Compress-Archive -LiteralPath $cli,$server -DestinationPath $archive -Force
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$archive.sha256", "$hash  $name`n", [Text.Encoding]::ASCII)

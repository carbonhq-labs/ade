$ErrorActionPreference = 'Stop'
Write-Output 'CARBON-SSH hello'
$cli = Get-Command carbon.exe -CommandType Application -ErrorAction SilentlyContinue
if (!$cli) { Write-Output 'CARBON-SSH missing'; exit 0 }
Write-Output 'CARBON-SSH starting'
# Keep SSH stdin open for the tunnel, but give setup and its PowerShell child EOF.
$start = [Diagnostics.ProcessStartInfo]::new($cli.Source, 'service start')
$start.UseShellExecute = $false
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$proc = [Diagnostics.Process]::Start($start)
try {
    $proc.StandardInput.Close()
    $out = $proc.StandardOutput.ReadToEndAsync()
    $err = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()
    if ($proc.ExitCode -ne 0) {
        Write-Output 'CARBON-SSH failed'
        Write-Output ($err.Result + $out.Result)
        exit 0
    }
} finally { $proc.Dispose() }
$homeDir = if ($env:CARBON_HOME) { $env:CARBON_HOME } else { Join-Path $env:USERPROFILE '.carbon' }
$receipt = Join-Path $homeDir 'serve-port'
$token = Join-Path $homeDir 'serve-token'
for ($i = 0; $i -lt 100; $i++) {
    if (Test-Path -LiteralPath $receipt) {
        $info = [IO.File]::ReadAllLines($receipt)
        if ($info.Length -ge 3 -and (Get-Process -Id ([int]$info[2]) -ErrorAction SilentlyContinue)) {
            Write-Output ('CARBON-SSH port ' + $info[0])
            break
        }
    }
    Start-Sleep -Milliseconds 100
}
if ($i -eq 100) { Write-Output 'CARBON-SSH failed'; Write-Output 'No running Carbon server reported a port.'; exit 0 }
if (-not (Test-Path -LiteralPath $token)) { Write-Output 'CARBON-SSH notoken'; exit 0 }
$tunnel = Join-Path $homeDir 'tunnel-url'
if (Test-Path -LiteralPath $tunnel) { Write-Output ('CARBON-SSH tunnel ' + [IO.File]::ReadAllText($tunnel).Trim()) }
Write-Output ('CARBON-SSH token ' + [IO.File]::ReadAllText($token).Trim())
while ($null -ne [Console]::ReadLine()) {}

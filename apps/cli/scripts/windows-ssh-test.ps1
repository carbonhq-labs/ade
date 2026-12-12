param([Parameter(Mandatory)][string] $Cli, [Parameter(Mandatory)][string] $Receipt)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use a disposable Windows runner.' }

# Model OpenSSH's per-connection job without opening a listening port on the runner.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class CarbonLoginJob {
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError=true)]
    static extern SafeFileHandle CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref Limits info, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);

    public static SafeFileHandle Attach(IntPtr process) {
        const uint BreakawayOk = 0x800, KillOnJobClose = 0x2000;
        var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        var limits = new Limits { Flags = BreakawayOk | KillOnJobClose };
        if (job.IsInvalid || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)) ||
            !AssignProcessToJobObject(job, process)) {
            var error = new Win32Exception();
            job.Dispose();
            throw error;
        }
        return job;
    }
}
'@

$script = Get-Content "$PSScriptRoot/../../desktop/src-tauri/src/ssh/connect-windows.ps1" -Raw
$body = 'if ([Console]::ReadLine() -ne "start") { exit 1 };' + $script
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($body))
$login = New-Object Diagnostics.Process
$login.StartInfo.FileName = 'powershell.exe'
$login.StartInfo.Arguments = "-NoProfile -NonInteractive -EncodedCommand $encoded"
$login.StartInfo.UseShellExecute = $false
$login.StartInfo.RedirectStandardInput = $true
$login.StartInfo.RedirectStandardOutput = $true
$login.StartInfo.EnvironmentVariables['SSH_CONNECTION'] = '127.0.0.1 50000 127.0.0.1 22'
$login.StartInfo.EnvironmentVariables['PATH'] = "$(Split-Path $Cli);$env:PATH"
$job = $null
if (!$login.Start()) { throw 'Could not start the test login' }
try {
    $job = [CarbonLoginJob]::Attach($login.Handle)
    $login.StandardInput.WriteLine('start')
    foreach ($prefix in 'hello','starting','port ','token ') {
        $line = $login.StandardOutput.ReadLineAsync()
        if (!$line.Wait(30000)) {
            Get-Process -Name 'carbon','carbon-serve','CarbonDesktop','powershell' -ErrorAction SilentlyContinue |
                Select-Object Name,Id,StartTime | Out-Host
            throw "Timed out waiting for $prefix (receipt exists: $(Test-Path $Receipt))"
        }
        if ($line.Result -eq 'CARBON-SSH failed') {
            if ($login.WaitForExit(3000)) { Write-Host $login.StandardOutput.ReadToEnd() }
            throw 'The Windows SSH launcher reported a startup error'
        }
        if (!$line.Result -or !$line.Result.StartsWith("CARBON-SSH $prefix")) {
            throw "SSH setup failed at $prefix"
        }
    }
    $serverId = [int]([IO.File]::ReadAllLines($Receipt)[2])
    $server = Get-Process -Id $serverId
    $null = $server.Handle
    $job.Dispose()
    if (!$login.WaitForExit(5000)) { throw 'Disconnect did not terminate the login' }
    if ($server.WaitForExit(1000)) { throw 'Disconnect killed the background server' }
    $null = & $Cli session ls --all --json
    if ($LASTEXITCODE -or $server.HasExited -or [IO.File]::ReadAllLines($Receipt)[2] -ne "$serverId") {
        throw 'The original server did not answer after disconnect'
    }
    Write-Host 'Verified the same Carbon server answers after the SSH job closes'
} finally {
    if ($job) { $job.Dispose() }
    if (!$job) { $login.StandardInput.Close() }
    $login.Dispose()
}

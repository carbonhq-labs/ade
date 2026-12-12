$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$env:PATH = "$env:LOCALAPPDATA\Carbon\bin;$env:LOCALAPPDATA\Programs\Carbon\bin;$env:USERPROFILE\.local\bin;$env:APPDATA\npm;$env:USERPROFILE\.pi\agent\bin;$env:USERPROFILE\.grok\bin;$userPath;$env:PATH"

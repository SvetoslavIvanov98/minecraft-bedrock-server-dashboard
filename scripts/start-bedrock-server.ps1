param(
  [string]$ServerPath = 'D:\Downloads\bedrock-server-1.26.44.3',
  [string]$LogPath = 'D:\Downloads\bedrock-server-1.26.44.3\server.log'
)

$ErrorActionPreference = 'Stop'
$serverExe = Join-Path $ServerPath 'bedrock_server.exe'
if (-not (Test-Path $serverExe)) {
  throw "Bedrock server executable not found: $serverExe"
}

Set-Location $ServerPath
& $serverExe 2>&1 | Tee-Object -FilePath $LogPath -Append

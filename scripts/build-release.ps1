# 一键构建纯净版 Windows 可下载发布包 (dist/AI-Hub-Local-Windows.zip)
# 自动排除本地 data/ 聊天记录、bridge/ 临时文件和 .git/

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# 构建前先从单一事实源 ../aegis-mcp/cli 自动同步权威安全内核模块
node (Join-Path $PSScriptRoot "sync-aegis-core.js")

$docsGlass = Join-Path $root "docs\glass"
New-Item -ItemType Directory -Path $docsGlass -Force | Out-Null
Copy-Item -Path (Join-Path $root "glass\*") -Destination $docsGlass -Recurse -Force

$distDir = Join-Path $root "dist"
$stageDir = Join-Path $distDir "AI-Hub-Local"
$zipPath = Join-Path $distDir "AI-Hub-Local-Windows.zip"

if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

$includeItems = @(
  "server.js",
  "mcp-stdio.js",
  "package.json",
  "start.bat",
  "launch-cdp-apps.bat",
  "README.md",
  "LICENSE",
  "aegis",
  "drivers",
  "engine",
  "glass",
  "web",
  "extension"
)

foreach ($item in $includeItems) {
  $src = Join-Path $root $item
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination (Join-Path $stageDir $item) -Recurse -Force
  }
}

Compress-Archive -Path $stageDir -DestinationPath $zipPath -CompressionLevel Optimal -Force
Remove-Item -Recurse -Force $stageDir

$sizeKB = [Math]::Round((Get-Item $zipPath).Length / 1KB, 1)
Write-Output "BUILD_SUCCESS: $zipPath ($sizeKB KB)"

# 司直 sizhi Windows 本地安装脚本（无需用户预装 Node）
# 用法：powershell -ExecutionPolicy Bypass -File .\install.ps1 [-SetupAgent]
param(
  [string]$Prefix = "$env:LOCALAPPDATA\sizhi",
  [string]$FromDir = $PSScriptRoot,
  [switch]$SetupAgent
)

$ErrorActionPreference = "Stop"
$srcBin = Join-Path $FromDir "sizhi.exe"
if (-not (Test-Path $srcBin)) { $srcBin = Join-Path $FromDir "bin\sizhi.exe" }
if (-not (Test-Path $srcBin)) { throw "未找到 sizhi.exe（查找 $FromDir）" }

$sums = Join-Path $FromDir "SHA256SUMS"
if (Test-Path $sums) {
  Get-Content $sums | ForEach-Object {
    $parts = $_ -split '\s+', 2
    if ($parts.Count -eq 2) {
      $rel = $parts[1].Trim().TrimStart('*')
      $target = Join-Path $FromDir $rel
      if (Test-Path $target) {
        $actual = (Get-FileHash -Algorithm SHA256 $target).Hash.ToLower()
        if ($actual -ne $parts[0].ToLower()) { throw "SHA-256 校验失败：$rel" }
      }
    }
  }
}

$binDir = Join-Path $Prefix "bin"
$shareDir = Join-Path $Prefix "share\sizhi"
$resDir = Join-Path $shareDir "resources"
New-Item -ItemType Directory -Force -Path $binDir, $shareDir | Out-Null
$destExe = Join-Path $binDir "sizhi.exe"
Copy-Item $srcBin $destExe -Force

$fromRes = Join-Path $FromDir "resources"
if (Test-Path $fromRes) {
  if (Test-Path $resDir) { Remove-Item $resDir -Recurse -Force }
  Copy-Item $fromRes $resDir -Recurse -Force
}

# 二进制自动查找同级 ../resources 与 ../share/sizhi/resources（Windows 下 ../share/sizhi/resources 与 Unix 布局一致）
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$binDir*") {
  [Environment]::SetEnvironmentVariable("Path", "$userPath;$binDir", "User")
  Write-Host "已把 $binDir 加入用户 PATH（新开终端生效）。"
}
Write-Host "已安装二进制：$destExe"
if ($SetupAgent) {
  & $destExe install --executable $destExe
} else {
  Write-Host "接入本机 Agent 一键配置：$destExe install"
}

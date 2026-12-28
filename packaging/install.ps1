# 司直 sizhi Windows 本地安装脚本（无需用户预装 Node）
# 用法：powershell -ExecutionPolicy Bypass -File .\install.ps1 [-SetupAgent]
param(
  [string]$Prefix = "$env:LOCALAPPDATA\sizhi",
  [string]$FromDir = $PSScriptRoot,
  [switch]$SetupAgent,
  [string]$Scope = "",
  [string]$ProjectDir = "",
  [string]$Agent = "auto",
  [string]$ConfigPath = "",
  [string]$SkillDir = "",
  [switch]$Force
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
  $installArgs = @("install", "--executable", $destExe)
  if ($Scope -ne "") { $installArgs += @("--scope", $Scope) }
  if ($ProjectDir -ne "") { $installArgs += @("--project-dir", $ProjectDir) }
  if ($Agent -ne "auto") { $installArgs += @("--agent", $Agent) }
  if ($ConfigPath -ne "") { $installArgs += @("--config", $ConfigPath) }
  if ($SkillDir -ne "") { $installArgs += @("--skill-dir", $SkillDir) }
  if ($Force) { $installArgs += "--force" }
  if ($Scope -eq "" -and $ConfigPath -eq "") {
    $installArgs += @("--scope", "user")
    Write-Host "说明：-SetupAgent 未指定范围，本次明确使用全局用户级（--scope user）接入；如需项目级请传 -Scope project -ProjectDir <目录>。"
  }
  $installArgs += "--yes"
  Write-Host "开始为 Agent 写入 MCP 与 Skill 配置（带 --yes 非交互确认）..."
  & $destExe @installArgs
  if ($LASTEXITCODE -ne 0) { throw "sizhi install 失败，退出码 $LASTEXITCODE（请先加 --dry-run 手动查看预览计划）" }
  Write-Host "完成后请重启对应 Agent（或重开会话）使 MCP 配置生效。"
} else {
  Write-Host "接入本机 Agent（推荐先预览再执行）："
  Write-Host "  & '$destExe' install --scope user --dry-run       # 预览全局用户级计划（不写盘）"
  Write-Host "  & '$destExe' install --scope project --dry-run     # 预览安装到当前项目目录的计划"
  Write-Host "  确认无误后加 --yes 执行（交互式终端不带 --yes 会询问确认）。"
}

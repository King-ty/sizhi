# 司直 sizhi Windows 本地安装脚本（无需用户预装 Node）
# 用法：powershell -ExecutionPolicy Bypass -File .\install.ps1 [-SetupAgent]
param(
  [string]$Prefix = "$env:LOCALAPPDATA\sizhi",
  [string]$FromDir = $PSScriptRoot,
  [switch]$Offline,
  [switch]$NoPath,
  [string]$BaseUrl,
  [string]$CacheDir,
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
$sums = Join-Path $FromDir "SHA256SUMS"
$entry = @(Get-Content -LiteralPath $sums | Where-Object { $_ -cmatch '^[a-f0-9]{64}  sizhi\.exe$' })
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $srcBin).Hash.ToLowerInvariant()
if ($entry.Count -ne 1 -or $entry[0] -cne "$actual  sizhi.exe") { throw "程序 SHA-256 校验失败" }
$binDir = Join-Path $Prefix "bin"
$destExe = Join-Path $binDir "sizhi.exe"
$runtimeArgs = @("runtime", "install", "--prefix", $Prefix, "--from", $FromDir)
if ($Offline) { $runtimeArgs += "--offline" }
if ($BaseUrl) { $runtimeArgs += @("--base-url", $BaseUrl) }
if ($CacheDir) { $runtimeArgs += @("--cache-dir", $CacheDir) }
& $srcBin @runtimeArgs
if ($LASTEXITCODE -ne 0) { throw "安装未完成，请检查发行包完整性和安装目录写权限。" }

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $NoPath -and $userPath -notlike "*$binDir*") {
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

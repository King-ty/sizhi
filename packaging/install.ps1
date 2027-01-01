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
  [switch]$WithMcp,
  [switch]$NoSkill,
  [switch]$Yes,
  [string]$Scope = "",
  [string]$ProjectDir = "",
  [string]$Agent = "auto",
  [string]$ConfigPath = "",
  [string]$SkillDir = "",
  [switch]$Force
)

$ErrorActionPreference = "Stop"
if (-not $SetupAgent -and ($WithMcp -or $NoSkill -or $Yes -or $Force -or $Scope -or $ProjectDir -or $ConfigPath -or $SkillDir -or $Agent -ne "auto")) {
  throw "接入参数需与 -SetupAgent 一起使用。"
}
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
  if ($WithMcp) { $installArgs += "--with-mcp" }
  if ($NoSkill) { $installArgs += "--no-skill" }
  if ($Yes) { $installArgs += "--yes" }
  Write-Host "开始配置 Agent。默认仅安装 Skill，MCP 可选。"
  & $destExe @installArgs
  if ($LASTEXITCODE -ne 0) { throw "sizhi install 失败，退出码 $LASTEXITCODE（请先加 --dry-run 手动查看预览计划）" }
} else {
  Write-Host "接入本机 Agent（推荐先预览再执行）："
  Write-Host "  & '$destExe' install --scope user --dry-run       # 预览全局用户级计划（不写盘）"
  Write-Host "  & '$destExe' install --scope project --dry-run     # 预览安装到当前项目目录的计划"
  Write-Host "  确认无误后加 --yes 执行（交互式终端不带 --yes 会询问确认）。"
}

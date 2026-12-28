$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = [IO.Path]::GetFullPath((Split-Path -Parent (Split-Path -Parent $ScriptDir)))
$RuntimeRoot = [IO.Path]::GetFullPath((Join-Path $ProjectRoot '.runtime\portrait-matting'))
$VenvRoot = $RuntimeRoot
$VenvPython = Join-Path $VenvRoot 'Scripts\python.exe'
$ModelsDir = Join-Path $RuntimeRoot 'models'
# Canonical managed name; rembg's own resolver expects birefnet-portrait.onnx.
$ModelFile = Join-Path $ModelsDir 'birefnet-portrait.onnx'
$LegacyModelFile = Join-Path $ModelsDir 'BiRefNet-portrait-epoch_150.onnx'
$Requirements = Join-Path $ScriptDir 'requirements.txt'
$ModelUrl = 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-portrait-epoch_150.onnx'
$ExpectedMd5 = 'c3a64a6abf20250d090cd055f12a3b67'
$LogFile = Join-Path $RuntimeRoot 'setup.log'

# ---------- containment / reparse-point safety ----------
# Recursive deletion or moves must never escape the project runtime. Everything
# below checks canonical paths and existing symlink/junction components first.
function Assert-ProjectPath([string]$Target, [string]$Label) {
  $canonicalTarget = [IO.Path]::GetFullPath($Target)
  $canonicalProject = [IO.Path]::GetFullPath($ProjectRoot)
  $prefix = $canonicalProject + [IO.Path]::DirectorySeparatorChar
  if (-not $canonicalTarget.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    Fail "拒绝操作项目目录之外的路径（$Label）：$canonicalTarget"
  }
  $relative = $canonicalTarget.Substring($prefix.Length).Replace('\', '/')
  $segments = $relative.Split('/', [StringSplitOptions]::RemoveEmptyEntries)
  $current = $canonicalProject
  foreach ($segment in $segments) {
    $current = Join-Path $current $segment
    $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
    if ($null -ne $item -and (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
      Fail "拒绝递归操作重解析点/符号链接（$Label）：$current"
    }
  }
  return $canonicalTarget
}

function Remove-ProjectPath([string]$Target, [string]$Label) {
  $safe = Assert-ProjectPath $Target $Label
  if (Test-Path -LiteralPath $safe) {
    Remove-Item -LiteralPath $safe -Recurse -Force
  }
}

function Get-VerifiedModel([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  $item = Get-Item -LiteralPath $Path -Force
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    Fail "模型文件是重解析点，拒绝使用：$Path"
  }
  $actual = (Get-FileHash -LiteralPath $Path -Algorithm MD5).Hash.ToLowerInvariant()
  if ($actual -eq $ExpectedMd5) { return $Path }
  return $null
}

function Write-Step([string]$Message) {
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
  Write-Host $line
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}

function Fail([string]$Message) {
  Write-Step "错误：$Message"
  Write-Host ''
  Write-Host '本地抠像准备失败。请保留以上信息并重新运行“准备本地抠像.cmd”。' -ForegroundColor Red
  exit 1
}

function Test-PythonVersion([string]$Exe) {
  try {
    $version = & $Exe -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $version) { return $false }
    $parts = $version.Trim().Split('.')
    $major = [int]$parts[0]
    $minor = [int]$parts[1]
    return ($major -eq 3 -and $minor -ge 11)
  } catch {
    return $false
  }
}

function Find-Python {
  $py = Get-Command py -ErrorAction SilentlyContinue
  if ($py) {
    foreach ($version in @('3.13', '3.12', '3.11')) {
      try {
        $candidate = & $py.Source "-$version" -c "import sys; print(sys.executable)" 2>$null
        if ($LASTEXITCODE -eq 0 -and $candidate -and (Test-PythonVersion $candidate.Trim())) {
          return $candidate.Trim()
        }
      } catch { }
    }
  }
  foreach ($name in @('python3.13', 'python3.12', 'python3.11', 'python')) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd -and (Test-PythonVersion $cmd.Source)) { return $cmd.Source }
  }
  return $null
}

New-Item -ItemType Directory -Force -Path $RuntimeRoot, $ModelsDir | Out-Null
Write-Step '开始准备 2VN 本地抠像运行环境（仅写入项目 .runtime，不改动系统 Python 或 ComfyUI）。'

if (-not (Test-Path -LiteralPath $Requirements)) {
  Fail "缺少依赖清单：$Requirements"
}

$python = Find-Python
$venvReady = (Test-Path -LiteralPath $VenvPython) -and (Test-PythonVersion $VenvPython)
if (-not $venvReady) {
  if (-not $python) {
    Fail '未找到 Python 3.11 或更高版本。请安装 Python 3.11+ 后重新运行本脚本。'
  }
  Write-Step "使用 Python：$python"
  # Rebuild only venv-owned entries: the verified model and logs stay intact.
  Write-Step '现有虚拟环境不可用，重建项目内虚拟环境（保留已校验模型）。'
  foreach ($name in @('Scripts', 'Lib', 'Lib64', 'Include', 'pyvenv.cfg')) {
    Remove-ProjectPath (Join-Path $VenvRoot $name) "虚拟环境 $name"
  }
  Write-Step '创建项目内虚拟环境…'
  & $python -m venv $VenvRoot
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $VenvPython)) {
    Fail '创建虚拟环境失败。请检查磁盘空间与 Python 安装是否完整。'
  }
}

if (-not (Test-PythonVersion $VenvPython)) {
  Fail '项目内虚拟环境的 Python 版本低于 3.11，请删除 .runtime\portrait-matting 后重新运行。'
}

Write-Step '安装/校验 CPU 版抠像依赖（rembg 2.0.87；仅使用本地 CPU，不占用 ComfyUI GPU）。'
& $VenvPython -m pip install --disable-pip-version-check --only-binary=:all: -r $Requirements
if ($LASTEXITCODE -ne 0) {
  Fail '依赖安装失败。请检查网络连接后重试；日志见 .runtime\portrait-matting\setup.log。'
}
& $VenvPython -c "import rembg, PIL, numpy; print('rembg', rembg.__version__)"
if ($LASTEXITCODE -ne 0) {
  Fail '依赖已安装但导入失败，请删除 .runtime\portrait-matting 后重新运行。'
}

$verifiedModel = Get-VerifiedModel $ModelFile
if (-not $verifiedModel -and (Test-Path -LiteralPath $LegacyModelFile)) {
  # Reuse Root's already-downloaded official file instead of a second 973 MB download.
  $verifiedModel = Get-VerifiedModel $LegacyModelFile
  if ($verifiedModel) {
    Assert-ProjectPath $LegacyModelFile '旧模型文件' | Out-Null
    Assert-ProjectPath $ModelFile '规范模型目标' | Out-Null
    Move-Item -LiteralPath $LegacyModelFile -Destination $ModelFile -Force
    Write-Step '复用并规范了已有抠像模型文件名。'
    $verifiedModel = $ModelFile
  }
}

if (-not $verifiedModel) {
  if (Test-Path -LiteralPath $ModelFile) {
    Write-Step '现有模型校验失败，将重新下载。'
    Remove-ProjectPath $ModelFile '损坏的模型文件'
  }
  $tempFile = "$ModelFile.part"
  Assert-ProjectPath $tempFile '模型临时文件' | Out-Null
  if (Test-Path -LiteralPath $tempFile) { Remove-ProjectPath $tempFile '模型临时文件' }
  Write-Step '下载官方 BiRefNet-portrait 模型（约数百 MB，请保持网络连接）…'
  try {
    Invoke-WebRequest -Uri $ModelUrl -OutFile $tempFile -UseBasicParsing -TimeoutSec 1800
  } catch {
    if (Test-Path -LiteralPath $tempFile) { Remove-ProjectPath $tempFile '模型临时文件' }
    Fail "模型下载失败：$($_.Exception.Message)"
  }
  $actual = (Get-FileHash -LiteralPath $tempFile -Algorithm MD5).Hash.ToLowerInvariant()
  if ($actual -ne $ExpectedMd5) {
    Remove-ProjectPath $tempFile '模型临时文件'
    Fail "模型 MD5 校验失败（实际 $actual）。请重新运行以重新下载。"
  }
  Assert-ProjectPath $ModelFile '模型目标' | Out-Null
  Move-Item -LiteralPath $tempFile -Destination $ModelFile -Force
  Write-Step '模型下载并校验完成。'
} else {
  Write-Step '抠像模型已存在且校验通过，直接复用。'
}

$env:INKSCENE_MATTING_RUNTIME = $RuntimeRoot
Write-Step "准备完成。运行位置：$RuntimeRoot"
Write-Step '以后生成角色立绘时会自动使用本地抠像；已有立绘可在阅读页或角色工作室中手动优化。'
Write-Host ''
Write-Host '本地抠像环境已准备完成。' -ForegroundColor Green
Write-Host "Python：$VenvPython"
Write-Host "模型：$ModelFile"
exit 0

# 一键自检：发现端点、握手、列出工具、跑完整 selftest。
# 用法： .\check.ps1

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$python = $env:YINGDAO_MCP_PYTHON
if (-not $python) {
    $python = (Get-Command python -ErrorAction SilentlyContinue).Source
}
if (-not $python) {
    Write-Error 'Python not found. Install Python 3.7+ or set YINGDAO_MCP_PYTHON.'
    exit 1
}

Write-Host "python: $python" -ForegroundColor Cyan
& $python -X utf8 (Join-Path $here 'server.py') --check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ''
& $python -X utf8 (Join-Path $here 'selftest.py')
exit $LASTEXITCODE

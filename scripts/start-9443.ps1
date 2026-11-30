param(
    [ValidateSet('start','status','stop')][string]$Action = 'start',
    [switch]$Build
)
# GitHub 最新版独立启动脚本：运行在 https://localhost:9443（独立项目 dataset-platform-r2-9443，不碰 8443 旧栈）
$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location $workspace
try {
    $env:TEMP = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Temp'
    $env:TMP = $env:TEMP
    $python = if (Test-Path (Join-Path $workspace '.venv\Scripts\python.exe')) {
        Join-Path $workspace '.venv\Scripts\python.exe'
    } else {
        'python'
    }
    & $python scripts/stage_desktop_deployment.py
    if ($LASTEXITCODE -ne 0) { throw 'Desktop staging failed.' }

    $composeArgs = @(
        'compose',
        '-p', 'dataset-platform-r2-9443',
        '--env-file', 'deployment/compose.env.local',
        '-f', 'deployment/compose.yml'
    )
    if (Test-Path -LiteralPath (Join-Path $workspace 'deployment/secrets/smtp_password')) {
        $composeArgs += @('-f', 'deployment/compose.smtp.yml')
    }
    if ((Test-Path -LiteralPath (Join-Path $workspace 'deployment/secrets/retrieval_qdrant_key')) -and
        (Test-Path -LiteralPath (Join-Path $workspace 'deployment/secrets/retrieval_encoder_key'))) {
        $composeArgs += @('--profile', 'retrieval', '-f', 'deployment/compose.retrieval.yml')
    }
    $composeArgs += @(
        '-f', 'deployment/compose.desktop.local',
        '-f', 'deployment/compose.9443.yml'
    )
    switch ($Action) {
        'start' {
            if ($Build) {
                & docker @composeArgs build api web clamav
                if ($LASTEXITCODE -ne 0) { throw 'Docker build failed.' }
            }
            & docker @composeArgs up -d
            if ($LASTEXITCODE -ne 0) { throw 'Docker compose up failed.' }
            & docker @composeArgs ps
            Write-Host ''
            Write-Host 'GitHub 最新版已启动，访问地址：https://localhost:9443' -ForegroundColor Green
            Write-Host '（首次打开浏览器若提示自签证书警告，点击「高级 -> 继续访问 localhost」即可）'
        }
        'status' {
            & docker @composeArgs ps
        }
        'stop' {
            & docker @composeArgs stop
            Write-Host 'dataset-platform-r2-9443 已停止（数据卷已保留，下次 start 可继续使用）。'
        }
    }
} finally {
    Pop-Location
}

param(
    [ValidateSet('Start','Stop','Setup','Check')][string]$Action='Start',
    [switch]$NoBrowser
)
. "$PSScriptRoot\credential.ps1"
if ([Console]::IsOutputRedirected) { [Console]::OutputEncoding = [Text.Encoding]::UTF8 }
$ErrorActionPreference='Stop'
$bridge='http://127.0.0.1:17475'
$homeUrl='http://127.0.0.1:17471'
$logFile=Join-Path $stateDir 'startup.log'

function Get-CanvasStatus {
    try {
        $data=Invoke-RestMethod -UseBasicParsing -Uri "$bridge/health" -MaximumRedirection 0 -TimeoutSec 2
        if ($data.app -eq 'Canvas75Dev') { return $data }
    } catch {}
    return $null
}
function Stop-CanvasService {
    if (!(Get-CanvasStatus)) { return }
    $localToken=[IO.File]::ReadAllText((Join-Path $stateDir 'bridge.id')).Trim()
    $null=Invoke-RestMethod -UseBasicParsing -Method Post -Uri "$bridge/close" -MaximumRedirection 0 -Headers @{Authorization="Bearer $localToken"} -TimeoutSec 4
    for ($i=0;$i -lt 80;$i++) {
        Start-Sleep -Milliseconds 200
        if (!(Get-CanvasStatus)) { return }
    }
    throw 'STOP_FAILED'
}
function Start-CanvasService {
    $key=Get-CanvasKey
    if (!$key) {
        if ($NoBrowser -or !(Set-CanvasKey)) { throw 'NO_KEY' }
        $key=Get-CanvasKey
    }
    if (!$key) { throw 'NO_KEY' }
    $si=New-Object Diagnostics.ProcessStartInfo
    $node = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
    if (!(Test-Path -LiteralPath $node)) { $node=(Get-Command node.exe -CommandType Application).Source }
    $si.FileName=$node
    $si.WorkingDirectory=$PSScriptRoot
    $si.Arguments='service.mjs'
    $si.CreateNoWindow=$true
    $si.WindowStyle='Hidden'
    $si.UseShellExecute=$false
    $si.RedirectStandardInput=$true
    $si.EnvironmentVariables.Remove('CANVAS75_DEV_API_KEY')
    $si.EnvironmentVariables.Remove('OPENAI_API_KEY')
    $si.EnvironmentVariables['PATH']=(Split-Path $si.FileName -Parent)+';'+$env:PATH
    $si.EnvironmentVariables.Remove('NODE_OPTIONS')
    $process=[Diagnostics.Process]::Start($si)
    try {
        $bytes=[Text.Encoding]::UTF8.GetBytes($key)
        $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
        $process.StandardInput.BaseStream.Flush()
    } finally {
        $process.StandardInput.Close()
        $key=$null
        if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
    }
    return $process
}
try {
    if ($Action -eq 'Stop') { Stop-CanvasService; Write-Host '已停止无限画布开发版。'; exit 0 }
    if ($Action -eq 'Check') {
        $health=Get-CanvasStatus
        if (!$health.ready) { throw 'NOT_READY' }
        $payload='{"groupId":"local-75api-models","format":"openai"}'
        $models=Invoke-RestMethod -UseBasicParsing -Uri "$homeUrl/api/channels/models" -Method Post -ContentType 'application/json' -Body $payload -TimeoutSec 30
        Write-Output ($health | ConvertTo-Json -Compress)
        Write-Output "75API via Canvas: $($models.Count) models. HappyWan: $($models -contains 'happywan')."
        exit 0
    }
    if ($Action -eq 'Setup') {
        if ($env:CANVAS75_DEV_API_KEY) { Write-Host '当前由 CANVAS75_DEV_API_KEY 环境变量提供密钥。'; exit 0 }
        if (!(Set-CanvasKey)) { exit 0 }
        Stop-CanvasService
    }
    $state=Get-CanvasStatus
    if (!$state) {
        Write-Host '正在启动无限画布开发版并连接 75API…'
        $proc=Start-CanvasService
    }
    for ($i=0;$i -lt 170 -and !$state.ready;$i++) {
        Start-Sleep -Milliseconds 300
        $state=Get-CanvasStatus
        if ($proc -and $proc.HasExited -and !$state) { throw 'START_FAILED' }
    }
    if (!$state.ready -or $state.url -ne $homeUrl) { throw 'NOT_READY' }
    $null=Invoke-RestMethod -UseBasicParsing -Uri "$homeUrl/health" -TimeoutSec 5
    Write-Host "无限画布开发版已启动   $homeUrl"
    Write-Host "75API   视频 $($state.video)   图像 $($state.image)   文本 $($state.text)"
    if (!$state.online) { Write-Host '网络暂时不可用，正在使用上次的模型列表。' }
    if (!$NoBrowser) { Start-Process -FilePath $homeUrl }
    exit 0
} catch {
    $brief=$_.Exception.Message
    if (Test-Path -LiteralPath $logFile) {
        $last=Get-Content -LiteralPath $logFile -Tail 1 -Encoding UTF8
        if ($brief -eq 'START_FAILED' -and $last) { $brief=$last }
    }
    if ($brief -notmatch '^[a-zA-Z0-9_ ./:-]+$') { $brief='LOCAL_ERROR' }
    Write-Host "操作未完成 ($brief)。请检查网络、密钥或本机端口 17471 和 17475。"
    exit 1
}

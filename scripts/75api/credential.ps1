$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$dataDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\Canvas75-DevData'))
$stateDir = Join-Path $dataDir 'state'
$credentialFile = Join-Path $stateDir '75api.dpapi'
[void][IO.Directory]::CreateDirectory($stateDir)
$ignore = Join-Path $dataDir '.gitignore'
if (![IO.File]::Exists($ignore)) { [IO.File]::WriteAllText($ignore, "*`r`n") }

function Get-CanvasKey {
    if ($env:CANVAS75_DEV_API_KEY -and $env:CANVAS75_DEV_API_KEY.Trim()) { return $env:CANVAS75_DEV_API_KEY.Trim() }
    # The optional shared credential is read-only. Setup always writes to the development profile.
    $source = $credentialFile
    if (![IO.File]::Exists($source)) {
        $source = Join-Path $dataDir '..\Canvas75\state\75api.dpapi'
    }
    if ([IO.File]::Exists($source)) {
        try {
            $secure = ConvertTo-SecureString -String ([IO.File]::ReadAllText($source))
            return [Net.NetworkCredential]::new('', $secure).Password
        } catch { return $null }
    }
}

function Set-CanvasKey {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Net.Http
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object Windows.Forms.Form
    $form.Text = '无限画布开发版  |  设置独立的 75API 密钥'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.Font = New-Object Drawing.Font('Microsoft YaHei UI', 10)
    $form.ClientSize = New-Object Drawing.Size(570,264)
    $form.AutoScaleMode = 'Font'
    $form.TopMost = $true
    $label = New-Object Windows.Forms.Label
    $label.SetBounds(22,18,530,74)
    $label.Text = "请输入 75API 专用密钥。验证通过后将用当前 Windows 账户加密保存。`r`n只读取 https://www.75api.com/v1/models，不提交生成任务。"
    $box = New-Object Windows.Forms.TextBox
    $box.SetBounds(24,100,520,32)
    $box.UseSystemPasswordChar = $true
    $box.MaxLength = 4096
    $msg = New-Object Windows.Forms.Label
    $msg.SetBounds(22,141,530,50)
    $msg.ForeColor = [Drawing.Color]::DarkSlateBlue
    $msg.Text = '密钥仅发送到 www.75api.com，可随时重新设置。'
    $ok = New-Object Windows.Forms.Button
    $ok.SetBounds(372,199,172,42)
    $ok.Text = '验证并加密保存'
    $cancel = New-Object Windows.Forms.Button
    $cancel.SetBounds(248,199,108,42)
    $cancel.Text = '取消'
    $cancel.DialogResult = 'Cancel'
    $form.Controls.AddRange(@($label,$box,$msg,$ok,$cancel))
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $form.ActiveControl = $box
    $ok.Add_Click({
        $keyText = $box.Text.Trim()
        if (!$keyText -or $keyText -match '[^!-~]') { $msg.Text='请检查密钥格式。'; return }
        $ok.Enabled=$false
        $msg.Text='正在向 75API 验证，请稍候…'
        $form.Refresh()
        $handler=New-Object Net.Http.HttpClientHandler
        $handler.AllowAutoRedirect=$false
        $handler.UseCookies=$false
        $http=New-Object Net.Http.HttpClient($handler)
        $http.Timeout=[TimeSpan]::FromSeconds(20)
        $reply=$null
        try {
            $http.DefaultRequestHeaders.Authorization=[Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',$keyText)
            $reply=$http.GetAsync('https://www.75api.com/v1/models').GetAwaiter().GetResult()
            if (!$reply.IsSuccessStatusCode) { $msg.Text="验证失败（HTTP $([int]$reply.StatusCode)），请检查密钥。"; return }
            $payload=$reply.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
            if (!($payload.data -is [array]) -or !$payload.data.Count) { $msg.Text='没有读到可用模型，请检查权限。'; return }
            $secret = ConvertTo-SecureString -String $keyText -AsPlainText -Force
            $encrypted = ConvertFrom-SecureString -SecureString $secret
            [IO.File]::WriteAllText($credentialFile,$encrypted)
            $form.Tag = [int]$payload.data.Count
            $form.DialogResult='OK'
        } catch {
            $msg.Text='连接或加密保存失败，请检查网络后重试。'
        } finally {
            if ($reply) { $reply.Dispose() }
            $keyText=$null
            $http.Dispose()
            $ok.Enabled=$true
        }
    })
    try {
        if ($form.ShowDialog() -eq 'OK') { return $form.Tag }
        return 0
    } finally { $box.Clear(); $form.Dispose() }
}

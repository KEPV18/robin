# Exercise the packaged Rust executable against real UIA controls on Windows.
# A separate process pumps the test window's message loop during COM calls.
param([string] $Fixture = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
if ($Fixture) {
    $form = [Windows.Forms.Form]::new()
    $form.Text = $Fixture
    $form.StartPosition = 'CenterScreen'
    $button = [Windows.Forms.Button]::new()
    $button.Text = 'Review'
    $password = [Windows.Forms.TextBox]::new()
    $password.Top = 50
    $password.UseSystemPasswordChar = $true
    $password.AccessibleName = 'Protected fixture label'
    $password.Text = 'Fixture sample'
    $form.Controls.AddRange(@($button, $password))
    $form.Add_Shown({ Write-Host "Test form visible at $($form.Bounds) with handle $($form.Handle)" })
    [Windows.Forms.Application]::Run($form)
    return
}
$exe = (Resolve-Path 'dist/Robin/resources/app/runtime/robin-access.exe').Path
$title = "Robin UIA test $PID"
$child = Start-Process pwsh.exe -NoNewWindow -ArgumentList @(
    '-NoProfile','-STA','-File', ('"' + $PSCommandPath + '"'), '-Fixture', ('"' + $title + '"')
) -PassThru
try {
    $screen = [Windows.Forms.SystemInformation]::VirtualScreen
    $display = @{ x=$screen.X; y=$screen.Y; width=$screen.Width; height=$screen.Height
                  scale=1; origin=@{x=$screen.X; y=$screen.Y} }
    Write-Host "UI Automation test screen $screen"
    $request = @{ action='elements'; app=$title; screens=@($display) }
    for ($i=0; $i -lt 30; $i++) {
        if ($child.HasExited) { throw "Fixture failed to launch, exit code $($child.ExitCode)" }
        $reply = ($request | ConvertTo-Json -Compress -Depth 5 | & $exe) | ConvertFrom-Json
        if ($reply.ok -and $reply.password) { break }
        Start-Sleep -Milliseconds 300
    }
    if (!$reply.ok -or $reply.window.title -ne $title) {
        $child.Refresh()
        $query = @{ action='windows'; screens=@($display) }
        $list = ($query | ConvertTo-Json -Compress -Depth 5 | & $exe) | ConvertFrom-Json
        throw "Test window was not found. $($reply.error) Process handle $($child.MainWindowHandle), visible windows $($list.windows.Count)"
    }
    if (!($reply.elements | Where-Object { $_.name -eq 'Review' -and $_.type -eq 'Button' })) { throw 'Missing button' }
    if (!$reply.password -or ($reply | ConvertTo-Json -Depth 5) -match 'Protected fixture label|Fixture sample') {
        throw 'Password redaction failed'
    }
    $request.screens = @()
    $reply = ($request | ConvertTo-Json -Compress -Depth 5 | & $exe) | ConvertFrom-Json
    if ($reply.ok -or $reply.elements) { throw 'An unselected display was read' }
    Write-Host 'Button, password protection and display filtering passed.'
} finally {
    if (!$child.HasExited) { $child.Kill() }
}

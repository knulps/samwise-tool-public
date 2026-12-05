# samwise 웹 보드를 로그인할 때 저절로 띄우는 작업 스케줄러 작업 "samwise serve" 를 등록한다.
# 이 파일이 등록 내용의 정본이다 — README 에 명령을 따로 적지 않는다.
# 다시 실행하면 같은 이름의 작업을 덮어쓴다. 등록 해제: Unregister-ScheduledTask "samwise serve" -Confirm:$false
$ErrorActionPreference = 'Stop'
$name = 'samwise serve'
$wrapper = Join-Path $PSScriptRoot 'serve-autostart.cmd'
if (-not (Test-Path $wrapper)) { throw "래퍼가 없습니다: $wrapper" }

# conhost --headless: 창 없이 실행. 대신 래퍼의 종료 코드를 삼키므로(항상 0) 작업 이력의 결과 코드는
# 성공 여부를 말해 주지 않는다 — 실제 상태는 포트 4321 과 ~/samwise/serve.log 로 본다.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" `
  -Argument "--headless `"$wrapper`"" -WorkingDirectory (Split-Path $PSScriptRoot -Parent)

$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$trigger.Delay = 'PT15S'

# -ExecutionTimeLimit 0 이 없으면 기본값(3일)에 걸려 서버가 사흘마다 죽는다.
# 배터리 옵션 둘이 없으면 노트북에서 배터리로 로그인할 때 안 뜨고, 콘센트를 뽑으면 죽는다.
# 재시작(RestartCount)은 넣지 않는다 — conhost 가 종료 코드를 삼켜 어차피 발동하지 않는다. 죽으면 Start-ScheduledTask 로 다시 띄운다.
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
  -Description 'samwise 웹 보드(127.0.0.1:4321) 로그인 시 자동 실행' -Force | Out-Null
Write-Host "등록했습니다: '$name' -> $wrapper"
Write-Host "지금 띄우기: Start-ScheduledTask '$name'"

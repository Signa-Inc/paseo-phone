# Установщик «Пульт компьютера». Собирается в один файл install.cmd (tools/build-installer.mjs).
# Сборка подставляет сверху $payload (плагин) и $version.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$test = $env:PHONE_TEST -eq '1' # проверка установщика: ничего не ставит и не трогает автозагрузку
if ($test -and -not ($env:PASEO_HOME -and $env:PHONE_PORT -and $env:PHONE_DIR -and $env:PHONE_TELEGRAM)) {
  throw 'Для проверки нужны свои PASEO_HOME, PHONE_PORT, PHONE_DIR и PHONE_TELEGRAM'
}
$paseoHome = if ($env:PASEO_HOME) { $env:PASEO_HOME } else { Join-Path $HOME '.paseo' }
# Где уже стоит плагин: точный путь записан в настройках Paseo, искать по дискам не нужно.
function Find-Phone {
  try {
    $path = ([IO.File]::ReadAllText((Join-Path $paseoHome 'config.json')) | ConvertFrom-Json).plugins.'power-buttons'.path
    if ($path -and (Split-Path $path -Leaf) -eq 'power-buttons' -and (Test-Path (Join-Path $path 'index.server.ts'))) { Split-Path $path }
  } catch { }
}
$found = Find-Phone
$target = if ($found) { $found } elseif ($env:PHONE_DIR) { $env:PHONE_DIR } else { Join-Path $env:LOCALAPPDATA 'PaseoPhone' }
$port = if ($env:PHONE_PORT) { $env:PHONE_PORT } else { '6767' }
$telegram = if ($test) { $env:PHONE_TELEGRAM } else { 'https://api.telegram.org' }
$releases = if ($test) { "$($env:PHONE_TELEGRAM)/latest" } else { 'https://api.github.com/repos/Signa-Inc/paseo-phone/releases/latest' }
$botSeconds = if ($test) { 20 } else { 75 }     # сколько ждать, пока бот выйдет на связь
$pressSeconds = if ($test) { 15 } else { 120 }  # сколько ждать нажатия кнопки
$configFile = Join-Path $paseoHome 'phone.json'
$healthFile = Join-Path $paseoHome 'phone-health.json'
$logFile = Join-Path $target 'install.log'
$utf8 = New-Object Text.UTF8Encoding $false
$warnings = New-Object Collections.Generic.List[string]
$token = ''; $chat = ''

# --- вывод: всё, кроме токена, попадает и в журнал установки
function Write-Log($text) {
  if ($token) { $text = "$text".Replace($token, '<токен>') }
  try { [IO.File]::AppendAllText($logFile, "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $text`r`n", $utf8) } catch { }
}
function Write-Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan; Write-Log "== $text" }
function Write-Ok($text) { Write-Host "   $text" -ForegroundColor Green; Write-Log $text }
function Write-Note($text) { Write-Host "   $text" -ForegroundColor Yellow; Write-Log "! $text" }
function Add-Warning($text) { Write-Note $text; $warnings.Add($text) }
function Read-Yes($question) { (Read-Host "$question [Enter = да, n = нет]") -notmatch '^(n|н|нет|no)$' }

# Щелчок мышью по окну cmd включает выделение, и программа замирает, будто зависла. Выключаем.
function Disable-WindowFreeze {
  try {
    $console = Add-Type -Name Console -Namespace Phone -PassThru -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int id);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr handle, out uint mode);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr handle, uint mode);
'@
    $handle = $console::GetStdHandle(-10); $mode = [uint32]0
    if ($console::GetConsoleMode($handle, [ref]$mode)) {
      $console::SetConsoleMode($handle, ($mode -band (-bnot [uint32]0x40)) -bor 0x80) | Out-Null
    }
  } catch { }
}

# --- программы
function Update-Path {
  $env:Path = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine'),
    [Environment]::GetEnvironmentVariable('Path', 'User'),
    (Join-Path $HOME '.local\bin'),
    (Join-Path $env:APPDATA 'npm')
  ) -join ';'
}
# Настоящая программа, а не заглушка Microsoft Store.
function Find-Program($name) {
  Get-Command $name -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Source -notlike '*\WindowsApps\python*' } |
    Select-Object -First 1 -ExpandProperty Source
}
function Install-Package($id, $title) {
  Write-Host "   Ставлю $title (это может занять несколько минут)..."
  $process = Start-Process winget -NoNewWindow -PassThru -ArgumentList "install --id $id --exact --silent --accept-package-agreements --accept-source-agreements"
  $null = $process.Handle
  if (-not $process.WaitForExit(20 * 60000)) {
    taskkill.exe /T /F /PID $process.Id 2>&1 | Out-Null
    Write-Note "$title ставится дольше 20 минут, остановил."
  }
  Write-Log "winget $id, код $($process.ExitCode)"
  Update-Path
}
# Paseo могли поставить в любую папку: смотрим обычные места, прежние настройки, запущенную службу и реестр.
function Find-Paseo($known) {
  $places = @(
    $known
    Join-Path $env:LOCALAPPDATA 'Programs\Paseo'
    Join-Path $env:ProgramFiles 'Paseo'
    Get-Process Paseo -ErrorAction SilentlyContinue | Where-Object { $_.Path } | ForEach-Object { Split-Path $_.Path }
    foreach ($key in 'HKCU:\Software', 'HKLM:\Software', 'HKLM:\Software\WOW6432Node') {
      Get-ItemProperty "$key\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like 'Paseo*' } | ForEach-Object {
          $_.InstallLocation
          if ($_.DisplayIcon) { Split-Path ($_.DisplayIcon -replace ',\d+$', '').Trim('"') }
        }
    }
  )
  $places | Where-Object { $_ -and (Test-Path (Join-Path $_ 'resources\bin\paseo.cmd')) } | Select-Object -First 1
}
# Команда Paseo с ограничением по времени: зависшая служба не подвесит установщик.
function Invoke-Paseo($arguments, $seconds = 40) {
  $out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
  try {
    $process = Start-Process $env:ComSpec -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err `
      -ArgumentList "/d /c `"`"$paseo`" $arguments --home `"$paseoHome`"`""
    $null = $process.Handle
    $finished = $process.WaitForExit($seconds * 1000)
    if (-not $finished) { taskkill.exe /T /F /PID $process.Id 2>&1 | Out-Null; Start-Sleep 1 }
    $result = [pscustomobject]@{
      ok = $finished -and $process.ExitCode -eq 0
      text = [IO.File]::ReadAllText($out)
      error = if ($finished) { [IO.File]::ReadAllText($err).Trim() } else { "нет ответа за $seconds с" }
    }
    Write-Log "paseo ${arguments}: $(if ($result.ok) { 'ок' } else { $result.error })"
    $result
  } finally { Remove-Item $out, $err -Force -Confirm:$false -ErrorAction SilentlyContinue }
}
function Read-Json($text) {
  $at = $text.IndexOfAny('[{'.ToCharArray())
  if ($at -lt 0) { return }
  try { $text.Substring($at) | ConvertFrom-Json } catch { }
}

# --- Telegram
function Invoke-Bot($token, $method, $body) {
  $request = @{ Uri = "$telegram/bot$token/$method"; Method = 'Post'; TimeoutSec = 40 }
  if ($body) { $request.Body = $body }
  (Invoke-RestMethod @request).result
}
# Почему Telegram не ответил: token — не принял токен, network — не достучались.
function Get-BotProblem($failure) {
  $response = $failure.Exception.Response
  if ($response -and [int]$response.StatusCode -in 401, 404) { 'token' } else { 'network' }
}
$networkHelp = 'Нет связи с Telegram. Проверь интернет. Если Telegram у тебя работает только через VPN, включи VPN для всего компьютера (режим TUN), а не только для браузера.'

function Connect-Bot {
  Write-Host '   1. В Telegram открой @BotFather и отправь /newbot.'
  Write-Host '   2. Придумай имя и адрес бота (адрес должен заканчиваться на bot).'
  Write-Host '   3. Скопируй токен, который пришлёт BotFather, и вставь сюда (правая кнопка мыши).'
  $me = $null
  while (-not $me) {
    $script:token = (Read-Host '   Токен').Trim()
    if (-not $script:token) { continue }
    try { $me = Invoke-Bot $script:token 'getMe' }
    catch {
      if ((Get-BotProblem $_) -eq 'token') { Write-Note 'Telegram не принял токен. Скопируй его целиком и попробуй ещё раз.' }
      else { Write-Note $networkHelp }
    }
  }
  Clear-Host
  Write-Ok "Бот найден: @$($me.username)"
  Write-Host "   Теперь открой https://t.me/$($me.username) со СВОЕГО аккаунта и отправь боту любое сообщение."
  $script:chat = ''; $offset = 0; $failed = 0
  while (-not $script:chat) {
    try {
      Invoke-Bot $script:token 'deleteWebhook' | Out-Null
      $updates = Invoke-Bot $script:token 'getUpdates' @{ offset = $offset; timeout = 20 }
      $failed = 0
    } catch {
      $failed++
      if ($failed -eq 3) { Write-Note 'Не получается прочитать сообщения бота. Если он уже запущен на другом компьютере, выключи его там.' }
      Start-Sleep 3
      continue
    }
    foreach ($update in $updates) {
      $offset = $update.update_id + 1
      $from = $update.message.from
      if ($script:chat -or -not $from -or $update.message.chat.type -ne 'private') { continue }
      $name = "$($from.first_name) $($from.last_name)".Trim()
      if ($from.username) { $name += " (@$($from.username))" }
      if (Read-Yes "   Сообщение от: $name. Это ты?") { $script:chat = "$($from.id)" }
      else { Write-Note 'Жду сообщение от тебя...' }
    }
  }
  try { Invoke-Bot $script:token 'sendMessage' @{ chat_id = $script:chat; text = 'Бот привязан. Заканчиваю установку на компьютере.' } | Out-Null } catch { }
  Write-Ok 'Бот будет слушаться только этот аккаунт.'
}

# --- версии
function Get-Latest {
  try {
    $release = Invoke-RestMethod $releases -TimeoutSec 10 -Headers @{ 'User-Agent' = 'installer' }
    $asset = $release.assets | Where-Object { $_.name -eq 'install.cmd' } | Select-Object -First 1
    if ($asset) { [pscustomobject]@{ version = [version]($release.tag_name -replace '^v', ''); url = $asset.browser_download_url } }
  } catch { Write-Log "Последняя версия не узнана: $($_.Exception.Message)" }
}
function Get-Newer($latest) {
  $file = Join-Path $env:TEMP "paseo-phone-$($latest.version).cmd"
  Invoke-WebRequest $latest.url -OutFile $file -UseBasicParsing -TimeoutSec 120
  $text = [IO.File]::ReadAllText($file)
  if ($text.IndexOf('#PS#') -lt 0 -or $text.IndexOf("`$version = '$($latest.version)'") -lt 0) { throw 'скачался не тот файл' }
  $file
}

# --- служба
function Test-Port {
  $socket = New-Object Net.Sockets.TcpClient
  try { $socket.Connect('127.0.0.1', [int]$port); $true } catch { $false } finally { $socket.Close() }
}
function Stop-Service2 {
  $stopped = Invoke-Paseo 'daemon stop'
  if (-not $stopped.ok -or (Test-Port)) { Invoke-Paseo 'daemon stop --force' | Out-Null }
  for ($i = 0; $i -lt 10 -and (Test-Port); $i++) { Start-Sleep 1 }
  if (Test-Port) {
    $owner = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    $name = if ($owner) { (Get-Process -Id $owner.OwningProcess -ErrorAction SilentlyContinue).ProcessName }
    throw "Порт $port занят программой «$name», служба не может запуститься. Закрой её (если это Paseo: выйди из него через значок у часов) и запусти файл снова."
  }
}
function Start-Service2 {
  # conhost живёт, пока работает служба, поэтому ждём не его, а её порт.
  Start-Process (Join-Path $env:SystemRoot 'System32\conhost.exe') -WindowStyle Hidden `
    -ArgumentList "--headless cmd.exe /c `"`"$paseo`" start --home `"$paseoHome`"`""
  for ($i = 0; $i -lt 180; $i++) { if (Test-Port) { return $true }; Start-Sleep 1 }
  $false
}
function Read-Health($since) {
  try { $health = [IO.File]::ReadAllText($healthFile) | ConvertFrom-Json } catch { return }
  if ($health.startedAt -ge $since) { $health }
}
# Бот вышел на связь? Возвращает вид поломки и объяснение или ничего, если всё хорошо.
function Get-Trouble($since, $seconds) {
  $deadline = (Get-Date).AddSeconds($seconds); $health = $null
  while ((Get-Date) -lt $deadline) {
    $health = Read-Health $since
    if ($health -and $health.polledAt -and -not $health.error) { return }
    if ($health -and $health.error -match 'Unauthorized|Not Found|не настроен') { break }
    Start-Sleep 1
  }
  if (-not $health) {
    $plugin = Read-Json (Invoke-Paseo 'plugin ls --json').text | Where-Object { $_.id -eq 'power-buttons' }
    $detail = if (-not $plugin) { 'Paseo его не видит' } elseif ($plugin.error) { "$($plugin.error)" } else { "состояние: $($plugin.status)" }
    $lines = (Invoke-Paseo 'plugin logs power-buttons').text
    Write-Log "Журнал плагина:`r`n$lines"
    return @{ kind = 'plugin'; text = "Служба работает, но плагин бота не запустился ($detail)." }
  }
  Get-Reason $health.error
}
function Get-Reason($problem) {
  if ($problem -match 'Conflict') {
    return @{ kind = 'conflict'; text = 'Этот же бот уже запущен где-то ещё: на другом компьютере или в другой программе. Выключи его там или создай нового в @BotFather, потом запусти этот файл снова.' }
  }
  if ($problem -match 'Unauthorized|Not Found') {
    return @{ kind = 'token'; text = 'Telegram не принимает токен бота. Запусти файл снова, выбери «установить заново» и вставь новый токен.' }
  }
  if ($problem -match 'нет связи') { return @{ kind = 'network'; text = "Служба запущена, но бот не достучался до Telegram. $networkHelp" } }
  @{ kind = 'other'; text = "Бот не вышел на связь: $(if ($problem) { $problem } else { 'Telegram не ответил вовремя' })." }
}
# Запускает службу и чинит, пока бот не выйдет на связь (до трёх попыток).
function Start-Phone {
  $trouble = $null
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    if ($attempt -gt 1) { Write-Note "$($trouble.text) Перезапускаю службу, попытка $attempt из 3..." }
    Stop-Service2
    $script:since = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if (-not (Start-Service2)) {
      $trouble = @{ kind = 'service'; text = "Служба Paseo не запустилась за 3 минуты. Подробности: $(Join-Path $paseoHome 'daemon.log')." }
      continue
    }
    Write-Ok 'Служба запущена. Жду, пока бот выйдет на связь...'
    $trouble = Get-Trouble $script:since $botSeconds
    if (-not $trouble) { return }
    # Эти поломки перезапуск не лечит.
    if ($trouble.kind -in 'token', 'conflict') { return $trouble }
  }
  $trouble
}
# Полная проверка: сообщение -> нажатие в Telegram -> бот на компьютере.
function Test-Button {
  $body = @{
    chat_id = $chat
    text = "Проверка установки. Нажми кнопку: так установщик на компьютере убедится, что бот работает."
    reply_markup = '{"inline_keyboard":[[{"text":"✅ Проверить","callback_data":"check"}]]}'
  }
  while ($true) {
    try { Invoke-Bot $token 'sendMessage' $body | Out-Null }
    catch { return @{ kind = 'send'; text = 'Бот на связи, но не может тебе написать. Открой его в Telegram, нажми «Запустить» (Start) и запусти этот файл снова.' } }
    Write-Host '   Открой бота в Telegram и нажми «✅ Проверить». Жду...' -ForegroundColor White
    $deadline = (Get-Date).AddSeconds($pressSeconds); $problem = ''
    while ((Get-Date) -lt $deadline) {
      $health = Read-Health $since
      if ($health -and $health.confirmedAt) { return }
      # Две копии бота мешают друг другу по очереди: ошибка то есть, то нет.
      if ($health -and $health.error) { $problem = $health.error }
      Start-Sleep 1
    }
    if ($problem) { return Get-Reason $problem }
    if ($test -or -not (Read-Yes '   Нажатия не увидел. Прислать кнопку ещё раз?')) {
      return @{ kind = 'press'; text = 'Бот на связи с Telegram, но нажатие кнопки не дошло, поэтому до конца не проверено. Напиши боту /status: если ответит, всё работает. Если молчит, запусти этот файл снова.' }
    }
  }
}
function Test-Agents($names) {
  $titles = @{ claude = 'Claude'; codex = 'Codex' }
  for ($i = 0; $i -lt 6; $i++) {
    $listed = @(Read-Json (Invoke-Paseo 'provider ls --json').text | ForEach-Object { $_ })
    $found = @($names | ForEach-Object { $name = $_; $listed | Where-Object { $_.provider -eq $name } })
    if ($found.Count -eq @($names).Count -and -not ($found | Where-Object { $_.status -eq 'loading' })) { break }
    Start-Sleep 3
  }
  foreach ($name in $names) {
    $status = ($found | Where-Object { $_.provider -eq $name }).status
    if ($status -eq 'available') { Write-Ok "$($titles[$name]): готов к работе." }
    else { Add-Warning "$($titles[$name]) не готов: программа не найдена или не выполнен вход. Открой её на компьютере, войди в аккаунт и запусти этот файл снова." }
  }
}

function Set-Field($object, $name, $value) { $object | Add-Member -NotePropertyName $name -NotePropertyValue $value -Force }
function Get-Field($object, $name) {
  if (-not $object.PSObject.Properties[$name]) { Set-Field $object $name ([pscustomobject]@{}) }
  $object.$name
}

function Install-Phone {
  # Плагин запущен прямо из репозитория: обновление затёрло бы рабочие файлы.
  if ($found -and (Test-Path (Join-Path $target '.git'))) {
    Write-Host "Программа найдена: $target" -ForegroundColor White
    Write-Host 'Это папка разработчика (в ней есть .git), установщик её не меняет. Обновляй её через git.' -ForegroundColor Yellow
    return
  }
  New-Item -ItemType Directory -Force $paseoHome, $target | Out-Null
  Write-Host "Пульт компьютера $version`: Claude Code и Codex из Telegram" -ForegroundColor White
  Write-Log "Установщик $version, Windows $([Environment]::OSVersion.Version), PowerShell $($PSVersionTable.PSVersion)"
  Update-Path

  $old = $null
  if (Test-Path $configFile) {
    try { $old = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { Write-Note 'Прежние настройки не читаются, придётся указать их заново.' }
  }
  $plugin = Join-Path $target 'power-buttons'
  $installed = [bool]($old -and $old.token -and $old.chat -and (Test-Path $plugin))
  $oldVersion = if ($installed -and $old.version) { "$($old.version)" } else { '' }

  # --- обновление или заново
  $update = $false
  if ($installed) {
    Write-Step 'Уже установлено'
    Write-Host "   На компьютере: $(if ($oldVersion) { "версия $oldVersion" } else { 'старая версия без номера' })"
    Write-Host "   Папка: $target"
  }
  $newer = $null
  if (-not $env:PHONE_NESTED) {
    Write-Host '   Ищу последнюю версию...'
    $latest = Get-Latest
    if ($latest) {
      Write-Host "   Последняя версия: $($latest.version)"
      if ($latest.version -gt [version]$version) { $newer = $latest }
    } else { Write-Note "Узнать последнюю версию не вышло, беру ту, что в этом файле: $version" }
  }
  if ($installed) {
    $best = if ($newer) { "$($newer.version)" } else { $version }
    $same = $oldVersion -and [version]$oldVersion -ge [version]$best
    if ($env:PHONE_MODE) { $pick = $env:PHONE_MODE }
    else {
      Write-Host "   1 — $(if ($same) { 'версия уже последняя: проверить и починить' } else { "обновить до $best" }) (бот и настройки останутся)"
      Write-Host '   2 — установить заново (все вопросы сначала)'
      do { $pick = (Read-Host '   Номер [Enter = 1]').Trim() } until ($pick -in '', '1', '2')
    }
    $update = $pick -ne '2'
  }
  if ($newer) {
    $file = $null
    try { Write-Host "   Скачиваю $($newer.version)..."; $file = Get-Newer $newer }
    catch { Write-Note "Новая версия не скачалась ($($_.Exception.Message)). Ставлю ту, что в этом файле: $version" }
    if ($file) {
      Write-Log "Передаю работу версии $($newer.version)"
      $env:PHONE_NESTED = '1'
      $env:PHONE_MODE = if (-not $installed) { '' } elseif ($update) { '1' } else { '2' }
      & $env:ComSpec /d /c "`"$file`"" | Out-Host
      $script:exitCode = $LASTEXITCODE
      Remove-Item $file -Force -Confirm:$false -ErrorAction SilentlyContinue
      return
    }
  }
  # Файл старее установленного: новое старым не затираем, только проверяем и чиним.
  $keepFiles = $update -and $oldVersion -and [version]$oldVersion -gt [version]$version
  if ($keepFiles) { Write-Note "Установленная версия новее этого файла, оставляю её." }

  if (-not $test -and -not (Find-Program 'winget')) {
    if (-not $update) { throw 'Нет winget. Обнови "Установщик приложений" (App Installer) в Microsoft Store и запусти файл снова.' }
  }

  # --- вопросы
  $agents = if ($test -and $env:PHONE_AGENTS) { $env:PHONE_AGENTS -split ',' } else { @('claude', 'codex') }
  if ($update -and $old.agents) { $agents = @($old.agents) }
  $useVoice = -not $update
  $projects = if ($old -and $old.projectsRoot) { $old.projectsRoot } else { Join-Path $HOME 'PaseoProjects' }
  if ($test) { $projects = Join-Path $paseoHome 'projects-root' }
  if (-not $test -and -not $update) {
    Write-Step 'Какие агенты'
    Write-Host '   1 — только Claude (нужна подписка Claude)'
    Write-Host '   2 — только Codex (нужна подписка ChatGPT)'
    Write-Host '   3 — оба'
    Write-Host '   Второго можно добавить потом: скажи своему агенту «я купил Claude, добавь его в моего бота».'
    do { $pick = (Read-Host '   Номер [Enter = 3]').Trim() } until ($pick -in '', '1', '2', '3')
    if ($pick -eq '1') { $agents = @('claude') } elseif ($pick -eq '2') { $agents = @('codex') }
    $useVoice = Read-Yes '   Распознавание голосовых на компьютере (около 1,5 ГБ)?'
  }

  # --- бот
  Write-Step 'Бот Telegram'
  if ($update) { $script:token = $old.token; $script:chat = "$($old.chat)" }
  elseif ($test) { $script:token = $env:PHONE_TOKEN; $script:chat = $env:PHONE_CHAT }
  elseif ($old -and $old.token -and $old.chat -and (Read-Yes '   Оставить уже настроенного бота?')) { $script:token = $old.token; $script:chat = "$($old.chat)" }
  if ($token) {
    # Старый токен могли отозвать: узнаём сразу, а не после установки.
    for ($try = 1; $try -le 3; $try++) {
      try { $me = Invoke-Bot $token 'getMe'; Write-Ok "Бот на месте: @$($me.username)"; break }
      catch {
        if ((Get-BotProblem $_) -eq 'token') {
          if ($test) { throw (Get-Reason 'Unauthorized').text }
          Write-Note 'Telegram больше не принимает прежний токен, нужен новый.'
          $script:token = ''
          break
        }
        if ($try -eq 3) { throw $networkHelp }
        Write-Note 'Telegram не отвечает, пробую ещё раз...'
        Start-Sleep 3
      }
    }
  }
  if (-not $token) { Connect-Bot }
  # Вебхук от другой программы не даёт боту читать сообщения.
  try { Invoke-Bot $token 'deleteWebhook' | Out-Null } catch { }

  if (-not $test -and -not $update) {
    Write-Step 'Папка с проектами'
    Write-Host "   Её подпапки бот предложит при создании чата. Сейчас: $projects"
    $typed = (Read-Host '   Enter, чтобы оставить, или вставь другой путь').Trim().Trim('"')
    if ($typed) { $projects = $typed }
  }
  New-Item -ItemType Directory -Force $projects | Out-Null
  Disable-WindowFreeze

  # --- программы
  Write-Step 'Программы'
  if (-not $test) {
    if (-not (Find-Paseo $old.paseoDir)) { Install-Package 'Paseo.Paseo' 'Paseo' }
    if (-not (Find-Program 'git')) { Install-Package 'Git.Git' 'Git' }
    if (-not (Find-Program 'node')) { Install-Package 'OpenJS.NodeJS.LTS' 'Node.js' }
    # Папки агентов заранее в PATH: второго агента можно добавить потом без перезапуска.
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    foreach ($folder in (Join-Path $HOME '.local\bin'), (Join-Path $env:APPDATA 'npm')) {
      New-Item -ItemType Directory -Force $folder | Out-Null
      if (($userPath -split ';') -notcontains $folder) { $userPath = "$userPath;$folder".Trim(';') }
    }
    [Environment]::SetEnvironmentVariable('Path', $userPath, 'User')
    Update-Path
    # winget при неудаче не бросает ошибку, поэтому проверяем сами.
    $missing = @('git', 'node' | Where-Object { -not (Find-Program $_) })
    if ($missing) { throw "Не установилось: $($missing -join ', '). Проверь интернет и запусти файл ещё раз." }
  }
  $paseoDir = Find-Paseo $old.paseoDir
  if (-not $paseoDir) { throw 'Paseo не установился. Поставь его с https://paseo.sh и запусти файл снова.' }
  $script:paseo = Join-Path $paseoDir 'resources\bin\paseo.cmd'
  Write-Ok 'Всё на месте.'

  # --- голос
  $python = "$($old.python)"; $ffmpeg = "$($old.ffmpeg)"
  if ($useVoice -and -not $test) {
    Write-Step 'Распознавание голосовых'
    try {
      if (-not (Find-Program 'python')) { Install-Package 'Python.Python.3.12' 'Python' }
      if (-not (Find-Program 'ffmpeg')) { Install-Package 'Gyan.FFmpeg' 'FFmpeg' }
      $python = Find-Program 'python'; $ffmpeg = Find-Program 'ffmpeg'
      if (-not $python -or -not $ffmpeg) { throw 'Python или FFmpeg не нашлись' }
      $ErrorActionPreference = 'Continue'
      & $python -m pip install --quiet --upgrade 'onnx-asr[cpu,hub]' | Out-Host
      if ($LASTEXITCODE) { throw 'pip не установил onnx-asr' }
      Write-Host '   Скачиваю русскую модель GigaAM...'
      & $python -c "import onnx_asr; onnx_asr.load_model('gigaam-v3-e2e-rnnt', quantization='int8'); onnx_asr.load_vad('silero')" | Out-Host
      if ($LASTEXITCODE) { throw 'модель не скачалась' }
      Write-Ok 'Голосовые будут распознаваться на этом компьютере.'
    } catch {
      Add-Warning "Голосовые не настроились: $_. Остальное работает; чтобы попробовать ещё раз, запусти файл и выбери «установить заново»."
    }
    $ErrorActionPreference = 'Stop'
  }

  # --- плагин и настройки. Старая служба должна остановиться, иначе останется прежний плагин.
  Write-Step 'Настройка'
  Stop-Service2
  $backup = Join-Path $target 'previous'
  if (-not $keepFiles) {
    Remove-Item $backup -Recurse -Force -Confirm:$false -ErrorAction SilentlyContinue
    if (Test-Path $plugin) {
      New-Item -ItemType Directory -Force $backup | Out-Null
      Move-Item $plugin $backup
      if (Test-Path (Join-Path $target 'tools')) { Move-Item (Join-Path $target 'tools') $backup }
    }
    $zip = Join-Path $env:TEMP "paseo-phone-$PID.zip"
    [IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String($payload))
    Expand-Archive $zip $target -Force
    Remove-Item $zip -Confirm:$false
  }

  $settings = if ($old) { $old } else { [pscustomobject]@{} }
  $values = @{
    token = $token; chat = $chat; projectsRoot = $projects; python = $python; ffmpeg = $ffmpeg; paseoDir = $paseoDir
    version = $(if ($keepFiles) { $oldVersion } else { $version })
  }
  foreach ($name in $values.Keys) { Set-Field $settings $name $values[$name] }
  if (-not $settings.PSObject.Properties['pinned']) { Set-Field $settings 'pinned' @() }
  Set-Field $settings 'agents' @(if ($update) { $agents })
  [IO.File]::WriteAllText($configFile, ($settings | ConvertTo-Json -Depth 10), $utf8)

  $paseoConfig = Join-Path $paseoHome 'config.json'
  $config = if (Test-Path $paseoConfig) { Get-Content $paseoConfig -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{ version = 1 } }
  $daemon = Get-Field $config 'daemon'
  Set-Field $daemon 'listen' "127.0.0.1:$port"
  # Ретранслятор и чтение токенов входа выключены.
  Set-Field $daemon 'relay' ([pscustomobject]@{ enabled = $false; requireProtectedSecurity = $true })
  Set-Field $daemon 'usage' ([pscustomobject]@{ enabled = $false })
  Set-Field $config 'pluginsEnabled' $true
  Set-Field (Get-Field $config 'plugins') 'power-buttons' ([pscustomobject]@{
    source = 'directory'; path = $plugin; enabled = $true })
  [IO.File]::WriteAllText($paseoConfig, ($config | ConvertTo-Json -Depth 20), $utf8)
  Write-Ok "Плагин: $target"

  # --- агенты: тот же скрипт потом добавляет второго из бота
  Write-Step 'Агенты'
  & (Join-Path $target 'tools\agents.ps1') -Add ($agents -join ',') -FromInstaller -Test:$test -Update:$update

  Write-Step 'Запуск'
  if (-not $test) {
    $shell = New-Object -ComObject WScript.Shell
    # Скрытый автозапуск и такой же ярлык в меню «Пуск»: запустить службу вручную, если она упала.
    foreach ($path in (Join-Path ([Environment]::GetFolderPath('Startup')) 'paseo-phone.lnk'),
                      (Join-Path ([Environment]::GetFolderPath('Programs')) 'Paseo Phone.lnk')) {
      $link = $shell.CreateShortcut($path)
      $link.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
      $link.Arguments = "--headless cmd.exe /c `"`"$paseo`" start`""
      $link.WorkingDirectory = $target
      $link.IconLocation = (Join-Path $paseoDir 'Paseo.exe') + ',0'
      $link.Save()
    }
  }
  $trouble = Start-Phone
  $previous = Join-Path $backup 'power-buttons'
  if ($trouble -and $trouble.kind -eq 'plugin' -and $update -and -not $keepFiles -and (Test-Path $previous)) {
    Write-Note 'Новая версия не запустилась. Возвращаю прежнюю...'
    Stop-Service2
    Remove-Item $plugin -Recurse -Force -Confirm:$false
    Move-Item $previous $plugin
    Set-Field $settings 'version' $oldVersion
    Set-Field $settings 'agents' @($agents)
    [IO.File]::WriteAllText($configFile, ($settings | ConvertTo-Json -Depth 10), $utf8)
    $back = Start-Service2
    throw "$($trouble.text) $(if ($back) { 'Вернул прежнюю версию, она запущена.' } else { 'Прежняя версия тоже не запустилась.' })"
  }
  if ($trouble) { throw $trouble.text }
  Write-Ok 'Бот на связи с Telegram.'

  # --- проверка до конца
  Write-Step 'Проверка'
  $trouble = Test-Button
  if ($trouble) { throw $trouble.text }
  Write-Ok 'Нажатие дошло до компьютера, бот ответил.'
  Test-Agents $agents

  Write-Host ''
  if ($warnings.Count) {
    Write-Host "Бот работает, версия $($settings.version). Но есть что исправить:" -ForegroundColor Yellow
    foreach ($text in $warnings) { Write-Host " - $text" -ForegroundColor Yellow }
  } else { Write-Host "Готово, всё проверено. Версия $($settings.version)." -ForegroundColor Green }
  Write-Host 'Служба сама запускается при входе в Windows, без окна. Обновить потом: запусти этот же файл, он сам найдёт новую версию.'
  Write-Log "Готово, замечаний: $($warnings.Count)"
}

$exitCode = 0; $since = 0; $paseo = ''
try { Install-Phone }
catch {
  $exitCode = 1
  $reason = "$($_.Exception.Message)"
  if ($token) { $reason = $reason.Replace($token, '<токен>') }
  Write-Log "ОШИБКА: $reason`r`n$($_.ScriptStackTrace)"
  Write-Host "`nУстановка НЕ завершена." -ForegroundColor Red
  Write-Host "Причина: $reason" -ForegroundColor Red
  Write-Host 'Исправь это и запусти файл ещё раз: уже установленные программы заново качаться не будут.'
  Write-Host "Подробный журнал (без токена): $logFile"
  if ($token -and $chat) {
    try { Invoke-Bot $token 'sendMessage' @{ chat_id = $chat; text = "❌ Установка на компьютере не завершена.`n$reason" } | Out-Null } catch { }
  }
}
exit $exitCode

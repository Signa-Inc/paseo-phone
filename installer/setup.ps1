# Установщик «Пульт компьютера». Собирается в один файл install.cmd (tools/build-installer.mjs).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$test = $env:PHONE_TEST -eq '1' # проверка установщика: ничего не ставит и не трогает автозагрузку
$paseoHome = if ($env:PASEO_HOME) { $env:PASEO_HOME } else { Join-Path $HOME '.paseo' }
$target = if ($env:PHONE_DIR) { $env:PHONE_DIR } else { Join-Path $env:LOCALAPPDATA 'PaseoPhone' }
$port = if ($env:PHONE_PORT) { $env:PHONE_PORT } else { '6767' }
$configFile = Join-Path $paseoHome 'phone.json'
$utf8 = New-Object Text.UTF8Encoding $false

function Write-Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "   $text" -ForegroundColor Green }
function Write-Note($text) { Write-Host "   $text" -ForegroundColor Yellow }
function Read-Yes($question) { (Read-Host "$question [Enter = да, n = нет]") -notmatch '^(n|н|нет|no)$' }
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
  winget install --id $id --exact --silent --accept-package-agreements --accept-source-agreements | Out-Host
  Update-Path
}
function Find-Paseo {
  @((Join-Path $env:LOCALAPPDATA 'Programs\Paseo'), (Join-Path $env:ProgramFiles 'Paseo')) |
    Where-Object { Test-Path (Join-Path $_ 'resources\bin\paseo.cmd') } | Select-Object -First 1
}
function Invoke-Bot($token, $method, $body) {
  $request = @{ Uri = "https://api.telegram.org/bot$token/$method"; Method = 'Post'; TimeoutSec = 40 }
  if ($body) { $request.Body = $body }
  (Invoke-RestMethod @request).result
}

Write-Host 'Пульт компьютера: Claude Code и Codex из Telegram' -ForegroundColor White
Write-Host 'Установщик поставит недостающие программы, спросит токен бота и всё настроит.'
Update-Path
if (-not $test -and -not (Find-Program 'winget')) {
  throw 'Нет winget. Обнови "Установщик приложений" (App Installer) в Microsoft Store и запусти файл снова.'
}

$old = $null
if (Test-Path $configFile) { $old = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json }

# --- что ставить
$useClaude = $true; $useCodex = $true; $useVoice = $true
if (-not $test) {
  Write-Step 'Что ставить'
  $useClaude = Read-Yes '   Claude Code (нужна подписка Claude)?'
  $useCodex = Read-Yes '   Codex (нужна подписка ChatGPT)?'
  if (-not ($useClaude -or $useCodex)) { throw 'Нужен хотя бы один агент.' }
  $useVoice = Read-Yes '   Распознавание голосовых на компьютере (около 1,5 ГБ)?'
}

# --- бот
Write-Step 'Бот Telegram'
$token = ''; $chat = ''
if ($test) {
  $token = $env:PHONE_TOKEN; $chat = $env:PHONE_CHAT
} elseif ($old -and $old.token -and (Read-Yes '   Оставить уже настроенного бота?')) {
  $token = $old.token; $chat = $old.chat
} else {
  Write-Host '   1. В Telegram открой @BotFather и отправь /newbot.'
  Write-Host '   2. Придумай имя и адрес бота (адрес должен заканчиваться на bot).'
  Write-Host '   3. Скопируй токен, который пришлёт BotFather, и вставь сюда (правая кнопка мыши).'
  $me = $null
  while (-not $me) {
    $token = (Read-Host '   Токен').Trim()
    try { $me = Invoke-Bot $token 'getMe' }
    catch { Write-Note 'Telegram не принял токен (или нет интернета). Попробуй ещё раз.' }
  }
  Clear-Host
  Write-Ok "Бот найден: @$($me.username)"
  Write-Host "   Теперь открой https://t.me/$($me.username) со СВОЕГО аккаунта и отправь боту любое сообщение."
  Invoke-Bot $token 'deleteWebhook' | Out-Null
  $offset = 0
  while (-not $chat) {
    try { $updates = Invoke-Bot $token 'getUpdates' @{ offset = $offset; timeout = 20 } }
    catch { Start-Sleep 3; continue }
    foreach ($update in $updates) {
      $offset = $update.update_id + 1
      $from = $update.message.from
      if ($chat -or -not $from -or $update.message.chat.type -ne 'private') { continue }
      $name = "$($from.first_name) $($from.last_name)".Trim()
      if ($from.username) { $name += " (@$($from.username))" }
      if (Read-Yes "   Сообщение от: $name. Это ты?") { $chat = "$($from.id)" }
      else { Write-Note 'Жду сообщение от тебя...' }
    }
  }
  try { Invoke-Bot $token 'sendMessage' @{ chat_id = $chat; text = 'Бот привязан. Заканчиваю установку на компьютере.' } | Out-Null } catch { }
  Write-Ok 'Бот будет слушаться только этот аккаунт.'
}

$projects = if ($old -and $old.projectsRoot) { $old.projectsRoot } else { Join-Path $HOME 'PaseoProjects' }
if (-not $test) {
  Write-Step 'Папка с проектами'
  Write-Host "   Её подпапки бот предложит при создании чата. Сейчас: $projects"
  $typed = (Read-Host '   Enter, чтобы оставить, или вставь другой путь').Trim().Trim('"')
  if ($typed) { $projects = $typed }
}
New-Item -ItemType Directory -Force $projects, $paseoHome, $target | Out-Null

# --- программы
Write-Step 'Программы'
if (-not $test) {
  if (-not (Find-Paseo)) { Install-Package 'Paseo.Paseo' 'Paseo' }
  if (-not (Find-Program 'git')) { Install-Package 'Git.Git' 'Git' }
  if (-not (Find-Program 'node')) { Install-Package 'OpenJS.NodeJS.LTS' 'Node.js' }
  if ($useClaude -and -not (Find-Program 'claude')) {
    Write-Host '   Ставлю Claude Code...'
    powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex" | Out-Host
    Update-Path
    $bin = Join-Path $HOME '.local\bin'
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($userPath -notlike "*$bin*") { [Environment]::SetEnvironmentVariable('Path', "$userPath;$bin", 'User') }
  }
  if ($useCodex -and -not (Find-Program 'codex')) {
    Write-Host '   Ставлю Codex...'
    cmd /c 'npm install -g @openai/codex' | Out-Host
    Update-Path
  }
}
# winget и npm при неудаче не бросают ошибку, поэтому проверяем сами.
if (-not $test) {
  $need = @('git', 'node')
  if ($useClaude) { $need += 'claude' }
  if ($useCodex) { $need += 'codex' }
  $missing = @($need | Where-Object { -not (Find-Program $_) })
  if ($missing) { throw "Не установилось: $($missing -join ', '). Проверь интернет и запусти файл ещё раз." }
}
$paseoDir = Find-Paseo
if (-not $paseoDir) { throw 'Paseo не установился. Поставь его с https://paseo.sh и запусти файл снова.' }
$paseo = Join-Path $paseoDir 'resources\bin\paseo.cmd'
Write-Ok 'Всё на месте.'

# --- голос
$python = ''; $ffmpeg = ''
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
    Write-Note "Голос не настроился: $_. Остальное работает; запусти установщик позже ещё раз."
  }
  $ErrorActionPreference = 'Stop'
} elseif ($old) {
  $python = $old.python; $ffmpeg = $old.ffmpeg
}

# --- плагин и настройки
Write-Step 'Настройка'
if (-not $test) { $ErrorActionPreference = 'Continue'; & $paseo daemon stop 2>&1 | Out-Null; $ErrorActionPreference = 'Stop' }
$zip = Join-Path $env:TEMP "paseo-phone-$PID.zip"
[IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String($payload))
Expand-Archive $zip $target -Force
Remove-Item $zip -Confirm:$false

$settings = [ordered]@{
  token = $token; chat = $chat; projectsRoot = $projects
  pinned = @(if ($old) { $old.pinned })
  python = $python; ffmpeg = $ffmpeg; paseoDir = $paseoDir
}
[IO.File]::WriteAllText($configFile, ($settings | ConvertTo-Json), $utf8)

function Set-Field($object, $name, $value) { $object | Add-Member -NotePropertyName $name -NotePropertyValue $value -Force }
function Get-Field($object, $name) {
  if (-not $object.PSObject.Properties[$name]) { Set-Field $object $name ([pscustomobject]@{}) }
  $object.$name
}
$paseoConfig = Join-Path $paseoHome 'config.json'
$config = if (Test-Path $paseoConfig) { Get-Content $paseoConfig -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{ version = 1 } }
$daemon = Get-Field $config 'daemon'
Set-Field $daemon 'listen' "127.0.0.1:$port"
# Ретранслятор и чтение токенов входа выключены.
Set-Field $daemon 'relay' ([pscustomobject]@{ enabled = $false; requireProtectedSecurity = $true })
Set-Field $daemon 'usage' ([pscustomobject]@{ enabled = $false })
Set-Field $config 'pluginsEnabled' $true
Set-Field (Get-Field $config 'plugins') 'power-buttons' ([pscustomobject]@{
  source = 'directory'; path = (Join-Path $target 'power-buttons'); enabled = $true })
[IO.File]::WriteAllText($paseoConfig, ($config | ConvertTo-Json -Depth 20), $utf8)
Write-Ok "Плагин: $target"

if (-not $test) {
  # Правила для агентов: как написать тебе в Telegram и читать переписку.
  $tg = Join-Path $target 'tools\tg.mjs'
  $rules = @"
<!-- paseo-phone:start -->
# Telegram-бот пользователя

- Перед ответом: если в папке проекта есть ``.telegram-files/journal.md``, прочитай новое (сообщения пользователя из Telegram).
- Вопрос пользователю, когда он не у компьютера: ``node "$tg" ask "вопрос" --chat "название чата"`` (ждёт ответ до 9 минут).
- Сообщить: то же с ``say``. Если задана переменная ``PASEO_AGENT_ID``, скрипт не нужен.
- Не клади в сообщения ключи, токены и пароли.
<!-- paseo-phone:end -->
"@
  $files = @()
  if ($useClaude) { $files += Join-Path $HOME '.claude\CLAUDE.md' }
  if ($useCodex) { $files += Join-Path $HOME '.codex\AGENTS.md' }
  foreach ($file in $files) {
    New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
    $text = if (Test-Path $file) { [IO.File]::ReadAllText($file) } else { '' }
    $text = [regex]::Replace($text, '(?s)\s*<!-- paseo-phone:start -->.*?<!-- paseo-phone:end -->', '')
    [IO.File]::WriteAllText($file, ($text.TrimEnd() + "`n`n" + $rules + "`n").TrimStart(), $utf8)
  }

  # --- вход в аккаунты
  Write-Step 'Вход в аккаунты'
  $ErrorActionPreference = 'Continue'
  if ($useClaude) {
    claude auth status *> $null
    if ($LASTEXITCODE) {
      Write-Note 'Сейчас откроется вход в Claude в браузере.'; claude auth login
      claude auth status *> $null
      if ($LASTEXITCODE) { Write-Note 'Вход в Claude не выполнен. Позже набери: claude auth login' }
    } else { Write-Ok 'Claude: вход уже есть.' }
  }
  if ($useCodex) {
    codex login status *> $null
    if ($LASTEXITCODE) {
      Write-Note 'Сейчас откроется вход в ChatGPT в браузере.'; codex login
      codex login status *> $null
      if ($LASTEXITCODE) { Write-Note 'Вход в Codex не выполнен. Позже набери: codex login' }
    } else { Write-Ok 'Codex: вход уже есть.' }
  }
  $ErrorActionPreference = 'Stop'

  # --- скрытый автозапуск
  Write-Step 'Запуск'
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'paseo-phone.lnk'))
  $link.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
  $link.Arguments = "--headless cmd.exe /c `"`"$paseo`" start`""
  $link.WorkingDirectory = $target
  $link.Save()
}

$ErrorActionPreference = 'Continue'
# conhost живёт, пока работает служба, поэтому ждём не его, а её порт.
Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\conhost.exe') `
  -ArgumentList "--headless cmd.exe /c `"`"$paseo`" start`"" -WindowStyle Hidden
$ready = $false
for ($i = 0; $i -lt 300 -and -not $ready; $i++) {
  Start-Sleep 1
  $socket = New-Object Net.Sockets.TcpClient
  try { $socket.Connect('127.0.0.1', [int]$port); $ready = $true } catch { } finally { $socket.Close() }
}
if (-not $ready) { throw "Служба Paseo не запустилась. Подробности: $(Join-Path $paseoHome 'daemon.log')" }
Write-Ok 'Служба запущена в фоне, без окна. Дальше она стартует сама при входе в Windows.'
Write-Host "`nГотово. Открой своего бота в Telegram и отправь /help." -ForegroundColor Green

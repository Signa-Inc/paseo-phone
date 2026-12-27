# Подключает или отключает агента в боте: Claude и Codex.
#   powershell -ExecutionPolicy Bypass -File agents.ps1 -Add claude
#   powershell -ExecutionPolicy Bypass -File agents.ps1 -Remove codex
param([string]$Add = '', [string]$Remove = '', [switch]$FromInstaller, [switch]$Test, [switch]$Window, [switch]$Update)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$paseoHome = if ($env:PASEO_HOME) { $env:PASEO_HOME } else { Join-Path $HOME '.paseo' }
$configFile = Join-Path $paseoHome 'phone.json'
$utf8 = New-Object Text.UTF8Encoding $false
$titles = @{ claude = 'Claude Code'; codex = 'Codex' }

# -Window: перезапуститься в видимом окне, чтобы человек мог войти в аккаунт.
if ($Window) {
  $line = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  if ($Add) { $line += " -Add $($Add -replace ' ', '')" }
  if ($Remove) { $line += " -Remove $($Remove -replace ' ', '')" }
  Start-Process powershell.exe -WindowStyle Normal -ArgumentList $line
  Write-Host 'Открыл окно на компьютере.'
  exit
}

function Write-Ok($text) { Write-Host "   $text" -ForegroundColor Green }
function Write-Note($text) { Write-Host "   $text" -ForegroundColor Yellow }
function Update-Path {
  $env:Path = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine'),
    [Environment]::GetEnvironmentVariable('Path', 'User'),
    (Join-Path $HOME '.local\bin'),
    (Join-Path $env:APPDATA 'npm')
  ) -join ';'
}
function Test-Program($name) { [bool](Get-Command $name -CommandType Application -ErrorAction SilentlyContinue) }
function Get-Names($text) {
  @($text -split '[, ]+' | Where-Object { $_ } | ForEach-Object {
    $name = $_.ToLower()
    if (-not $titles.ContainsKey($name)) { throw "Не знаю агента '$name'. Есть claude и codex." }
    $name
  })
}
function Read-Settings {
  if (Test-Path $configFile) { Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{} }
}
function Get-Agents($settings) {
  if ($settings.PSObject.Properties['agents']) { @($settings.agents | Where-Object { $_ }) }
  elseif ($FromInstaller) { @() } else { @('claude', 'codex') }
}
function Save-Agents($list) {
  $settings = Read-Settings
  $settings | Add-Member -NotePropertyName agents -NotePropertyValue @($list) -Force
  New-Item -ItemType Directory -Force $paseoHome | Out-Null
  [IO.File]::WriteAllText($configFile, ($settings | ConvertTo-Json -Depth 10), $utf8)
}

# Правило для агента: как написать тебе в Telegram и как добавить второго агента.
function Save-Rules($name) {
  $file = if ($name -eq 'claude') { Join-Path $HOME '.claude\CLAUDE.md' } else { Join-Path $HOME '.codex\AGENTS.md' }
  $tg = Join-Path $PSScriptRoot 'tg.mjs'
  $rules = @"
<!-- paseo-phone:start -->
# Telegram-бот пользователя

- Перед ответом: если в папке проекта есть ``.telegram-files/journal.md``, прочитай новое (сообщения пользователя из Telegram).
- Вопрос пользователю, когда он не у компьютера: ``node "$tg" ask "вопрос" --chat "название чата"`` (ждёт ответ до 9 минут).
- Сообщить: то же с ``say``. Если задана переменная ``PASEO_AGENT_ID``, для вопросов и сообщений скрипт не нужен.
- Файл пользователю в бота: ``node "$tg" file "полный путь" --text "подпись" --chat "название чата"`` (можно несколько путей, каждый до 50 МБ, таймаут 10 минут). Нужен и при ``PASEO_AGENT_ID``. Отправляй, когда он просит файл или пишет из Telegram, а результат работы — файл. Успех только если скрипт написал «Отправлено».
- Если пользователь просит добавить Claude или Codex в бота (например, купил подписку): ``powershell -ExecutionPolicy Bypass -File "$PSCommandPath" -Window -Add claude`` (или ``-Add codex``; отключить: ``-Remove``). Откроется окно, где он войдёт в аккаунт. Службу Paseo не перезапускай.
- Текст, команду или код, которые пользователю нужно скопировать, пиши в блоке кода (тройные обратные кавычки): в боте такой блок копируется.
- Не клади в сообщения ключи, токены и пароли.
<!-- paseo-phone:end -->
"@
  New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
  $text = if (Test-Path $file) { [IO.File]::ReadAllText($file) } else { '' }
  # Своё правило про этого бота уже есть: второе не нужно.
  if ($text -match 'tg\.mjs' -and $text -notmatch 'paseo-phone:start') { return }
  $text = [regex]::Replace($text, '(?s)\s*<!-- paseo-phone:start -->.*?<!-- paseo-phone:end -->', '')
  [IO.File]::WriteAllText($file, ($text.TrimEnd() + "`n`n" + $rules + "`n").TrimStart(), $utf8)
}

function Install-Agent($name) {
  Update-Path
  if (-not (Test-Program $name)) {
    Write-Host "   Ставлю $($titles[$name])..."
    if ($name -eq 'claude') {
      powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex" | Out-Host
    } else {
      cmd /c 'npm install -g @openai/codex' | Out-Host
    }
    Update-Path
    if (-not (Test-Program $name)) { throw "$($titles[$name]) не установился. Проверь интернет и попробуй ещё раз." }
  }
  $ErrorActionPreference = 'Continue'
  if ($name -eq 'claude') { claude auth status *> $null } else { codex login status *> $null }
  if ($LASTEXITCODE) {
    Write-Note "Сейчас откроется вход в аккаунт ($($titles[$name])) в браузере."
    if ($name -eq 'claude') { claude auth login; claude auth status *> $null } else { codex login; codex login status *> $null }
    if ($LASTEXITCODE) { Write-Note "Вход не выполнен. Добавь агента ещё раз, когда будет подписка." }
  } else { Write-Ok "$($titles[$name]): вход уже есть." }
  $ErrorActionPreference = 'Stop'
}

try {
  $done = @()
  foreach ($name in Get-Names $Add) {
    # При обновлении агенты уже стоят: только освежаем правило.
    if (-not $Test) { if (-not $Update) { Install-Agent $name }; Save-Rules $name }
    Save-Agents (@(Get-Agents (Read-Settings)) + $name | Select-Object -Unique)
    $done += "✅ $($titles[$name]) подключён"
  }
  foreach ($name in Get-Names $Remove) {
    $left = @(Get-Agents (Read-Settings) | Where-Object { $_ -ne $name })
    if (-not $left) { throw 'Нельзя отключить последнего агента.' }
    Save-Agents $left
    $done += "➖ $($titles[$name]) отключён"
  }
  $report = $done -join '. '
  Write-Ok $report
} catch {
  if ($FromInstaller) { throw }
  $report = "❌ Не получилось: $_"
  Write-Host $report -ForegroundColor Red
}
if (-not $FromInstaller -and -not $Test -and $report) {
  if (Test-Program 'node') { node (Join-Path $PSScriptRoot 'tg.mjs') say $report --chat 'Агенты' | Out-Null }
  Write-Host '   Окно можно закрыть.'
  Start-Sleep 8
}

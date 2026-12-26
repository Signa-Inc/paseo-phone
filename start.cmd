@echo off
rem Запуск службы без окна.
start "" "%SystemRoot%\System32\conhost.exe" --headless cmd.exe /c ""%LOCALAPPDATA%\Programs\Paseo\resources\bin\paseo.cmd" start"

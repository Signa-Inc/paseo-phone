// Собирает dist/install.cmd: установщик и плагин внутри одного файла.
//   node tools/build-installer.mjs
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const stage = mkdtempSync(join(tmpdir(), "paseo-phone-"));
const parts = [
  "index.server.ts", "index.client.tsx", "package.json", "paseo-plugin.json", "OVERVIEW.md",
  "server", "client", "shared",
];
for (const part of parts) {
  cpSync(join(root, "power-buttons", part), join(stage, "files", "power-buttons", part), { recursive: true });
}
for (const tool of ["tg.mjs", "agents.ps1"]) {
  cpSync(join(root, "tools", tool), join(stage, "files", "tools", tool));
}
const zip = join(stage, "payload.zip");
execFileSync("powershell.exe", [
  "-NoProfile", "-Command",
  `Compress-Archive -Path '${join(stage, "files")}\\*' -DestinationPath '${zip}'`,
]);
const payload = readFileSync(zip).toString("base64");
const script = readFileSync(join(root, "installer", "setup.ps1"), "utf8");
rmSync(stage, { recursive: true, force: true });

// Первые строки читает cmd, остальное — PowerShell из этого же файла.
const header = [
  "@echo off",
  "chcp 65001 >nul",
  'set "SELF=%~f0"',
  `powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:SELF,[Text.Encoding]::UTF8); $m='#'+'PS#'; try { & ([scriptblock]::Create($t.Substring($t.IndexOf($m)))) } catch { Write-Host ('Ошибка: '+$_) -ForegroundColor Red; exit 1 }"`,
  "set ERR=%errorlevel%",
  'if not "%PHONE_TEST%"=="1" pause',
  "exit /b %ERR%",
  "#PS#",
];
const text = [...header, `$payload = '${payload}'`, script].join("\n").replace(/\r?\n/g, "\r\n");
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "dist", "install.cmd"), text);
console.log("dist/install.cmd:", Math.round(text.length / 1024), "КБ");

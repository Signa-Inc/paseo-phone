// Открывает чат из CLI в приложении Claude: claude --desktop --resume <ID>.
// Команде нужна настоящая консоль, поэтому запускаем её в отдельном скрытом окне.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { paseoHome } from "./config";

const execFileAsync = promisify(execFile);
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

export async function openDesktop(session: string, cwd: string) {
  if (!/^[\w-]+$/.test(session)) throw new Error("Странный ID чата");
  // Приложение уже держит этот разговор: второй раз команда откажет, а открывать нечего.
  const sessions = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "sessions");
  if (runningIn("claude-desktop", session, sessions)) return;
  const exe = join(homedir(), ".local", "bin", "claude.exe");
  const script =
    `$ErrorActionPreference = 'Stop'; ` +
    `$p = Start-Process -FilePath ${quote(exe)} -ArgumentList '--desktop','--resume','${session}' ` +
    `-WorkingDirectory ${quote(cwd)} -WindowStyle Hidden -PassThru; ` +
    `$null = $p.Handle; if (-not $p.WaitForExit(60000)) { $p.Kill(); exit 124 }; exit $p.ExitCode`;
  // Переменные родительского агента заставили бы Claude думать, что его запустил другой Claude.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name === "CLAUDE_CONFIG_DIR" || !/^(CLAUDE|PASEO)/.test(name)),
  );
  await execFileAsync("powershell.exe", ["-NoProfile", "-Command", script], {
    env,
    timeout: 90_000,
    windowsHide: true,
  }).catch((error) => {
    throw new Error(`Приложение Claude не открыло чат (код ${error.code ?? "неизвестен"}).`);
  });
}

// ID разговора Claude, который стоит за чатом Paseo.
export function claudeSession(agentId: string, root = join(homedir(), ".paseo", "agents")) {
  if (!/^[\w-]+$/.test(agentId)) return undefined;
  try {
    const file = readdirSync(root, { recursive: true, encoding: "utf8" }).find((name) => name.endsWith(agentId + ".json"));
    const agent = JSON.parse(readFileSync(join(root, file!), "utf8"));
    if (agent.provider !== "claude") return undefined;
    return { session: agent.persistence.sessionId as string, cwd: agent.cwd as string };
  } catch {
    return undefined;
  }
}

// Живой процесс Claude, который держит этот разговор.
function runningIn(entrypoint: string, session: string, directory: string) {
  let files: string[] = [];
  try {
    files = readdirSync(directory).filter((name) => name.endsWith(".json"));
  } catch {
    return undefined;
  }
  for (const file of files) {
    try {
      const found = JSON.parse(readFileSync(join(directory, file), "utf8"));
      if (found.sessionId !== session || found.entrypoint !== entrypoint) continue;
      process.kill(found.pid, 0);
      return found as { pid: number; status?: string; cwd: string };
    } catch {
      continue; // файл переписывается или процесс уже закрыт
    }
  }
  return undefined;
}

// Открыт ли этот разговор прямо сейчас в терминале.
export function terminalChat(session: string, directory: string) {
  const found = runningIn("cli", session, directory);
  return found && { pid: found.pid, busy: found.status !== "idle", cwd: found.cwd };
}

// Установка агента и вход в аккаунт идут в видимом окне на ПК: вход нужно сделать руками.
export async function setupAgent(name: string, config = join(paseoHome(), "config.json")) {
  if (name !== "claude" && name !== "codex") throw new Error("Странное имя агента");
  const plugin = JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, "")).plugins["power-buttons"].path;
  const file = join(plugin, "..", "tools", "agents.ps1");
  const args = `-NoProfile -ExecutionPolicy Bypass -File "${file}" -Add ${name}`;
  await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-Command", `Start-Process powershell.exe -WindowStyle Normal -ArgumentList ${quote(args)}`],
    { windowsHide: true, timeout: 30_000 },
  );
}

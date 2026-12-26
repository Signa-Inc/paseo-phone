import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Run } from "./power";

const execFileAsync = promisify(execFile);

// Запуск программы Windows без командной строки: аргументы передаются списком.
export const runProgram: Run = async (file, args) => {
  await execFileAsync(file, args, { windowsHide: true });
};

const IDLE_SCRIPT = `
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Idle {
  [StructLayout(LayoutKind.Sequential)] struct Info { public uint size; public uint time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info info);
  public static uint Milliseconds() {
    var info = new Info(); info.size = 8; GetLastInputInfo(ref info);
    return unchecked((uint)Environment.TickCount - info.time);
  }
}
'@
[Idle]::Milliseconds()`;

// Сколько миллисекунд не трогали мышь и клавиатуру.
export async function readIdleMs() {
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", IDLE_SCRIPT], {
    windowsHide: true,
  });
  const value = Number(stdout.trim());
  if (!Number.isFinite(value)) throw new Error("Windows не ответила, сколько простаивает компьютер");
  return value;
}

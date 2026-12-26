// Состояние компьютера. Всё берётся у самой Windows: лимиты агентов не тратятся.
import { execFile } from "node:child_process";
import { statfsSync } from "node:fs";
import { freemem, totalmem, uptime } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const gigabytes = (bytes: number) => Math.round(bytes / 1024 ** 3);

export type Power = {
  battery: number | null; // проценты; null, если батареи нет
  plugged: boolean;
  minutes: number | null; // сколько ещё продержится
  cpu: number | null;
};

const SCRIPT = `
$b = Get-CimInstance Win32_Battery | Select-Object -First 1
$c = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
@{ percent = $b.EstimatedChargeRemaining; status = $b.BatteryStatus; minutes = $b.EstimatedRunTime; cpu = $c } | ConvertTo-Json -Compress`;

export function parsePower(json: string): Power {
  const data = JSON.parse(json);
  const plugged = data.status !== 1; // 1 = работает от батареи
  return {
    battery: data.percent ?? null,
    plugged,
    // На зарядке Windows присылает огромное «осталось»: его не показываем.
    minutes: !plugged && data.minutes > 0 && data.minutes < 6000 ? data.minutes : null,
    cpu: data.cpu === null || data.cpu === undefined ? null : Math.round(data.cpu),
  };
}

export async function readPower(): Promise<Power> {
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", SCRIPT], {
    windowsHide: true,
    timeout: 30_000,
  });
  return parsePower(stdout);
}

export function batteryLine(power: Power | null) {
  if (!power || power.battery === null) return "";
  if (power.plugged) return `🔌 Батарея ${power.battery}%, на зарядке`;
  const left =
    power.minutes === null ? "" : `, примерно ${Math.floor(power.minutes / 60)} ч ${power.minutes % 60} мин`;
  return `🔋 Батарея ${power.battery}%, без зарядки${left}`;
}

export function machineSummary(power: Power | null = null) {
  let disk = "";
  try {
    const stats = statfsSync("C:\\");
    disk = `💾 На диске C свободно ${gigabytes(stats.bavail * stats.bsize)} ГБ`;
  } catch {
    disk = "";
  }
  return [
    batteryLine(power),
    power?.cpu === null || power?.cpu === undefined ? "" : `⚙️ Процессор занят на ${power.cpu}%`,
    `🧠 Память свободна ${gigabytes(freemem())} из ${gigabytes(totalmem())} ГБ`,
    disk,
    `⏱ Компьютер включён ${Math.floor(uptime() / 3600)} ч`,
  ]
    .filter(Boolean)
    .join("\n");
}

// Предупреждение о разряде: по одному разу на 20% и на 10%.
export function createBatteryWatch(levels = [20, 10]) {
  let warned = 101;
  return (power: Power) => {
    if (power.battery === null || power.plugged) {
      warned = 101;
      return "";
    }
    const level = [...levels].sort((a, b) => a - b).find((limit) => power.battery! <= limit);
    if (level === undefined || level >= warned) return "";
    warned = level;
    return `🪫 Заряд ${power.battery}%. Подключи зарядку, иначе компьютер выключится.`;
  };
}

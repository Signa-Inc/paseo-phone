import type { LaterAction, createWatcher } from "./watcher";

export type PowerAction = Exclude<LaterAction, "notify"> | "cancel";

export type Run = (file: string, args: string[]) => Promise<void>;

// Через сколько секунд Windows выключит компьютер: за это время можно отменить.
const SHUTDOWN_DELAY_SECONDS = 60;
// Пауза перед сном, чтобы ответ успел дойти до телефона.
const SLEEP_DELAY_MS = 5000;

const SLEEP_SCRIPT =
  "Add-Type -AssemblyName System.Windows.Forms; " +
  "[System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)";

// Дольше этого последнее сообщение не ждём: компьютер всё равно выключится.
const LAST_WORD_MS = 4000;

export function createPower(run: Run, notify: (text: string) => Promise<unknown> = async () => {}) {
  let pending: NodeJS.Timeout | null = null;

  const clear = () => {
    if (pending) clearTimeout(pending);
    pending = null;
  };

  // Сообщение в самый последний момент, когда отменять уже поздно.
  const lastWord = (text: string) =>
    Promise.race([
      notify(text).catch(console.error),
      new Promise((done) => setTimeout(done, LAST_WORD_MS).unref()),
    ]);

  const later = (text: string, file: string, args: string[]) => {
    clear();
    pending = setTimeout(async () => {
      await lastWord(text);
      await run(file, args).catch(console.error);
    }, SLEEP_DELAY_MS);
  };

  return async (action: PowerAction) => {
    if (action === "lock") {
      await run("rundll32.exe", ["user32.dll,LockWorkStation"]);
      return "Экран заблокирован.";
    }
    if (action === "shutdown") {
      clear();
      await run("shutdown.exe", ["/s", "/t", String(SHUTDOWN_DELAY_SECONDS)]);
      pending = setTimeout(() => lastWord("⏻ Выключаюсь."), (SHUTDOWN_DELAY_SECONDS - 5) * 1000);
      return `Выключу компьютер через ${SHUTDOWN_DELAY_SECONDS} секунд.`;
    }
    if (action === "sleep") {
      later("💤 Засыпаю.", "powershell.exe", ["-NoProfile", "-Command", SLEEP_SCRIPT]);
      return "Засыпаю через 5 секунд.";
    }
    if (action === "hibernate") {
      later("💤 Ухожу в гибернацию.", "shutdown.exe", ["/h"]);
      return "Ухожу в гибернацию через 5 секунд.";
    }
    clear();
    try {
      await run("shutdown.exe", ["/a"]);
    } catch {
      return "Всё отменено.";
    }
    return "Выключение отменено.";
  };
}

type Request = {
  action: PowerAction | "notify";
  when: "now" | "after" | "timer";
  minutes?: number;
};

export function createHandlers(run: Run, watcher: ReturnType<typeof createWatcher>, power = createPower(run)) {
  return async ({ action, when, minutes }: Request) => {
    if (action !== "cancel" && when === "timer") {
      watcher.arm(action, minutes ?? 30);
      return { message: `Таймер включён: ${minutes ?? 30} минут.` };
    }
    if (action !== "cancel" && (when === "after" || action === "notify")) {
      watcher.arm(action);
      return { message: "Жду, пока все сессии закончат, и ещё 5 минут тишины." };
    }
    watcher.disarm();
    return { message: await power(action) };
  };
}

// Отложенные действия: «когда все закончат» и «по таймеру».
export type LaterAction = "sleep" | "hibernate" | "shutdown" | "lock" | "notify";
export type Plan = { action: LaterAction; minutes: number | null };

export const QUIET_MS = 5 * 60_000;
export const WARNING_MS = 60_000; // за минуту предупреждаем: можно отменить
export const CHECK_MS = 10_000;

export const NAMES: Record<LaterAction, string> = {
  sleep: "сон",
  hibernate: "гибернация",
  shutdown: "выключение",
  lock: "блокировка",
  notify: "уведомление",
};

type Sources = {
  busy: () => string[];
  idleMs: () => Promise<number>; // сколько не трогали мышь и клавиатуру
  run: (action: Exclude<LaterAction, "notify">) => Promise<unknown>;
  notify: (text: string) => Promise<unknown>;
  now?: () => number;
};

export function createWatcher({ busy, idleMs, run, notify, now = Date.now }: Sources) {
  let plan: Plan | null = null;
  let dueAt: number | null = null; // для таймера
  let quietSince: number | null = null;
  let fireAt: number | null = null; // идёт предупредительная минута
  let timer: NodeJS.Timeout | null = null;
  let checking = false;
  let problem = "";
  const worked = new Set<string>(); // кто работал, пока мы ждали

  const disarm = () => {
    plan = null;
    dueAt = quietSince = fireAt = null;
    if (timer) clearInterval(timer);
    timer = null;
  };

  // Ошибка уведомления не должна мешать самому действию.
  const tell = (text: string) =>
    notify(text).catch((error) => {
      problem = "Telegram: " + (error instanceof Error ? error.message : String(error));
    });

  // Пора ли действовать (без учёта предупредительной минуты).
  const ready = async (current: Plan) => {
    if (dueAt !== null) return now() >= dueAt;
    const working = busy();
    for (const label of working) worked.add(label);
    if (working.length > 0) {
      quietSince = null;
      return false;
    }
    quietSince ??= now();
    if (now() - quietSince < QUIET_MS) return false;
    // Только уведомить можно, даже если ты за компьютером.
    return current.action === "notify" || (await idleMs()) >= QUIET_MS;
  };

  const summary = () => (worked.size ? "\n\nРаботали:\n" + [...worked].join("\n") : "");

  const step = async (current: Plan) => {
    const isReady = await ready(current);
    // Пока ждали ответа Windows, могли отменить или выбрать другое.
    if (plan !== current) return;
    if (!isReady) {
      fireAt = null; // снова появилась работа: отсчёт сбрасываем
      return;
    }
    const action = current.action;
    if (action === "notify") {
      disarm();
      await tell("✅ Все сессии Claude Code и Codex закончили или ждут тебя." + summary());
      return;
    }
    if (fireAt === null) {
      fireAt = now() + WARNING_MS;
      await tell(`⏳ Через минуту: ${NAMES[action]}. Отменить: /power в боте или раздел «Питание».` + summary());
      return;
    }
    if (now() < fireAt) return;
    disarm();
    await run(action);
  };

  const check = async () => {
    const current = plan;
    if (!current || checking) return;
    checking = true;
    try {
      await step(current);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      console.error(problem);
    } finally {
      checking = false;
    }
  };

  return {
    arm(action: LaterAction, minutes: number | null = null) {
      disarm();
      problem = "";
      worked.clear();
      plan = { action, minutes };
      dueAt = minutes === null ? null : now() + minutes * 60_000;
      timer = setInterval(check, CHECK_MS);
    },
    disarm,
    check,
    state: () => ({
      armed: plan?.action ?? null,
      minutesLeft: dueAt === null ? null : Math.max(0, Math.ceil((dueAt - now()) / 60_000)),
      warning: fireAt !== null,
      busy: busy(),
      problem,
    }),
  };
}

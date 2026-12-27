// Отложенные действия: «когда все закончат» и «по таймеру».
export type LaterAction = "sleep" | "hibernate" | "shutdown" | "lock" | "notify";
export type Plan = { action: LaterAction; minutes: number | null };
// Записанный план: перезагрузка плагина его не сбрасывает.
export type SavedPlan = { action: LaterAction; dueAt: number | null; at: number };

export const QUIET_MS = 5 * 60_000;
export const WARNING_MS = 60_000; // за минуту предупреждаем: можно отменить
export const CHECK_MS = 10_000;
// Задача в фоне идёт дольше: спрашиваем, нужна ли она ещё.
export const ASK_MS = 30 * 60_000;

// Чат, из-за которого ждём только потому, что у него что-то идёт в фоне.
export type Background = { chat: string; label: string; since: number };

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
  background?: () => Background[];
  ask?: (task: Background, minutes: number, action: LaterAction) => Promise<unknown>;
  remember?: (plan: SavedPlan | null) => void;
  now?: () => number;
};

// После настоящего выключения или сна план не возвращаем: иначе компьютер выключился бы сам на следующий день.
const RELOAD_MS = 3 * 60_000;
export const survives = (plan: SavedPlan, aliveAt: number, bootedAt: number, now: number) =>
  now - aliveAt < RELOAD_MS && bootedAt < plan.at;

export function createWatcher({ busy, idleMs, run, notify, background, ask, remember, now = Date.now }: Sources) {
  let plan: Plan | null = null;
  let dueAt: number | null = null; // для таймера
  let quietSince: number | null = null;
  let fireAt: number | null = null; // идёт предупредительная минута
  let timer: NodeJS.Timeout | null = null;
  let checking = false;
  let problem = "";
  const worked = new Set<string>(); // кто работал, пока мы ждали
  const asked = new Map<string, number>(); // о какой задаче уже спросили

  const stop = () => {
    plan = null;
    dueAt = quietSince = fireAt = null;
    if (timer) clearInterval(timer);
    timer = null;
  };

  const disarm = () => {
    if (plan) remember?.(null);
    stop();
  };

  const begin = (action: LaterAction, minutes: number | null, due: number | null) => {
    stop();
    problem = "";
    worked.clear();
    asked.clear();
    plan = { action, minutes };
    dueAt = due;
    timer = setInterval(check, CHECK_MS);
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

  // Один вопрос на задачу. Ответили «актуально»: время начала сдвинется, и через полчаса спросим снова.
  const askAbout = async (current: Plan) => {
    for (const task of background?.() ?? []) {
      if (now() - task.since < ASK_MS || asked.get(task.chat) === task.since) continue;
      try {
        await ask?.(task, Math.floor((now() - task.since) / 60_000), current.action);
        asked.set(task.chat, task.since);
      } catch (error) {
        problem = "Telegram: " + (error instanceof Error ? error.message : String(error));
      }
    }
  };

  const step = async (current: Plan) => {
    if (dueAt === null) await askAbout(current);
    if (plan !== current) return;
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
      const due = minutes === null ? null : now() + minutes * 60_000;
      begin(action, minutes, due);
      remember?.({ action, dueAt: due, at: now() });
    },
    // Продолжить записанный план после перезагрузки плагина.
    restore: (saved: SavedPlan) => begin(saved.action, null, saved.dueAt),
    disarm,
    stop, // плагин выгружается: план остаётся записанным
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

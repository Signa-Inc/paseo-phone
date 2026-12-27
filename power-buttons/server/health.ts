// Отметка «бот на связи» для установщика: он не говорит «готово», пока не увидит её.
import { writeFileSync } from "node:fs";

export type Health = {
  startedAt: number;
  polledAt: number; // последний удачный запрос к Telegram
  confirmedAt: number; // нажали кнопку проверки, и нажатие дошло
  error: string; // последняя ошибка связи; пусто, если всё хорошо
};

export function createHealth(file: string, now: () => number = Date.now) {
  const health: Health = { startedAt: now(), polledAt: 0, confirmedAt: 0, error: "" };
  const set = (change: Partial<Health>) => {
    Object.assign(health, change);
    try {
      writeFileSync(file, JSON.stringify(health));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    }
  };
  set({});
  return {
    ok: () => set({ polledAt: now(), error: "" }),
    fail: (error: string) => set({ error }),
    confirm: () => set({ confirmedAt: now() }),
  };
}

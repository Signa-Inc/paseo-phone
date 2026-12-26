// «Компьютер снова на связи»: пока плагин жив, он отмечает время в файле.
// Большой перерыв значит, что компьютер был выключен или спал.
import { readFileSync, writeFileSync } from "node:fs";

const GAP_MS = 90_000; // перезагрузка плагина занимает секунды, это не считается

export function createAlive(file: string, announce: (text: string) => void) {
  return (now = Date.now()) => {
    let last = 0;
    try {
      last = Number(readFileSync(file, "utf8"));
    } catch {
      last = 0; // первый запуск: сообщать не о чем
    }
    writeFileSync(file, String(now));
    if (last && now - last > GAP_MS) {
      announce("✅ Компьютер снова на связи. Что присылали, пока он был недоступен, не выполняю: отправь ещё раз.");
    }
  };
}

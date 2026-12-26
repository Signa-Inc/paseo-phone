// Разбор коротких фраз и сообщений о лимите. Всё происходит на компьютере, без агентов.
export type Intent = "status" | "lock" | "sleep" | "hibernate" | "shutdown" | "cancel";

const PHRASES: [Intent, RegExp][] = [
  ["status", /^(состояние( компа| компьютера| пк)?|статус|заряд|батарея|сколько (заряда|процентов))$/],
  ["lock", /^(заблокируй|заблокировать|блокировка)( (комп|компьютер|экран|пк))?$/],
  ["sleep", /^(сон|усыпи|спящий режим|переведи в сон)( (комп|компьютер|пк))?$/],
  ["hibernate", /^(гибернация|в гибернацию)( (комп|компьютер|пк))?$/],
  ["shutdown", /^(выключи|выключить|выключение)( (комп|компьютер|пк))?$/],
  ["cancel", /^(отмена|отмени)( (сон|выключение|гибернацию))?$/],
];

// Только сообщение целиком: «выключи музыку в игре» должно уйти агенту.
export function intentOf(text: string): Intent | null {
  const clean = text.toLowerCase().replace(/ё/g, "е").replace(/[.!?,]/g, " ").replace(/\s+/g, " ").trim();
  return PHRASES.find(([, pattern]) => pattern.test(clean))?.[0] ?? null;
}

const LIMIT = /usage ?limit|hit your (\w+ )?limit|limit (has been )?reached|rate.?limit/i;

export const isLimit = (text: string) => LIMIT.test(text);

export function limitNotice(text: string) {
  const when = text.match(/(?:try again at|resets?(?: at)?)\s+([^.\n]+)/i)?.[1]?.trim();
  return `⛔ Кончился лимит.${when ? ` Вернётся: ${when}.` : ""}\n\n${text.slice(0, 600)}`;
}

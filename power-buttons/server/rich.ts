// Ответы агентов с настоящими таблицами: Telegram принимает Markdown через sendRichMessage.
// Если разметку не принял, то же самое уходит обычным текстом: сообщение не теряется.
import type { Api } from "./telegram";

const RICH_LIMIT = 30_000; // у Telegram 32768 символов
const PLAIN_LIMIT = 4000;

export const needsRich = (text: string) =>
  /^\s*\|.*\|\s*\n\s*\|[\s:|-]+\|\s*$/m.test(text) || // таблица
  /^#{1,6} |^\s*```|\*\*[^*\n]+\*\*|`[^`\n]+`|^\s*([-*+]|\d+\.) /m.test(text);

// Делит по абзацам, чтобы не разрезать таблицу; слишком длинный абзац режется по строкам.
export function split(text: string, limit: number) {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let at = rest.lastIndexOf("\n\n", limit);
    if (at < limit / 2) at = rest.lastIndexOf("\n", limit);
    if (at <= 0) at = limit;
    // Не разрезать эмодзи пополам.
    if (/[\uD800-\uDBFF]/.test(rest[at - 1]!)) at -= 1;
    parts.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).replace(/^\n+/, "");
  }
  return [...parts, rest];
}

// В Markdown соседние строки склеиваются в одну. Переносы как в чате: каждая строка остаётся строкой.
export function keepLines(text: string) {
  const lines = text.split("\n");
  let code = false;
  const special = /^\s*($|\||#{1,6} |```|>|([-*+]|\d+\.) |---)/;
  return lines
    .map((line, index) => {
      if (/^\s*```/.test(line)) code = !code;
      const next = lines[index + 1];
      if (code || next === undefined || /^\s*($|\||#{1,6} |```|---)/.test(line)) return line;
      return special.test(next) ? line : line + "\\";
    })
    .join("\n");
}

export async function sendRich(api: Api, chat: string, text: string, extra: object = {}) {
  const rich = needsRich(text);
  const parts = split(text, rich ? RICH_LIMIT : PLAIN_LIMIT);
  const sent: any[] = [];
  for (const [index, part] of parts.entries()) {
    const tail = index === parts.length - 1 ? extra : {};
    if (rich) {
      try {
        sent.push(
          await api("sendRichMessage", { chat_id: chat, rich_message: { markdown: keepLines(part) }, ...tail }),
        );
        continue;
      } catch (error) {
        // Нет связи: обычный текст тоже не дойдёт, а повтор может прийти дважды.
        if (error instanceof Error && error.message === "нет связи с Telegram") throw error;
      }
    }
    const plain = split(part, PLAIN_LIMIT);
    for (const [at, piece] of plain.entries()) {
      sent.push(await api("sendMessage", { chat_id: chat, text: piece, ...(at === plain.length - 1 ? tail : {}) }));
    }
  }
  return sent;
}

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

export type Segment = { code: boolean; text: string; language?: string };

// Отделяет блоки кода: они уходят отдельными сообщениями, у которых в Telegram есть копирование.
export function segments(text: string) {
  const found: Segment[] = [];
  let plain: string[] = [];
  let block: { fence: string; indent: number; language: string; lines: string[] } | null = null;
  const flush = () => {
    const rest = plain.join("\n").trim();
    if (rest) found.push({ code: false, text: rest });
    plain = [];
  };
  const close = () => {
    const code = block!.lines.join("\n");
    if (code.trim()) found.push({ code: true, text: code, ...(block!.language ? { language: block!.language } : {}) });
    block = null;
  };
  for (const line of text.split("\n")) {
    if (block) {
      const end = line.trim();
      if (end.startsWith(block.fence) && !end.replace(/`/g, "")) close();
      else block.lines.push(line.slice(Math.min(block.indent, line.length - line.trimStart().length)));
      continue;
    }
    const open = line.match(/^(\s*)(`{3,})\s*([\w+#-]*)[^`]*$/);
    if (!open) {
      plain.push(line);
      continue;
    }
    flush();
    block = { indent: open[1]!.length, fence: open[2]!, language: open[3]!, lines: [] };
  }
  if (block) close(); // ответ оборвался внутри блока
  flush();
  return found;
}

export async function sendRich(api: Api, chat: string, text: string, extra: object = {}) {
  const parts = segments(text);
  if (!parts.some((part) => part.code)) return sendText(api, chat, text, extra);
  const sent: any[] = [];
  for (const [index, part] of parts.entries()) {
    const tail = index === parts.length - 1 ? extra : {};
    if (!part.code) {
      sent.push(...(await sendText(api, chat, part.text, tail)));
      continue;
    }
    const pieces = split(part.text, PLAIN_LIMIT);
    for (const [at, piece] of pieces.entries()) {
      const entity = { type: "pre", offset: 0, length: piece.length, ...(part.language ? { language: part.language } : {}) };
      sent.push(
        await api("sendMessage", { chat_id: chat, text: piece, entities: [entity], ...(at === pieces.length - 1 ? tail : {}) }),
      );
    }
  }
  return sent;
}

async function sendText(api: Api, chat: string, text: string, extra: object) {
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

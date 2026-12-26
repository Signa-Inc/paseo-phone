// Чего чат на ПК хочет от тебя: вопрос, варианты ответа, разрешение или план. Только чтение.
import { describeRequest } from "./bot";
import { readTail, transcriptPath } from "./desktop";

export type Question = { text: string; options: string[] };
// at: когда спросил. blocking: чат стоит и ждёт ответа прямо сейчас.
export type Asked = Question & { at: number; blocking: boolean };

const TEXT_LIMIT = 1500;
const BUTTONS: Record<string, string> = {
  commit: "Закоммитить",
  create_pr: "Создать PR",
  merge: "Слить PR",
  fix_ci: "Починить CI",
  address_comments: "Ответить на замечания",
  resolve_conflicts: "Решить конфликты",
  verify: "Проверить",
  archive: "В архив",
  new_session: "Новый чат",
};

// Вопрос обычным текстом: берём конец сообщения, если в последнем абзаце что-то спрашивают.
export function questionInText(text: string): Question | undefined {
  const paragraphs = text.trim().split(/\n\s*\n/);
  if (!/\?[\s*_»")]*(\n|$)/.test(paragraphs.at(-1) ?? "")) return undefined;
  let tail = paragraphs.pop()!;
  // Варианты часто перечислены выше самого вопроса.
  while (paragraphs.length && tail.length + paragraphs.at(-1)!.length < 900) tail = paragraphs.pop() + "\n\n" + tail;
  return { text: tail.slice(-TEXT_LIMIT), options: [] };
}

function fromTool(name: string, input: any): Question | undefined {
  if (name === "AskUserQuestion") {
    const questions: any[] = input.questions ?? [];
    return {
      text: questions
        .map((item) =>
          [
            item.question + (item.multiSelect ? " (можно несколько)" : ""),
            ...(item.options ?? []).map((option: any) => `• ${option.label}${option.description ? ": " + option.description : ""}`),
          ].join("\n"),
        )
        .join("\n\n"),
      // Кнопки только для одного вопроса с одним ответом: иначе непонятно, на что ответ.
      options:
        questions.length === 1 && !questions[0].multiSelect
          ? (questions[0].options ?? []).map((option: any) => String(option.label))
          : [],
    };
  }
  if (name === "ExitPlanMode") {
    return { text: "План готов, одобрить?\n\n" + String(input.plan ?? "").slice(0, TEXT_LIMIT), options: ["Одобряю", "Не надо"] };
  }
  if (name.endsWith("__start_session") && input.initiation === "offer") {
    return { text: `Где делать задачу «${input.title ?? ""}»?`, options: ["В новом чате", "Делай здесь"] };
  }
  return undefined;
}

// Последний ход чата: вызовы без ответа, вопрос из итоговой карточки, последний текст.
export function findQuestion(jsonl: string, permission = false): Asked | undefined {
  let open = new Map<string, { name: string; input: any; at: number }>();
  let card: Asked | undefined;
  let last: { text: string; at: number } | undefined;
  for (const row of jsonl.split("\n")) {
    let entry: any;
    try {
      entry = JSON.parse(row);
    } catch {
      continue;
    }
    if (entry.isSidechain || (entry.type !== "user" && entry.type !== "assistant")) continue;
    const content = entry.message?.content;
    const parts: any[] = Array.isArray(content) ? content : [{ type: "text", text: content }];
    const at = Date.parse(entry.timestamp) || 0;
    if (entry.type === "user") {
      const results = parts.filter((part) => part.type === "tool_result");
      for (const result of results) open.delete(result.tool_use_id);
      if (!results.length && !entry.isMeta) {
        open = new Map(); // новое сообщение: прежние вопросы закрыты
        card = last = undefined;
      }
      continue;
    }
    for (const part of parts) {
      if (part.type === "text" && part.text?.trim()) last = { text: part.text, at };
      if (part.type !== "tool_use") continue;
      open.set(part.id, { name: part.name, input: part.input ?? {}, at });
      if (part.name.endsWith("__wrap_up") && part.input?.ask) {
        const actions: any[] = Array.isArray(part.input.actions) ? part.input.actions : [];
        card = {
          text: [part.input.recap, part.input.ask].filter(Boolean).join("\n\n"),
          options: actions.map((item) => item.label ?? BUTTONS[item.action]).filter(Boolean),
          at,
          blocking: false,
        };
      }
    }
  }
  const pending = [...open.values()];
  for (const call of pending) {
    const question = fromTool(call.name, call.input);
    if (question) return { ...question, at: call.at, blocking: true };
  }
  const call = pending.at(-1);
  if (permission && call) {
    return {
      text: "Просит разрешение.\n" + describeRequest({ id: "", name: call.name, input: call.input }),
      options: [],
      at: call.at,
      blocking: true,
    };
  }
  if (card) return card;
  const asked = last && questionInText(last.text);
  return asked && { ...asked, at: last!.at, blocking: false };
}

export function chatQuestion(id: string, permission = false) {
  const path = transcriptPath(id);
  try {
    return path ? findQuestion(readTail(path), permission) : undefined;
  } catch {
    return undefined; // запись занята: сообщим хотя бы о завершении
  }
}

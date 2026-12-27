// Закреплённое сообщение: кто сейчас работает на компьютере, в терминале с Paseo и в приложениях.
import type { Api } from "./telegram";

export type Working = { label: string; since: number; asks?: boolean; app?: boolean; background?: boolean };
export type BoardState = { id: number; pinned: boolean };

type Deps = {
  api: Api;
  owner: () => string;
  load: () => BoardState | undefined;
  save: (board: BoardState) => void;
};

const clock = (at: number) =>
  new Date(at).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });

// Название чата не должно ломать таблицу.
const cell = (text: string) => text.replace(/[|\\*_`\[\]<>~=$#]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);

function row(chat: Working) {
  // Метка вида «Проект · Чат (Claude)».
  const [, project = "", title = chat.label, agent = ""] = chat.label.match(/^(.*?) · (.*) \(([^()]*)\)$/) ?? [];
  const status = chat.asks
    ? "🔐 ждёт ответа"
    : `${chat.background ? "⚙️ в фоне" : "⏳"} с ${clock(chat.since)}`;
  const name = [cell(project), cell(title)].filter(Boolean).join(" · ");
  return `| ${name} | ${cell(agent.split("/")[0]!)} | ${status} |`;
}

function section(title: string, chats: Working[]) {
  if (!chats.length) return `**${title}:** никто не работает`;
  return [`**${title}**`, "", "| Чат | Агент | Статус |", "|:--|:--|:--|", ...chats.slice(0, 30).map(row)].join("\n");
}

export function boardText(chats: Working[]) {
  return [
    "### 🖥 Кто сейчас работает",
    section("Приложения на компьютере", chats.filter((chat) => chat.app)),
    section("Терминал и Paseo (CLI)", chats.filter((chat) => !chat.app)),
  ].join("\n\n");
}

export function createBoard({ api, owner, load, save }: Deps) {
  let shown = "";
  let running = false;

  const publish = async (body: string) => {
    const rich_message = { markdown: `${body}\n\nОбновлено в ${clock(Date.now())}` };
    let board = load();
    if (board) {
      try {
        await api("editMessageText", { chat_id: owner(), message_id: board.id, rich_message });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        // Сообщение удалили: заведём новое. Остальные сбои повторит следующая проверка.
        if (/not found|can't be edited/i.test(reason)) board = undefined;
        else if (!/not modified/i.test(reason)) throw error;
      }
    }
    if (!board) {
      const message = await api("sendRichMessage", { chat_id: owner(), rich_message, disable_notification: true });
      board = { id: message.message_id, pinned: false };
      save(board);
    }
    if (!board.pinned) {
      await api("pinChatMessage", { chat_id: owner(), message_id: board.id, disable_notification: true });
      save({ ...board, pinned: true });
    }
  };

  // Вызывается часто: в Telegram уходит, только когда список изменился.
  return async (read: () => Working[]) => {
    if (running) return;
    running = true;
    try {
      for (let body = boardText(read()); body !== shown; body = boardText(read())) {
        await publish(body);
        shown = body;
      }
    } finally {
      running = false;
    }
  };
}

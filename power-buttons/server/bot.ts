// Управление агентами из Telegram. Слушается только один человек: его ID записан в PASEO_CHAT.
import { basename } from "node:path";
import type { BoardState } from "./board";
import { formatMessages, projectName, type DesktopChat, type Line } from "./desktop";
import { readOutgoing, saveFile } from "./files";
import { writeJournal } from "./journal";
import { writeAnswer, type Note } from "./outbox";
import { sendRich } from "./rich";
import { lastReply, type Cli } from "./paseo";
import type { Question } from "./question";
import { makeLabel } from "./sessions";
import type { Api } from "./telegram";
import { intentOf, isLimit, limitNotice, type Intent } from "./text";
import { NAMES, type Background, type LaterAction, type SavedPlan } from "./watcher";

type Provider = "claude" | "codex";
export type Choice = { model: string; thinking: string; mode: string };
type Attachment = { path: string; image: boolean };

export type BotState = {
  current: string | null; // чат, куда уходит обычное сообщение
  draft: { provider: string; cwd: string; context?: string } | null; // выбран новый чат, ждём задачу
  notify: boolean; // сообщать о сессиях из приложений и CLI
  models?: Partial<Record<Provider, Choice>>;
  files?: Attachment[]; // присланы без подписи, ждут задачи
  board?: BoardState; // закреплённый список работающих чатов
  finishedAt?: number; // о завершениях до этого времени уже сообщили
  naming?: string | null; // ждём имя новой папки для этого агента
  moved?: Record<string, string>; // чат Paseo -> разговор, открытый на ПК
  openOnPc?: boolean; // переносить ответившие чаты в приложение на ПК (по умолчанию да)
  mine?: string[]; // чаты, которые запускали или вели из бота
  plan?: SavedPlan | null; // отложенное выключение или сон
  openLater?: string[]; // открыть на ПК, когда закончат: переживает перезагрузку плагина
};

export const DEFAULTS: Record<Provider, Choice> = {
  claude: { model: "claude-sonnet-5-6", thinking: "medium", mode: "default" },
  codex: { model: "gpt-6.2-sol", thinking: "medium", mode: "auto" },
};

const CLAUDE_MODELS: [string, string][] = [
  ["Sonnet 5.6", "claude-sonnet-5-6"],
  ["Opus 5.5", "claude-opus-5-5"],
  ["Opus 5.6", "claude-opus-5-6"],
  ["Sonnet 5.5", "claude-sonnet-5-5"],
  ["Haiku 5.5", "claude-haiku-5-5"],
];
const CODEX_MODELS: [string, string][] = [
  ["6.3 Astra", "gpt-6.3-astra"],
  ["6.2 Astra", "gpt-6.2-astra"],
  ["6.2 Sol", "gpt-6.2-sol"],
  ["6 Luna", "gpt-6-luna"],
];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODES: Record<Provider, [string, string][]> = {
  claude: [["Спрашивать обо всём", "default"], ["Правки без вопросов", "acceptEdits"], ["Авто", "auto"]],
  codex: [["Спрашивать", "auto"], ["Авто-проверка", "auto-review"]],
};

type Agent = { id: string; name: string; provider: string; cwd: string; status: string };

export type BotAgent = { id: string; title: string | null; cwd: string; provider: string };

export type PermissionRequest = {
  id: string;
  name?: string;
  kind?: string;
  title?: string;
  description?: string;
  input?: any;
};

type Deps = {
  api: Api;
  cli: Cli;
  owner: () => string;
  state: BotState;
  save: (state: BotState) => void;
  projects: () => string[];
  createProject: (name: string) => string;
  scratch: () => string; // новая пустая папка для чата без проекта
  agents?: () => string[]; // подключённые: claude, codex
  pinned: string[];
  busy: () => string[];
  machine: () => Promise<string>;
  power: (action: "sleep" | "hibernate" | "shutdown" | "lock" | "cancel") => Promise<string>;
  arm: (action: LaterAction, minutes?: number | null) => void;
  disarm: () => void;
  download: (fileId: string) => Promise<Buffer>;
  transcribe: (path: string) => Promise<string>;
  outbox?: string;
  desktopChats: () => DesktopChat[];
  desktopHistory: (id: string, count: number) => Line[];
  desktopWorking: (id: string) => boolean; // чат на ПК уже сам продолжил
  claudeSession: (agentId: string) => { session: string; cwd: string } | undefined;
  terminalChat: (session: string) => { pid: number; busy: boolean; cwd: string } | undefined;
  closeTerminal: (pid: number) => void;
  openDesktop: (session: string, cwd: string) => Promise<void>;
  backgroundRunning?: (session: string) => boolean;
  keepBackground?: (chat: string) => void;
  dropBackground?: (chat: string) => void;
  confirmed?: () => void; // нажата кнопка проверки из установщика
};

const MESSAGE_LIMIT = 4000;

export const COMMANDS = [
  { command: "status", description: "Состояние компьютера" },
  { command: "power", description: "Сон, выключение, блокировка" },
  { command: "new", description: "Новый чат" },
  { command: "chats", description: "Выбрать чат" },
  { command: "pc", description: "Открытые чаты Claude на ПК" },
  { command: "model", description: "Модель и усилие" },
  { command: "mode", description: "Когда спрашивать разрешение" },
  { command: "stop", description: "Остановить чат" },
  { command: "notify", description: "Вести из приложений на ПК" },
  { command: "settings", description: "Настройки" },
  { command: "help", description: "Подсказка" },
];

// Кнопки под полем ввода.
const MENU: Record<string, string> = {
  "💻 Состояние": "/status",
  "⚡ Питание": "/power",
  "🆕 Новый чат": "/new",
  "💬 Чаты": "/chats",
  "🖥 Чаты на ПК": "/pc",
  "🤖 Модель": "/model",
  "🔐 Разрешения": "/mode",
  "⚙️ Настройки": "/settings",
};
const MENU_KEYBOARD = {
  keyboard: [
    ["💻 Состояние", "⚡ Питание"],
    ["🆕 Новый чат", "💬 Чаты"],
    ["🤖 Модель", "🔐 Разрешения"],
    ["🖥 Чаты на ПК", "⚙️ Настройки"],
  ],
  resize_keyboard: true,
  is_persistent: true,
};

const HELP = `Пиши текстом или голосом: сообщение уйдёт в выбранный чат. Фото и файлы тоже можно.
Нужен файл с компьютера: попроси чат «скинь файл мне в бота» (до 50 МБ).
/new — новый чат   /chats — выбрать чат
/model — модель и усилие   /mode — когда спрашивать разрешение
/pc — открытые чаты Claude на компьютере
/stop — остановить чат   /status — состояние компьютера
/power — сон, выключение, блокировка   /notify — вести из приложений на ПК
/settings — настройки: открывать ли чаты на ПК
Слова «состояние», «сон», «выключи», «заблокируй», «отмена» выполняет сама Windows: лимиты не тратятся.`;

const PROVIDERS: Record<string, string> = { claude: "Claude", codex: "Codex" };

const POWER_BUTTONS: [string, string][][] = [
  [["Блокировка", "p:lock"], ["Сон", "ask:sleep"]],
  [["Гибернация", "ask:hibernate"], ["Выключить", "ask:shutdown"]],
  [["Сон после всех", "after:sleep"], ["Выкл. после всех", "after:shutdown"]],
  [["Гибернация после всех", "after:hibernate"], ["Только уведомить", "after:notify"]],
  [["Выкл. через 30 мин", "timer:30"], ["через 60 мин", "timer:60"]],
  [["Отмена", "p:cancel"]],
];

const keyboard = (rows: [string, string][][]) => ({
  inline_keyboard: rows.map((row) => row.map(([text, callback_data]) => ({ text, callback_data }))),
});

const pairs = <T>(items: T[]) =>
  items.reduce<T[][]>((rows, item, index) => (index % 2 ? rows[rows.length - 1]!.push(item) : rows.push([item]), rows), []);

export function describeRequest(request: PermissionRequest) {
  const input = request.input ?? {};
  if (input.command) return `Выполнить команду:\n${String(input.command).slice(0, 1500)}`;
  const path = input.file_path ?? input.path ?? input.notebook_path;
  if (path) return `${request.name ?? "Доступ"}: файл или папка\n${path}`;
  return `${request.title ?? request.name ?? "действие"}\n${
    request.description && request.description !== "-" ? request.description : JSON.stringify(input).slice(0, 700)
  }`;
}

// Заметка о чате на ПК: на неё можно ответить.
type ChatNote = { project: string; chat: string; answerId?: string; chatId?: string; question?: string; options?: string[]; copyId?: string };

const DESK = "🖥 Открыть на ПК";

export function createBot(deps: Deps) {
  const { api, cli, state } = deps;
  const byMessage = new Map<number, string>(); // сообщение бота -> чат агента
  let projectList: string[] = [];
  // Сообщения от агентов на ПК: ответ на них идёт в журнал их проекта, а не в чат Paseo.
  const byNote = new Map<number, ChatNote>();
  const movedNotes = new Map<string, ChatNote>(); // разговоры, переехавшие из Paseo на ПК
  const terminalCwd = new Map<string, string>(); // разговор из терминала -> его папка

  const desk = (provider: string, id: string) =>
    provider.startsWith("claude") ? { reply_markup: keyboard([[[DESK, "desk:" + id]]]) } : {};

  const send = async (text: string, extra: object = {}, agentId?: string) => {
    for (let at = 0; at < text.length; at += MESSAGE_LIMIT) {
      const last = at + MESSAGE_LIMIT >= text.length;
      const message = await api("sendMessage", {
        chat_id: deps.owner(),
        text: text.slice(at, at + MESSAGE_LIMIT),
        ...(last ? extra : {}),
      });
      if (agentId && message) byMessage.set(message.message_id, agentId);
    }
  };

  // Ответы агентов: с настоящими таблицами, заголовками и списками.
  const post = async (text: string, extra: object = {}, agentId?: string) => {
    const messages = await sendRich(api, deps.owner(), text, extra);
    for (const message of messages) if (agentId && message) byMessage.set(message.message_id, agentId);
    return messages;
  };

  const update = (change: Partial<BotState>) => {
    Object.assign(state, change);
    deps.save(state);
  };

  // Был ли чат в очереди «открыть, когда закончит»; из очереди он убирается.
  const unqueue = (agentId: string) => {
    const queued = Boolean(state.openLater?.includes(agentId));
    if (queued) update({ openLater: state.openLater!.filter((id) => id !== agentId) });
    return queued;
  };

  const enabled = () => (deps.agents?.() ?? ["claude", "codex"]) as Provider[];
  const choice = (provider: Provider) => state.models?.[provider] ?? DEFAULTS[provider];
  const choose = (provider: Provider, change: Partial<Choice>) =>
    update({ models: { ...state.models, [provider]: { ...choice(provider), ...change } } });

  const listAgents = async (): Promise<Agent[]> => await cli(["ls", "-g", "--json"]);

  const agentLabel = (agent: { cwd: string; title?: string | null; name?: string; provider: string }) =>
    makeLabel(agent.cwd, agent.title ?? agent.name, PROVIDERS[agent.provider.split("/")[0]!] ?? agent.provider);

  const opensOnPc = () => state.openOnPc !== false;
  // Чаты, начатые в приложении Paseo и ни разу не тронутые из бота, сами на ПК не переезжают.
  const claim = (agentId: string) =>
    update({ mine: [...(state.mine ?? []).filter((id) => id !== agentId), agentId].slice(-100) });

  const takeFiles = () => {
    const files = state.files ?? [];
    if (files.length) update({ files: [] });
    return files;
  };

  const withFiles = (prompt: string, files: Attachment[]) => ({
    prompt: files.length ? `${prompt}\n\nПрисланные файлы:\n${files.map((file) => file.path).join("\n")}` : prompt,
    images: files.filter((file) => file.image).flatMap((file) => ["--image", file.path]),
  });

  async function startChat(
    provider: Provider,
    cwd: string,
    text: string,
    context = state.draft?.context,
    title = text.replace(/\s+/g, " ").slice(0, 40),
  ) {
    const { model, thinking, mode } = choice(provider);
    const { prompt, images } = withFiles(context ? `${context}\n\nМоя новая задача:\n${text}` : text, takeFiles());
    const created = await cli([
      "run", "--provider", provider, "--model", model, "--thinking", thinking, "--mode", mode,
      "--cwd", cwd, "--title", title, "--no-wait", "--json", ...images, "--", prompt,
    ]);
    update({ current: created.agentId, draft: null });
    claim(created.agentId);
    writeJournal(cwd, "пользователь из Telegram", title, text);
    await send(`▶️ Начал: ${agentLabel({ cwd, title, provider })}\n${model}, ${thinking}`, opensOnPc() ? {} : desk(provider, created.agentId), created.agentId);
    return created.agentId as string;
  }

  const copyContext = (chat: DesktopChat) =>
    `Это продолжение чата «${chat.title}». Вот его последние сообщения:\n\n${formatMessages(deps.desktopHistory(chat.id, 12), 1200)}`;

  // Ответ на сообщение о чате с ПК: сразу продолжаем его копию. Второй ответ идёт в ту же копию.
  async function answerChat(note: ChatNote, text: string) {
    if (note.copyId) return sendToChat(note.copyId, text);
    const chat = deps.desktopChats().find((entry) => entry.id === note.chatId);
    if (!chat || deps.desktopWorking(chat.id)) {
      writeJournal(note.project, "ответ пользователя из Telegram", note.chat, text);
      return send(
        chat
          ? "Этот чат на ПК уже работает, поэтому копию не запускаю. Записал ответ в журнал: чат увидит его при следующем ответе."
          : "Этот чат уже в архиве, копию не запускаю. Ответ записал в журнал проекта.",
      );
    }
    const asked = note.question ? `\n\nТы спросил меня:\n${note.question}\n\nЭто мой ответ на вопрос.` : "";
    note.copyId = await startChat("claude", chat.project, text, copyContext(chat) + asked, "Копия: " + chat.title.replace(/^(Копия: )+/, "").slice(0, 50));
  }

  async function sendToChat(agentId: string, text: string): Promise<unknown> {
    // Разговор уже на ПК: писать в старый чат Paseo нельзя, он пошёл бы в двух местах.
    const moved = state.moved?.[agentId];
    if (moved) {
      const note = movedNotes.get(moved);
      if (note) return answerChat(note, text);
      const chat = deps.desktopChats().find((entry) => entry.id === moved);
      if (!chat) return send("Этот чат переехал на ПК и уже в архиве. Выбери другой: /chats");
      const fresh = { project: chat.project, chat: chat.title, chatId: moved };
      movedNotes.set(moved, fresh);
      return answerChat(fresh, text);
    }
    const { prompt, images } = withFiles(text, takeFiles());
    await cli(["send", agentId, "--no-wait", "--json", "--behavior=steer", ...images, "--prompt=" + prompt]);
    update({ current: agentId, draft: null });
    claim(agentId);
    const agent = (await listAgents()).find((entry) => entry.id === agentId);
    if (agent) writeJournal(agent.cwd, "пользователь из Telegram", agent.name, text);
  }

  // Переносит чат Paseo в приложение: сначала архив, чтобы разговор не шёл в двух местах.
  async function moveToDesktop(agentId: string) {
    const found = deps.claudeSession(agentId);
    if (!found) return send("Не нашёл разговор этого чата. На ПК открываются только чаты Claude.");
    const listed = (await listAgents()).some((agent) => agent.id === agentId);
    if (listed) await cli(["archive", agentId, "--force", "--json"]);
    await deps.openDesktop(found.session, found.cwd);
    update({
      moved: { ...state.moved, [agentId]: found.session },
      // Когда чаты открываются сами, переписка с телефона не должна обрываться.
      ...(state.current === agentId && !opensOnPc() ? { current: null } : {}),
    });
    return send("🖥 Открыл чат в приложении Claude на ПК. В Paseo он убран в архив.");
  }

  async function openButton(kind: string, value: string) {
    if (value.startsWith("s:")) {
      const session = value.slice(2);
      const terminal = deps.terminalChat(session);
      if (terminal) terminalCwd.set(session, terminal.cwd);
      if (terminal && kind !== "deskstop") {
        return send(
          terminal.busy ? "Этот чат сейчас работает в терминале." : "Этот чат ещё открыт в терминале.",
          { reply_markup: keyboard([[[terminal.busy ? "⏹ Остановить и открыть" : "✖ Закрыть там и открыть", "deskstop:" + value]]]) },
        );
      }
      if (terminal) deps.closeTerminal(terminal.pid);
      const cwd = terminalCwd.get(session) ?? deps.desktopChats().find((entry) => entry.id === session)?.project;
      if (!cwd) return send("Не нашёл папку этого чата. Открой его на ПК командой claude --resume.");
      await deps.openDesktop(session, cwd);
      return send("🖥 Открыл чат в приложении Claude на ПК.");
    }
    const running = (await listAgents()).find((agent) => agent.id === value)?.status === "running";
    if (running && kind === "desk") {
      return send("Чат ещё отвечает.", {
        reply_markup: keyboard([
          [["⏳ Открыть, когда закончит", "deskwait:" + value]],
          [["⏹ Остановить и открыть", "deskstop:" + value]],
        ]),
      });
    }
    if (running && kind === "deskwait") {
      unqueue(value);
      update({ openLater: [...(state.openLater ?? []), value] });
      return send("Открою на ПК, как только закончит.");
    }
    unqueue(value);
    if (running) await cli(["stop", value, "--json"]);
    return moveToDesktop(value);
  }

  async function startDraft(provider: Provider, cwd: string) {
    update({ draft: { provider, cwd }, current: null, naming: null });
    const where = basename(cwd).startsWith("scratch-") ? "без папки" : `в «${basename(cwd)}»`;
    return askModel(provider, `Новый чат ${PROVIDERS[provider]} ${where}.`);
  }

  // Модель спрашиваем у каждого нового чата. Задачу можно написать и сразу: возьмётся отмеченная.
  const askModel = (provider: Provider, head: string) => {
    const models = provider === "claude" ? CLAUDE_MODELS : CODEX_MODELS;
    return send(`${head}
Какую модель взять? Можно сразу написать задачу: возьму отмеченную.`, {
      reply_markup: keyboard(
        pairs(
          models.map(([name, id]) => [(choice(provider).model === id ? "✅ " : "") + name, `use-model:${provider}:${id}`] as [string, string]),
        ),
      ),
    });
  };

  async function deliver(text: string, repliedTo?: number) {
    const note = repliedTo === undefined ? undefined : byNote.get(repliedTo);
    if (note?.chatId) return answerChat(note, text);
    if (note) {
      writeJournal(note.project, "ответ пользователя из Telegram", note.chat, text);
      if (note.answerId) writeAnswer(note.answerId, text, deps.outbox);
      return send(note.answerId ? "Передал агенту." : "Записал в журнал проекта: агент увидит это при следующем ответе.");
    }
    if (state.naming) return startDraft(state.naming as Provider, deps.createProject(text));
    const replied = repliedTo === undefined ? undefined : byMessage.get(repliedTo);
    if (replied) return sendToChat(replied, text);
    if (state.draft) return startChat(state.draft.provider as Provider, state.draft.cwd, text);
    if (state.current) return sendToChat(state.current, text);
    return send("Сначала выбери чат: /new (можно без папки) или /chats");
  }

  // Куда класть присланный файл: в проект того чата, которому он предназначен.
  async function targetProject(repliedTo?: number) {
    const agentId = (repliedTo === undefined ? undefined : byMessage.get(repliedTo)) ?? state.current;
    if (state.draft && !(repliedTo !== undefined && byMessage.has(repliedTo))) return state.draft.cwd;
    const moved = agentId ? state.moved?.[agentId] : undefined;
    if (moved) return deps.desktopChats().find((chat) => chat.id === moved)?.project;
    return (await listAgents()).find((agent) => agent.id === agentId)?.cwd;
  }

  const showStatus = async () => {
    const busy = deps.busy();
    await send(
      `${await deps.machine()}\n\n` +
        (busy.length ? "🤖 Сейчас работают:\n" + busy.join("\n") : "🤖 Сейчас никто не работает."),
    );
  };

  const confirm = (action: string) => {
    const names: Record<string, string> = { sleep: "сон", hibernate: "гибернацию", shutdown: "выключение" };
    return send(`Точно ${names[action]}?`, {
      reply_markup: keyboard([[["Да", "p:" + action], ["Нет", "p:cancel"]]]),
    });
  };

  async function runIntent(intent: Intent) {
    if (intent === "status") return showStatus();
    if (intent === "lock") return send(await deps.power("lock"));
    if (intent === "cancel") {
      deps.disarm();
      return send(await deps.power("cancel"));
    }
    return confirm(intent);
  }

  const showModels = () => {
    const mark = (on: boolean, text: string) => (on ? "✅ " : "") + text;
    const rows = enabled().flatMap((provider) => {
      const { model, thinking } = choice(provider);
      const models = provider === "claude" ? CLAUDE_MODELS : CODEX_MODELS;
      const prefix = provider === "codex" ? "Codex " : "";
      return [
        ...pairs(models.map(([name, id]) => [mark(model === id, prefix + name), `model:${provider}:${id}`] as [string, string])),
        EFFORTS.map((effort) => [mark(thinking === effort, effort), `effort:${provider}:${effort}`] as [string, string]),
      ];
    });
    const now = enabled().map((provider) => `${PROVIDERS[provider]}: ${choice(provider).model}, ${choice(provider).thinking}`);
    return send(`Для новых чатов сейчас:\n${now.join("\n")}`, { reply_markup: keyboard(rows) });
  };

  const showModes = () =>
    send("Когда агенту спрашивать разрешение? Действует на новые чаты и на выбранный.", {
      reply_markup: keyboard(
        enabled().flatMap((provider) =>
          MODES[provider].map(([name, id]) => [
            [(choice(provider).mode === id ? "✅ " : "") + `${PROVIDERS[provider]}: ${name}`, `mode:${provider}:${id}`] as [string, string],
          ]),
        ),
      ),
    });

  const showSettings = () =>
    send(
      "Настройки.\n\nОткрывать чаты на ПК: когда чат из бота ответил, он переезжает в приложение Claude. " +
        "Следующее сообщение с телефона продолжит его копией, которая помнит последние сообщения.",
      {
        reply_markup: keyboard([
          [[`${opensOnPc() ? "✅" : "⬜"} Открывать чаты на ПК`, "set:open"]],
          [[`${state.notify ? "✅" : "⬜"} Вести из приложений на ПК`, "set:notify"]],
        ]),
      },
    );

  // Можно ли открыть ответивший чат на ПК без нажатия кнопки.
  function opensByItself(agent: BotAgent) {
    if (!opensOnPc() || !state.mine?.includes(agent.id) || !agent.provider.startsWith("claude")) return false;
    const found = deps.claudeSession(agent.id);
    // Пока у чата что-то идёт в фоне, переносить нельзя: архив остановил бы задачу.
    return Boolean(found && !deps.backgroundRunning?.(found.session));
  }

  async function command(name: string) {
    update({ naming: null }); // любая команда отменяет ввод имени папки
    if (name === "/new") {
      return send("Какой агент?", {
        reply_markup: keyboard([enabled().map((agent) => [PROVIDERS[agent]!, "new:" + agent] as [string, string])]),
      });
    }
    if (name === "/chats") {
      const agents = (await listAgents()).slice(0, 12);
      if (!agents.length) return send("Чатов пока нет. Создай: /new");
      return send("Выбери чат:", {
        reply_markup: keyboard(
          agents.map((agent) => [
            [(agent.status === "running" ? "⏳ " : "") + agentLabel(agent), "use:" + agent.id],
          ]),
        ),
      });
    }
    if (name === "/stop") {
      if (!state.current) return send("Чат не выбран: /chats");
      await cli(["stop", state.current, "--json"]);
      return send("Остановил.");
    }
    if (name === "/status") return showStatus();
    if (name === "/pc") {
      const chats = deps.desktopChats();
      if (!chats.length) return send("Открытых чатов Claude на компьютере не нашёл.");
      return send("Неархивные чаты Claude на ПК:", {
        reply_markup: keyboard(chats.map((chat) => [[`${projectName(chat.project)} · ${chat.title}`, "pc:" + chat.id]])),
      });
    }
    if (name === "/settings") return showSettings();
    if (name === "/model") return showModels();
    if (name === "/mode") return showModes();
    if (name === "/power") return send("Компьютер:", { reply_markup: keyboard(POWER_BUTTONS) });
    if (name === "/notify") {
      update({ notify: !state.notify });
      return send(state.notify ? "Сообщения о сессиях на ПК включены." : "Выключил.");
    }
    return send(HELP, { reply_markup: MENU_KEYBOARD });
  }

  async function button(data: string, messageId: number) {
    const [kind, value = ""] = data.split(/:(.*)/);
    if (kind === "pick") {
      const note = byNote.get(messageId);
      const option = note?.options?.[Number(value)];
      if (!note || !option) return send("Кнопка устарела: бот перезапускался. Открой чат: /pc");
      if (note.chatId) return answerChat(note, option);
      writeJournal(note.project, "ответ пользователя из Telegram", note.chat, option);
      return send(`Записал в журнал проекта: «${option}».`);
    }
    if (kind === "new") {
      projectList = deps.projects();
      return send("Какой проект?", {
        reply_markup: keyboard([
          ...projectList.map((path, index) => [
            [(deps.pinned.includes(path) ? "⭐ " : "") + basename(path), `dir:${value}:${index}`] as [string, string],
          ]),
          [["📂 Без папки", "nodir:" + value], ["➕ Новая папка", "mkdir:" + value]],
        ]),
      });
    }
    if (kind === "dir") {
      const [provider = "", index = ""] = value.split(":");
      const cwd = projectList[Number(index)];
      if (!cwd || !PROVIDERS[provider]) return send("Список устарел, начни заново: /new");
      return startDraft(provider as Provider, cwd);
    }
    if (kind === "nodir") {
      if (!PROVIDERS[value]) return;
      return startDraft(value as Provider, deps.scratch());
    }
    if (kind === "mkdir") {
      if (!PROVIDERS[value]) return;
      update({ naming: value, draft: null, current: null });
      return send("Напиши название новой папки.");
    }
    if (kind === "pc" || kind === "copy") {
      const chat = deps.desktopChats().find((entry) => entry.id === value);
      if (!chat) return send("Этот чат уже в архиве или удалён: /pc");
      const label = `${projectName(chat.project)} · ${chat.title}`;
      if (kind === "copy") {
        update({
          draft: {
            provider: "claude",
            cwd: chat.project,
            context: copyContext(chat),
          },
          current: null,
          naming: null,
        });
        return askModel("claude", `Копия чата «${label}» готова.`);
      }
      const history = formatMessages(deps.desktopHistory(chat.id, 6), 900) || "Сообщений пока нет.";
      await post(`🖥 ${label}\n\n${history}`);
      const message = await api("sendMessage", {
        chat_id: deps.owner(),
        text: "Ответь на это сообщение, и я сразу продолжу копию этого чата.",
        reply_markup: keyboard([[["▶️ Продолжить копией", "copy:" + chat.id]]]),
      });
      byNote.set(message.message_id, { project: chat.project, chat: chat.title, chatId: chat.id });
      return;
    }
    if (kind === "check") {
      deps.confirmed?.();
      return send("✅ Бот работает: нажатие дошло до компьютера, ответ вернулся. Начни с /new или /help.");
    }
    if (kind === "set") {
      if (value === "open") update({ openOnPc: !opensOnPc() });
      if (value === "notify") update({ notify: !state.notify });
      return showSettings();
    }
    if (kind === "bg") {
      const [answer, chat = ""] = value.split(":");
      if (answer === "keep") {
        deps.keepBackground?.(chat);
        return send("Жду дальше. Если задача не закончится, через полчаса спрошу снова.");
      }
      deps.dropBackground?.(chat);
      const busy = deps.busy();
      return send(
        "Эту задачу больше не жду." +
          (busy.length ? "\n\nЕщё работают:\n" + busy.join("\n") : "\n\nОстальные закончили."),
      );
    }
    if (kind.startsWith("desk")) return openButton(kind, value);
    if (kind === "use") {
      const agent = (await listAgents()).find((entry) => entry.id === value);
      if (!agent) return send("Этого чата уже нет: /chats");
      update({ current: agent.id, draft: null, naming: null });
      return send("Пишешь в: " + agentLabel(agent), desk(agent.provider, agent.id), agent.id);
    }
    if (kind === "use-model") {
      const [provider = "", model = ""] = value.split(":");
      if (!PROVIDERS[provider]) return;
      choose(provider as Provider, { model });
      return send(`Модель: ${model}, ${choice(provider as Provider).thinking}.` + (state.draft ? " Напиши задачу." : " Запомнил."));
    }
    if (kind === "model" || kind === "effort" || kind === "mode") {
      const [provider = "", id = ""] = value.split(":") as [Provider, string];
      if (!PROVIDERS[provider]) return;
      const key = kind === "model" ? "model" : kind === "effort" ? "thinking" : "mode";
      choose(provider as Provider, { [key]: id });
      if (kind === "mode" && state.current) {
        const agent = (await listAgents()).find((entry) => entry.id === state.current);
        if (agent?.provider.startsWith(provider)) await cli(["agent", "mode", agent.id, id, "--json"]);
      }
      return send(`${PROVIDERS[provider]}: ${id}. Запомнил.`);
    }
    if (kind === "allow" || kind === "deny") {
      const [agentId = "", requestId = ""] = value.split(":");
      await cli(["permit", kind, agentId, requestId, "--json"]);
      return send(kind === "allow" ? "✅ Разрешил." : "🚫 Запретил.");
    }
    if (kind === "ask") return confirm(value);
    if (kind === "p") {
      const action = value as "sleep" | "hibernate" | "shutdown" | "lock" | "cancel";
      if (action !== "lock") deps.disarm();
      return send(await deps.power(action));
    }
    if (kind === "after") {
      deps.arm(value as LaterAction);
      return send("Жду, пока все сессии закончат, и ещё 5 минут тишины. Отмена: /power");
    }
    if (kind === "timer") {
      deps.arm("shutdown", Number(value));
      return send(`Выключу через ${value} минут. Отмена: /power`);
    }
  }

  async function attachment(message: any) {
    const photo = message.photo?.at(-1);
    const voice = message.voice ?? message.video_note;
    const file = photo ?? voice ?? message.document ?? message.audio ?? message.video;
    if (!file) return send("Такое я не понимаю: пришли текст, голосовое, фото или файл.");
    if (file.file_size > 20 * 1024 * 1024) return send("Файл больше 20 МБ: Telegram не отдаёт такие ботам.");
    const repliedTo = message.reply_to_message?.message_id;
    const project = await targetProject(repliedTo);
    if (!project) return send("Сначала выбери чат: /new или /chats. Потом пришли ещё раз.");
    const name = file.file_name ?? (photo ? "photo.jpg" : voice ? "voice.ogg" : "file");
    const path = saveFile(project, name, await deps.download(file.file_id));

    if (voice) {
      await send("🎤 Распознаю…");
      const text = await deps.transcribe(path);
      if (!text) return send("В голосовом ничего не расслышал.");
      await send(`🎤 «${text}»`);
      const intent = intentOf(text);
      return intent ? runIntent(intent) : deliver(text, repliedTo);
    }
    const image = Boolean(photo) || String(file.mime_type ?? "").startsWith("image/");
    update({ files: [...(state.files ?? []), { path, image }] });
    if (message.caption) return deliver(message.caption, repliedTo);
    return send("📎 Получил. Напиши или скажи, что с этим сделать.");
  }

  return {
    async handle(incoming: any) {
      const callback = incoming.callback_query;
      const message = callback?.message ?? incoming.message;
      const from = callback?.from ?? incoming.message?.from;
      // Чужим бот не отвечает вообще.
      if (!message || message.chat.type !== "private" || String(from?.id) !== deps.owner()) return;
      try {
        if (callback) {
          await api("answerCallbackQuery", { callback_query_id: callback.id });
          return await button(callback.data, message.message_id);
        }
        const text: string = MENU[message.text] ?? message.text ?? "";
        if (!text) return await attachment(message);
        if (text.startsWith("/")) return await command(text.split(/\s+/)[0]!);
        const intent = intentOf(text);
        if (intent) return await runIntent(intent);
        return await deliver(text, message.reply_to_message?.message_id);
      } catch (error) {
        const reason = error instanceof Error ? error.message.slice(0, 800) : String(error);
        await send("Не получилось: " + reason);
      }
    },

    async turnEnded(agent: BotAgent, outcome: { kind: string; error?: { message: string } }) {
      const label = agentLabel(agent);
      const asked = unqueue(agent.id);
      const then = async (open = asked) => {
        if (open) await moveToDesktop(agent.id).catch((error) => send("Не получилось открыть на ПК: " + error.message));
      };
      const extra = asked ? {} : desk(agent.provider, agent.id);
      if (outcome.kind === "canceled") return then();
      if (outcome.kind === "failed") {
        const reason = outcome.error?.message ?? "ошибка";
        await send(`❌ ${label}\n${isLimit(reason) ? limitNotice(reason) : reason}`, extra, agent.id);
        return then();
      }
      // Текст не прочитался: всё равно сообщаем, что агент закончил.
      const read = () => cli(["logs", agent.id, "--tail", "200", "--filter", "text", "--json"]);
      const log = await read().catch(read).catch(() => null);
      const reply = log ? lastReply(log.items ?? []) || "Готово." : "Закончил, но ответ прочитать не удалось: открой чат на ПК.";
      // Claude иногда присылает сообщение о лимите обычным коротким ответом.
      const limited = reply.length < 300 && isLimit(reply);
      writeJournal(agent.cwd, "агент", agent.title ?? "чат", reply);
      const open = asked || (!limited && opensByItself(agent));
      await post(`${limited ? "❌" : "✅"} ${label}\n\n${limited ? limitNotice(reply) : reply}`, open ? {} : extra, agent.id);
      await then(open);
    },

    async permission(agent: BotAgent, request: PermissionRequest) {
      // В кнопку помещается 64 байта, поэтому берём начало ID агента: Paseo это понимает.
      const data = (kind: string) => `${kind}:${agent.id.slice(0, 8)}:${request.id}`.slice(0, 64);
      if (request.kind === "question") {
        const questions = (request.input?.questions ?? [])
          .map((item: any) => `${item.question}\n${(item.options ?? []).map((option: any) => "• " + option.label).join("\n")}`)
          .join("\n\n");
        return send(
          `❓ ${agentLabel(agent)}\n${questions || describeRequest(request)}\n\nОтветь на это сообщение своими словами.`,
          {},
          agent.id,
        );
      }
      await send(
        `🔐 ${agentLabel(agent)}\nПросит разрешение.\n${describeRequest(request)}`,
        {
          reply_markup: keyboard([
            [["✅ Разрешить", data("allow")], ["🚫 Запретить", data("deny")]],
            ...(agent.provider.startsWith("claude") ? [[[DESK, "desk:" + agent.id] as [string, string]]] : []),
          ]),
        },
        agent.id,
      );
    },

    send,

    // Перед сном или выключением: задача в фоне идёт слишком долго.
    askBackground(task: Background, minutes: number, action: LaterAction) {
      const waits = action === "notify" ? "уведомлением" : `действием «${NAMES[action]}»`;
      return send(
        `❓ ${task.label}\nУже ${minutes} мин идёт задача в фоне, из-за неё жду с ${waits}. Она ещё актуальна?`,
        {
          reply_markup: keyboard([[["Да, ещё полчаса", "bg:keep:" + task.chat], ["Нет, не ждать", "bg:drop:" + task.chat]]]),
        },
      );
    },

    savePlan: (plan: SavedPlan | null) => update({ plan }),

    saveBoard: (board: BoardState) => update({ board }),

    remember: (finishedAt: number) => update({ finishedAt: Math.max(finishedAt, state.finishedAt ?? 0) }),

    // Вопрос или сообщение от Claude Code или Codex, открытых на компьютере.
    async note(note: Note) {
      const label = makeLabel(note.project, note.chat, "на ПК");
      writeJournal(note.project, note.kind === "ask" ? "вопрос агента" : "агент", note.chat, note.text);
      const messages = await post(
        `${note.kind === "ask" ? "❓" : "💬"} ${label}\n\n${note.text}`,
        // Вопрос сразу открывает ответ именно на него.
        note.kind === "ask" ? { reply_markup: { force_reply: true } } : {},
      );
      for (const message of messages) {
        byNote.set(message.message_id, {
          project: note.project,
          chat: note.chat,
          ...(note.kind === "ask" ? { answerId: note.id } : {}),
        });
      }
    },

    // Файлы от агента. Он ждёт итог, поэтому ошибка возвращается ему, а не теряется.
    async files(note: Note) {
      const done: string[] = [];
      const failed: string[] = [];
      const agent = note.agent
        ? await listAgents().then((list) => list.find((entry) => entry.id === note.agent)).catch(() => undefined)
        : undefined;
      const label = agent ? agentLabel(agent) : makeLabel(note.project, note.chat, "на ПК");
      for (const path of note.files ?? []) {
        try {
          const file = readOutgoing(path);
          const form = new FormData();
          form.append("chat_id", deps.owner());
          form.append("caption", [`📎 ${label}`, done.length ? "" : note.text].filter(Boolean).join("\n\n").slice(0, 1024));
          form.append("document", file);
          const message = await api("sendDocument", form);
          // Ответ на файл попадает в тот же чат, что и ответ на обычное сообщение.
          if (note.agent) byMessage.set(message.message_id, note.agent);
          else byNote.set(message.message_id, { project: note.project, chat: note.chat });
          done.push(path);
        } catch (error) {
          failed.push(error instanceof Error ? error.message : String(error));
        }
      }
      if (done.length) writeJournal(note.project, "агент", agent?.name ?? note.chat, "Отправил в Telegram файлы:\n" + done.join("\n"));
      writeAnswer(note.id, JSON.stringify({ done, failed }), deps.outbox);
    },

    // Сессия из приложения закончила работу: на это тоже можно ответить.
    // Ответ приходит всегда целиком: и когда чат ждёт тебя, и когда просто закончил.
    async finished(session: {
      label: string;
      project: string;
      chat?: string;
      question?: Question;
      terminal?: boolean;
      reply?: string;
      waiting?: boolean;
    }) {
      const { question } = session;
      const reply = session.reply?.trim() ?? "";
      const options = question?.options ?? [];
      const listed = options.filter((option) => !question!.text.includes("• " + option));
      const bullets = listed.length ? listed.map((option) => "- " + option).join("\n") : "";
      // Вопрос обычным текстом уже есть в ответе, второй раз его не повторяем.
      const extraQuestion = question && !reply.includes(question.text.slice(-200)) ? question.text : "";
      const head = question || session.waiting ? `❓ ${session.label}: ждёт ответа` : `✅ ${session.label}: закончил`;
      const text = [head, reply, extraQuestion, bullets].filter(Boolean).join("\n\n");
      const rows = options.map((option, index) => [[option, "pick:" + index] as [string, string]]);
      if (session.terminal && session.chat) {
        terminalCwd.set(session.chat, session.project);
        rows.push([[DESK, "desk:s:" + session.chat]]);
      }
      const messages = await post(text, rows.length ? { reply_markup: keyboard(rows) } : {});
      const about: ChatNote = {
        project: session.project,
        chat: session.label,
        options,
        ...(question ? { question: question.text } : {}),
        ...(session.chat ? { chatId: session.chat } : {}),
      };
      // Длинный ответ идёт несколькими сообщениями: ответить можно на любое.
      for (const message of messages) byNote.set(message.message_id, about);
    },
  };
}

// Бесконечный опрос Telegram. Всё, что накопилось, пока компьютер был выключен,
// выбрасывается: иначе старое «выключить» сработало бы после включения.
export async function poll(
  api: Api,
  handle: (update: any) => Promise<unknown>,
  signal: AbortSignal,
  now: () => number = Date.now,
  health?: { ok: () => void; fail: (error: string) => void },
) {
  let offset: number | null = null;
  const pause = () => new Promise((done) => setTimeout(done, 5000));
  // Один запрос длится меньше минуты. Больший перерыв значит, что компьютер спал.
  let seen = now();
  const slept = () => {
    const gap = now() - seen;
    seen = now();
    return gap > 120_000;
  };
  while (!signal.aborted) {
    try {
      if (slept()) offset = null;
      if (offset === null) {
        const [last] = await api("getUpdates", { offset: -1, timeout: 0 }, signal);
        offset = last ? last.update_id + 1 : 0;
        health?.ok();
      }
      const updates = await api("getUpdates", { offset, timeout: 30 }, signal);
      health?.ok();
      // Проснулись посреди запроса: накопившееся за сон не выполняем.
      if (slept()) {
        offset = null;
        continue;
      }
      for (const incoming of updates) {
        offset = incoming.update_id + 1;
        await handle(incoming);
      }
      seen = now(); // долгая обработка (голосовое) не считается сном
    } catch (error) {
      if (signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      console.error(reason);
      health?.fail(reason);
      await pause();
    }
  }
}

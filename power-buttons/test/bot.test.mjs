// Бот проверяется без Telegram, Paseo и настоящих команд: вместо них «заглушки».
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { batteryLine, createBatteryWatch, parsePower } from "../server/machine.ts";
import { createProject, listProjects } from "../server/projects.ts";
import { lastMessages, listDesktopChats } from "../server/desktop.ts";
import { safeName } from "../server/files.ts";
import { intentOf, isLimit, limitNotice } from "../server/text.ts";
import { boardText, createBoard } from "../server/board.ts";
import { createBot, poll } from "../server/bot.ts";
import { findQuestion } from "../server/question.ts";
import { createFinishTracker, finishedClaude, finishedCodex } from "../server/sessions.ts";

const sent = [];
const project = join(mkdtempSync(join(tmpdir(), "bot-")), "Racing");
mkdirSync(project);
let heard = "";
const root = mkdtempSync(join(tmpdir(), "root-"));
const calls = [];
const power = [];
const api = async (method, body) => {
  if (method === "sendMessage") sent.push(body);
  return { message_id: sent.length };
};
const cli = async (args) => {
  calls.push(args);
  if (args[0] === "run") return { agentId: "agent-1234-5678" };
  if (args[0] === "ls") return [{ id: "agent-1234-5678", name: "Гонки", provider: "claude/x", cwd: project, status: agentStatus }];
  if (args[0] === "logs")
    return { items: [{ type: "user_message", text: "q" }, { type: "assistant_message", text: "Ответ" }] };
  return {};
};
let pcWorks = false;
let agentStatus = "idle";
let terminal;
const closed = [];
const opened = [];
const state = { current: null, draft: null, notify: true, openOnPc: false };
let inBackground = false;
const kept = [];
const dropped = [];
const bot = createBot({
  api, cli, state, save: () => {}, owner: () => "7",
  projects: () => [project], pinned: [project],
  createProject: (name) => createProject(root, name), outbox: join(root, "outbox"),
  desktopChats: () => [{ id: "cli-1", title: "Обзор задач", project, active: 1 }],
  desktopHistory: () => [{ who: "Claude", text: "Что дальше?" }], desktopWorking: () => pcWorks, busy: () => [], machine: async () => "🔋 Батарея 20%",
  claudeSession: (id) => (id === "agent-1234-5678" ? { session: "cli-1", cwd: project } : undefined),
  terminalChat: () => terminal, closeTerminal: (pid) => closed.push(pid),
  openDesktop: async (session) => void opened.push(session),
  backgroundRunning: () => inBackground, keepBackground: (chat) => kept.push(chat), dropBackground: (chat) => dropped.push(chat),
  download: async () => Buffer.from("x"), transcribe: async () => heard,
  power: async (action) => (power.push(action), "сделано"), arm: () => {}, disarm: () => {},
});
const say = (text, id = 7, type = "private", extra = {}) =>
  bot.handle({ message: { text, from: { id }, chat: { type }, ...extra } });
const press = (data, id = 7) =>
  bot.handle({ callback_query: { id: "c", data, from: { id }, message: { chat: { type: "private" } } } });

// Чужие и группы не проходят: ни ответа, ни команд.
await say("сделай", 8);
await press("p:shutdown", 8);
await say("/power", 7, "group");
assert.deepEqual([sent.length, calls.length, power.length], [0, 0, 0]);

// Новый чат: агент -> проект -> задача. Текст с дефиса не станет параметром команды.
await press("new:claude");
await press("dir:claude:0");
assert.match(sent.at(-1).text, /Какую модель/);
await press("use-model:claude:claude-sonnet-5-6");
assert.match(sent.at(-1).text, /claude-sonnet-5-6[\s\S]*Напиши задачу/);
assert.equal(state.models.claude.model, "claude-sonnet-5-6");
await say("--help me");
assert.deepEqual(calls.at(-1).slice(-2), ["--", "--help me"]);
assert.match(sent.at(-1).text, /Начал: Racing/);
await say("ещё", 7, "private", { reply_to_message: { message_id: sent.length } });
const lastSend = () => calls.findLast((args) => args[0] === "send");
assert.equal(lastSend()[1], "agent-1234-5678");
assert.equal(lastSend().at(-1), "--prompt=ещё");

// Ответ агента приходит с проектом и названием чата.
await bot.turnEnded({ id: "agent-1234-5678", title: "Гонки", cwd: "E:\\p\\Racing", provider: "claude" }, { kind: "completed" });
assert.equal(sent.at(-1).text, "✅ Racing · Гонки (Claude)\n\nОтвет");

// Выключение просит подтверждение.
await press("ask:shutdown");
assert.equal(power.length, 0);
await press("p:shutdown");
assert.deepEqual(power, ["shutdown"]);

// Старые сообщения после перезапуска выбрасываются.
const stop = new AbortController();
const handled = [];
let round = 0;
await poll(async (method, body) => {
  round += 1;
  if (round === 1) return [{ update_id: 10 }];
  assert.equal(body.offset, 11);
  stop.abort();
  return [];
}, async (update) => handled.push(update), stop.signal);
assert.equal(handled.length, 0);

// О чатах на ПК: каждый конец ответа один раз, даже короткий и во время перезапуска.
const sessions = mkdtempSync(join(tmpdir(), "sessions-"));
const chat = (file, data) => writeFileSync(join(sessions, file + ".json"),
  JSON.stringify({ pid: 1, cwd: project, name: file, entrypoint: "claude-desktop", startedAt: 1000, ...data }));
const finishes = (tracker) => tracker(finishedClaude(sessions, () => true)).map((entry) => entry.label);
chat("short", { status: "idle", statusUpdatedAt: 114_000 });
chat("old", { status: "idle", statusUpdatedAt: 90_000 });
chat("works", { status: "busy", statusUpdatedAt: 120_000 });
chat("paseo", { status: "idle", statusUpdatedAt: 120_000, entrypoint: "sdk-ts" });
chat("opened", { status: "idle", statusUpdatedAt: 121_000, startedAt: 120_000 });
const tracker = createFinishTracker(100_000);
assert.deepEqual(finishes(tracker), ["Racing · short (Claude)"]);
assert.deepEqual(finishes(tracker), []);
chat("short", { status: "idle", statusUpdatedAt: 130_000 }); // ответил ещё раз между проверками
chat("works", { status: "waiting", statusUpdatedAt: 125_000 });
assert.deepEqual(finishes(tracker).sort(), ["Racing · short (Claude)", "Racing · works (Claude)"]);

// Вопрос чата: варианты, разрешение, итоговая карточка и вопрос обычным текстом.
const talk = (...rows) => rows.map(([type, content], index) => JSON.stringify({
  type, timestamp: new Date(200_000 + index * 1000).toISOString(), message: { content } })).join("\n");
const tool = (id, name, input) => ["assistant", [{ type: "tool_use", id, name, input }]];
const result = (id) => ["user", [{ type: "tool_result", tool_use_id: id }]];
const colors = { questions: [{ question: "Какой цвет?", options: [{ label: "Синий", description: "как меню" }, { label: "Красный" }] }] };
const asked = findQuestion(talk(["user", "Сделай"], tool("1", "AskUserQuestion", colors)));
assert.equal(asked.text, "Какой цвет?\n• Синий: как меню\n• Красный");
assert.deepEqual([asked.options, asked.at, asked.blocking], [["Синий", "Красный"], 201_000, true]);
assert.equal(findQuestion(talk(["user", "Сделай"], tool("1", "AskUserQuestion", colors), result("1"))), undefined);
const bash = talk(["user", "Сделай"], tool("1", "Bash", { command: "npm i" }));
assert.equal(findQuestion(bash), undefined); // команда просто работает
assert.match(findQuestion(bash, true).text, /разрешение[\s\S]*npm i/);
const wrap = tool("2", "mcp__ccd_turn__wrap_up", { recap: "Готово.", ask: "Запушить?", actions: [{ label: "Да" }, { action: "commit" }] });
const ended = talk(["user", "Сделай"], wrap, result("2"), ["assistant", [{ type: "text", text: "Всё сделал." }]]);
assert.deepEqual([findQuestion(ended).text, findQuestion(ended).options], ["Готово.\n\nЗапушить?", ["Да", "Закоммитить"]]);
assert.equal(findQuestion(ended + "\n" + talk(["user", "Да"], ["assistant", [{ type: "text", text: "Запушил." }]])), undefined);
assert.match(findQuestion(talk(["assistant", [{ type: "text", text: "Нашёл ошибку.\n\nИсправлять?" }]])).text, /ошибку[\s\S]*Исправлять/);

// Чат стоит на вопросе, хотя числится работающим: сообщаем один раз, потом о завершении.
chat("works", { status: "busy", statusUpdatedAt: 190_000 });
const withAsk = () => tracker(finishedClaude(sessions, () => true, () => asked)).map((entry) => entry.question?.text);
assert.deepEqual(withAsk(), [asked.text]);
assert.deepEqual(withAsk(), []);
await bot.finished({ label: "Racing · Меню (Claude)", project, chat: "cli-1", question: asked });
assert.match(sent.at(-1).text, /ждёт ответа[\s\S]*Синий: как меню/);
assert.equal(sent.at(-1).reply_markup.inline_keyboard[1][0].text, "Красный");
await bot.handle({ callback_query: { id: "c", data: "pick:1", from: { id: 7 }, message: { message_id: sent.length, chat: { type: "private" } } } });
// Ответ сразу запускает копию, и в ней есть сам вопрос. Второй ответ уходит в ту же копию.
const runs = () => calls.filter((args) => args[0] === "run");
assert.match(sent.at(-1).text, /Начал: Racing · Копия: Обзор задач/);
assert.match(runs().at(-1).at(-1), /Что дальше\?[\s\S]*Какой цвет\?[\s\S]*Красный$/);
const started = runs().length;
const questionId = sent.length - 1;
await say("Лучше синий", 7, "private", { reply_to_message: { message_id: questionId } });
assert.equal(runs().length, started);
assert.equal(lastSend().at(-1), "--prompt=Лучше синий");
// Чат на ПК уже сам продолжил: вторую работу не запускаем.
pcWorks = true;
await bot.finished({ label: "Y", project, chat: "cli-1", question: asked });
await say("Синий", 7, "private", { reply_to_message: { message_id: sent.length } });
assert.equal(runs().length, started);
assert.match(sent.at(-1).text, /уже работает/);
pcWorks = false;
assert.match(readFileSync(join(project, ".telegram-files", "journal.md"), "utf8"), /Красный/);
await bot.finished({ label: "X", project });
assert.equal(sent.at(-1).text, "✅ X: закончил");

const codexLogs = mkdtempSync(join(tmpdir(), "codex-"));
const codexLog = (file, originator, types) => writeFileSync(join(codexLogs, file + ".jsonl"), [
  JSON.stringify({ timestamp: "2026-12-25T10:00:00Z", type: "session_meta", payload: { id: file, cwd: project, originator } }),
  ...types.map((type) => JSON.stringify({ timestamp: "2026-12-25T10:00:05Z", type: "event_msg", payload: { type } })),
].join("\n"));
codexLog("app", "Codex Desktop", ["task_started", "task_complete"]);
codexLog("busy", "Codex Desktop", ["task_started", "task_complete", "task_started"]);
codexLog("helper", "codex_exec", ["task_started", "task_complete"]);
writeFileSync(join(codexLogs, "index"), JSON.stringify({ id: "app", thread_name: "Дрифт" }));
const codexDone = finishedCodex(codexLogs, join(codexLogs, "index"), 0);
// Ответ приходит и тогда, когда следом уже начался новый ход; помощники codex exec молчат.
const at = Date.parse("2026-12-25T10:00:05Z");
assert.deepEqual(codexDone.map((entry) => [entry.label, entry.at]).sort(), [["Racing · Дрифт (Codex)", at], ["Racing · чат без названия (Codex)", at]]);

// Модель по умолчанию: Sonnet 5.6, medium, с вопросами о разрешении.
const run = calls.find((args) => args[0] === "run").join(" ");
assert.match(run, /--model claude-sonnet-5-6 --thinking medium --mode default/);
await press("model:claude:claude-opus-5-5");
await press("effort:claude:high");
assert.deepEqual(state.models.claude, { model: "claude-opus-5-5", thinking: "high", mode: "default" });

// Слова про питание не уходят агенту и не тратят лимит.
const before = calls.length;
await say("Состояние компа");
assert.match(sent.at(-1).text, /Батарея 20%/);
await say("выключи компьютер");
assert.match(sent.at(-1).text, /Точно выключение/);
assert.equal(calls.length, before);
assert.equal(intentOf("Выключи музыку в игре"), null);

// Голосовое распознаётся и выполняется так же.
state.current = "agent-1234-5678";
heard = "Выключи компьютер.";
await say(undefined, 7, "private", { voice: { file_id: "v", file_size: 10 } });
assert.match(sent.at(-1).text, /Точно выключение/);

// Фото без подписи ждёт задачу, потом уходит вместе с ней.
await say(undefined, 7, "private", { photo: [{ file_id: "p", file_size: 10 }] });
assert.equal(state.files.length, 1);
assert.ok(existsSync(state.files[0].path));
await say("что тут?");
assert.equal(lastSend()[lastSend().indexOf("--image") + 1].endsWith("photo.jpg"), true);
assert.equal(state.files.length, 0);
assert.ok(!safeName("..\\..\\evil.exe").includes(".."));

// Разрешение: видно команду, кнопки влезают в 64 байта.
await bot.permission({ id: "agent-1234-5678", title: "Гонки", cwd: project, provider: "claude" },
  { id: "permission-635d8f9b-09e5-4aa7-9cb4-da8e26416e2a", name: "Bash", input: { command: "mkdir x" } });
assert.match(sent.at(-1).text, /mkdir x/);
const buttons = sent.at(-1).reply_markup.inline_keyboard[0];
assert.ok(buttons.every((item) => Buffer.byteLength(item.callback_data) <= 64));
assert.ok(buttons[0].callback_data.endsWith("da8e26416e2a"));

// Лимит и батарея.
const limit = "You've hit your usage limit. Upgrade or try again at Dec 27th, 2026 7:40 AM.";
assert.ok(isLimit(limit));
assert.match(limitNotice(limit), /Вернётся: Dec 27th, 2026 7:40 AM/);
const reading = parsePower('{"percent":20,"status":1,"minutes":78,"cpu":12}');
assert.match(batteryLine(reading), /20%, без зарядки, примерно 1 ч 18 мин/);
const watch = createBatteryWatch();
assert.match(watch(reading), /Заряд 20%/);
assert.equal(watch(reading), "");
assert.match(watch({ ...reading, battery: 9 }), /Заряд 9%/);
assert.equal(watch({ ...reading, battery: 9 }), "");
// Новая папка: спрашиваем имя, создаём, пути наружу не принимаем.
await press("mkdir:claude");
await say("..\\evil");
assert.match(sent.at(-1).text, /нельзя/);
await say("Моя игра");
assert.ok(existsSync(join(root, "Моя игра")));
assert.equal(state.draft.cwd, join(root, "Моя игра"));
assert.equal(state.naming, null);
assert.equal(listProjects([project], root)[0], project);
// Вопрос от агента на ПК: ответ доходит до него и остаётся в журнале проекта.
await bot.note({ id: "q1", kind: "ask", text: "Какой цвет?", chat: "Меню", project });
assert.match(sent.at(-1).text, /❓ Racing · Меню/);
assert.equal(sent.at(-1).reply_markup.force_reply, true);
const callsBefore = calls.length;
await say("Синий", 7, "private", { reply_to_message: { message_id: sent.length } });
assert.equal(calls.length, callsBefore);
assert.equal(readFileSync(join(root, "outbox", "q1.answer"), "utf8"), "Синий");
assert.match(readFileSync(join(project, ".telegram-files", "journal.md"), "utf8"), /ответ пользователя из Telegram · Меню\nСиний/);
// Чаты на ПК: список, чтение, ответ в журнал и продолжение копией.
await say("🖥 Чаты на ПК");
assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data, "pc:cli-1");
await press("pc:cli-1");
assert.match(sent.at(-2).text, /Что дальше\?/);
await say("Делай меню", 7, "private", { reply_to_message: { message_id: sent.length } });
assert.match(readFileSync(join(project, ".telegram-files", "journal.md"), "utf8"), /Делай меню/);
await press("copy:cli-1");
await say("Почини кнопку");
const copy = calls.findLast((args) => args[0] === "run");
assert.match(copy.at(-1), /Обзор задач[\s\S]*Что дальше\?[\s\S]*Почини кнопку/);

// Разбор журнала приложения: служебное и инструменты не показываются.
const chatsRoot = mkdtempSync(join(tmpdir(), "desk-"));
writeFileSync(join(chatsRoot, "local_a.json"), JSON.stringify({ cliSessionId: "a", title: "A", cwd: project, isArchived: false }));
writeFileSync(join(chatsRoot, "local_b.json"), JSON.stringify({ cliSessionId: "b", title: "B", cwd: project, isArchived: true }));
assert.deepEqual(listDesktopChats([chatsRoot]).map((chat) => chat.title), ["A"]);
const row = (type, content, extra = {}) => JSON.stringify({ type, message: { content }, ...extra });
writeFileSync(join(chatsRoot, "a.jsonl"), [
  row("user", "<system-reminder>тайное</system-reminder>Привет"),
  row("assistant", [{ type: "tool_use", name: "Bash" }]),
  row("user", [{ type: "tool_result", content: "вывод" }]),
  row("assistant", [{ type: "text", text: "Здравствуй" }]),
  row("assistant", [{ type: "text", text: "служебное" }], { isSidechain: true }),
].join("\n"));
assert.deepEqual(lastMessages(join(chatsRoot, "a.jsonl"), 5), [{ who: "ты", text: "Привет" }, { who: "Claude", text: "Здравствуй" }]);
// Закреплённый список: одно сообщение, правится только при изменениях, удалённое создаётся заново.
const boardCalls = [];
let saved;
let gone = false;
const board = createBoard({
  api: async (method, body) => {
    boardCalls.push(method);
    if (gone && method === "editMessageText") throw new Error("Telegram: Bad Request: message to edit not found");
    return { message_id: 50 };
  },
  owner: () => "7", load: () => saved, save: (next) => (saved = next),
});
await board(() => []);
await board(() => []);
assert.deepEqual(boardCalls.splice(0), ["sendRichMessage", "pinChatMessage"]);
await board(() => [{ label: "Racing · Меню (claude)", since: 0 }]);
assert.deepEqual(boardCalls.splice(0), ["editMessageText"]);
gone = true;
await board(() => []);
assert.deepEqual(boardCalls, ["editMessageText", "sendRichMessage", "pinChatMessage"]);
assert.match(boardText([{ label: "A", since: 0, asks: true }]), /ждёт ответа/);
// «Открыть на ПК»: работающий чат ждёт конца, потом архив и открытие в приложении.
const agent = { id: "agent-1234-5678", title: "Гонки", cwd: project, provider: "claude" };
agentStatus = "running";
await press("desk:agent-1234-5678");
assert.equal(sent.at(-1).reply_markup.inline_keyboard.length, 2);
await press("deskwait:agent-1234-5678");
assert.deepEqual(state.openLater, [agent.id]); // записано в настройки, перезагрузку переживёт
assert.equal(opened.length, 0);
agentStatus = "idle";
state.current = agent.id;
await bot.turnEnded(agent, { kind: "completed" });
assert.deepEqual(opened, ["cli-1"]);
assert.ok(calls.some((args) => args[0] === "archive" && args[1] === agent.id));
assert.equal(state.current, null);
assert.match(sent.at(-2).text, /Ответ/);
// Ответ на старое сообщение не будит чат Paseo, а идёт в копию.
const sends = calls.filter((args) => args[0] === "send").length;
state.current = agent.id;
await say("дальше");
assert.equal(calls.filter((args) => args[0] === "send").length, sends);
assert.match(sent.at(-1).text, /Копия: Обзор задач/);
// Чат из терминала: сначала спрашиваем, потом закрываем и открываем.
terminal = { pid: 42, busy: false, cwd: project };
await bot.finished({ label: "T", project, chat: "term-1", terminal: true });
assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data, "desk:s:term-1");
await press("desk:s:term-1");
assert.deepEqual([closed.length, opened.length], [0, 1]);
await press("deskstop:s:term-1");
assert.deepEqual([closed, opened.at(-1)], [[42], "term-1"]);
// Настройка «открывать на ПК»: по умолчанию включена, переключается кнопкой.
delete state.openOnPc;
await say("⚙️ Настройки");
assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].text, "✅ Открывать чаты на ПК");
await press("set:open");
assert.equal(state.openOnPc, false);
await press("set:open");
assert.equal(state.openOnPc, true);

// Ответивший чат из бота открывается сам, кроме случая с задачей в фоне.
terminal = undefined;
state.moved = {};
state.mine = [agent.id];
state.current = agent.id;
let openedBefore = opened.length;
inBackground = true;
await bot.turnEnded(agent, { kind: "completed" });
assert.equal(opened.length, openedBefore);
inBackground = false;
await bot.turnEnded(agent, { kind: "canceled" });
assert.equal(opened.length, openedBefore);
await bot.turnEnded(agent, { kind: "completed" });
assert.equal(opened.length, openedBefore + 1);
assert.equal(state.current, agent.id); // писать с телефона можно дальше
assert.equal(sent.at(-2).reply_markup, undefined);

// Чат, который из бота не трогали, остаётся в Paseo.
state.mine = [];
openedBefore = opened.length;
await bot.turnEnded(agent, { kind: "completed" });
assert.equal(opened.length, openedBefore);

// Долгая задача в фоне: вопрос с двумя кнопками.
await bot.askBackground({ chat: "chat-9", label: "Racing · Замер (Claude)", since: 0 }, 31, "shutdown");
assert.match(sent.at(-1).text, /31 мин[\s\S]*выключение/);
assert.deepEqual(sent.at(-1).reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["bg:keep:chat-9", "bg:drop:chat-9"]);
await press("bg:keep:chat-9");
await press("bg:drop:chat-9");
assert.deepEqual([kept, dropped], [["chat-9"], ["chat-9"]]);

// Файл от агента: уходит документом, ответ на него попадает в тот же чат, ключи не уходят.
{
  const { takeNotes } = await import("../server/outbox.ts");
  const forms = [];
  const box = join(root, "files-outbox");
  const asked = [];
  const filesBot = createBot({
    api: async (method, body) => (body instanceof FormData && forms.push({ method, body }), { message_id: 900 + forms.length }),
    cli: async (args) => (asked.push(args), args[0] === "ls" ? [{ id: "a-1", name: "Сборка", provider: "claude/x", cwd: project, status: "idle" }] : {}),
    owner: () => "7", state: { current: null, draft: null, notify: true }, save: () => {}, outbox: box,
  });
  const apk = join(project, "игра.apk");
  writeFileSync(apk, "данные");
  writeFileSync(join(project, ".env.test"), "KEY=1");
  const paths = [apk, join(project, ".env.test"), join(project, "нет.zip"), project];
  await filesBot.files({ id: "f1", kind: "file", text: "Готово", chat: "x", project, files: paths, agent: "a-1" });
  assert.deepEqual(forms.map((form) => form.method), ["sendDocument"]);
  const { body } = forms[0];
  assert.equal(body.get("chat_id"), "7");
  assert.equal(body.get("document").name, "игра.apk");
  assert.equal(await body.get("document").text(), "данные");
  assert.equal(body.get("caption"), "📎 Racing · Сборка (Claude)\n\nГотово");
  const outcome = JSON.parse(readFileSync(join(box, "f1.answer"), "utf8"));
  assert.deepEqual(outcome.done, [apk]);
  assert.match(outcome.failed.join("\n"), /ключами[\s\S]*файла нет[\s\S]*это папка/);
  await filesBot.handle({ message: { text: "спасибо", from: { id: 7 }, chat: { type: "private" }, reply_to_message: { message_id: 901 } } });
  assert.equal(asked.find((args) => args[0] === "send")[1], "a-1");
  assert.deepEqual(takeNotes(box), []);
}
console.log("OK: бот проверен");

// Таблицы и переносы строк.
const { keepLines, needsRich, sendRich, split } = await import("../server/rich.ts");
assert.equal(needsRich("| a | b |\n|--|--|\n| 1 | 2 |"), true);
assert.equal(needsRich("Просто ответ."), false);
assert.equal(keepLines("раз\nдва\n\n| a |\n|--|"), "раз\\\nдва\n\n| a |\n|--|");
assert.ok(split("а".repeat(50) + "\n\n" + "б".repeat(50), 60).every((part) => part.length <= 60));
const tried = [];
await sendRich(async (method) => {
  tried.push(method);
  if (method === "sendRichMessage") throw new Error("Telegram: Bad Request");
  return { message_id: 1 };
}, "7", "**жирный** ответ");
assert.deepEqual(tried, ["sendRichMessage", "sendMessage"]);
const { makeLabel, codexQuestion } = await import("../server/sessions.ts");
assert.equal(makeLabel("C:\\x\\scratch-1", "Чат", "Claude"), "без папки · Чат (Claude)");
const ask = JSON.stringify({ timestamp: "2026-12-26T00:00:00Z", payload: { type: "function_call", name: "request_user_input", call_id: "c1", arguments: JSON.stringify({ questions: [{ question: "Красный?", options: [{ label: "Да" }] }] }) } });
assert.match(codexQuestion(ask).text, /Красный/);
assert.equal(codexQuestion(ask + "\n" + JSON.stringify({ payload: { type: "function_call_output", call_id: "c1" } })), undefined);
console.log("OK: таблицы и вопросы");

// Подключён только Codex: меню показывает только его, кнопки агентов нет.
{
  const out = [];
  const solo = createBot({
    api: async (method, body) => (out.push(body), { message_id: out.length }),
    owner: () => "7",
    state: { current: null, draft: null, notify: true },
    save: () => {},
    agents: () => ["codex"],
  });
  const message = (text) => solo.handle({ message: { chat: { type: "private" }, from: { id: 7 }, message_id: 1, text } });
  const buttons = () => out.at(-1).reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
  await message("/new");
  assert.deepEqual(buttons(), ["new:codex"]);
  await message("/model");
  assert.ok(buttons().every((data) => data.includes(":codex:")));
  await message("/start");
  assert.ok(!JSON.stringify(out.at(-1)).includes("Агенты"));
  console.log("OK: агенты");
}

// Снова на связи: только после перерыва, не при перезагрузке плагина.
{
  const { createAlive } = await import("../server/alive.ts");
  const told = [];
  const beat = createAlive(join(mkdtempSync(join(tmpdir(), "alive-")), "alive"), (text) => told.push(text));
  beat(1_000_000);
  beat(1_030_000);
  assert.equal(told.length, 0);
  beat(2_000_000);
  assert.equal(told.length, 1);
}
// Присланное за время сна не выполняется.
{
  let time = 0;
  let calls = 0;
  const handled = [];
  const stop = new AbortController();
  await poll(async (method, body) => {
    calls++;
    if (body.offset === -1) return [{ update_id: calls }];
    if (calls === 2) return (time += 3_600_000), [{ update_id: 100 }]; // спали посреди запроса
    stop.abort();
    return [{ update_id: 200 }];
  }, async (update) => handled.push(update.update_id), stop.signal, () => time);
  assert.deepEqual(handled, [200]);
  console.log("OK: сон и возвращение");
}

// Блоки кода уходят отдельными сообщениями с копированием, кнопки — под последним.
{
  const { sendRich } = await import("../server/rich.ts");
  const out = [];
  await sendRich(async (method, body) => (out.push({ method, ...body }), { message_id: out.length }), "7",
    "Вот текст:\n\n```powershell\nGet-Date\n```\nГотово.", { reply_markup: { x: 1 } });
  assert.deepEqual(out.map((body) => body.text), ["Вот текст:", "Get-Date", "Готово."]);
  assert.deepEqual(out[1].entities, [{ type: "pre", offset: 0, length: 8, language: "powershell" }]);
  assert.deepEqual(out.map((body) => Boolean(body.reply_markup)), [false, false, true]);
  console.log("OK: блоки для копирования");
}

// Установщик видит, на связи ли бот, и дошло ли нажатие кнопки.
{
  const { createHealth } = await import("../server/health.ts");
  const file = join(mkdtempSync(join(tmpdir(), "health-")), "health.json");
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const health = createHealth(file, () => 5);
  assert.deepEqual(read(), { startedAt: 5, polledAt: 0, confirmedAt: 0, error: "" });
  const stop = new AbortController();
  await poll(async () => (stop.abort(), []), async () => {}, stop.signal, Date.now, health);
  assert.equal(read().polledAt, 5);
  health.fail("Telegram: Conflict");
  assert.equal(read().error, "Telegram: Conflict");
  const checked = createBot({ api, cli, owner: () => "7", state: {}, save: () => {}, confirmed: health.confirm });
  const tap = (id) => checked.handle({ callback_query: { id: "c", data: "check", from: { id }, message: { chat: { type: "private" } } } });
  await tap(8);
  assert.equal(read().confirmedAt, 0);
  await tap(7);
  assert.equal(read().confirmedAt, 5);
  console.log("OK: проверка связи");
}

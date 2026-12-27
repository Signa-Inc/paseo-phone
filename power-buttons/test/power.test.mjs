// Проверка без настоящего сна и выключения: вместо Windows стоят «заглушки».
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_LIMIT_MS, createBackground } from "../server/background.ts";
import { createPower } from "../server/power.ts";
import { readSetting } from "../server/telegram.ts";
import { busyClaude, busyCodex } from "../server/sessions.ts";
import { ASK_MS, createWatcher, QUIET_MS, survives, WARNING_MS } from "../server/watcher.ts";

// 1. Кнопки «сейчас».
const calls = [];
const power = createPower(async (file, args) => void calls.push([file, ...args].join(" ")));
await power("shutdown");
await power("hibernate");
await power("cancel"); // отменяет и отложенную гибернацию
await new Promise((done) => setTimeout(done, 5500));
assert.deepEqual(calls, ["shutdown.exe /s /t 60", "shutdown.exe /a"]);

// 2. Кто занят.
const claude = mkdtempSync(join(tmpdir(), "claude-"));
for (const [pid, status] of [[1, "busy"], [2, "idle"], [3, "waiting"], [4, "busy"]])
  writeFileSync(join(claude, pid + ".json"), JSON.stringify({ pid, status, name: "s" + pid }));
assert.deepEqual(busyClaude(claude, (pid) => pid !== 4).map((s) => s.label), ["без проекта · s1 (Claude)"]);

const codex = mkdtempSync(join(tmpdir(), "codex-"));
mkdirSync(join(codex, "2026"));
const line = (type) => JSON.stringify({ type: "event_msg", payload: { type } }) + "\n";
writeFileSync(join(codex, "2026", "working.jsonl"), line("task_started"));
writeFileSync(join(codex, "2026", "done.jsonl"), line("task_started") + line("task_complete"));
writeFileSync(join(codex, "2026", "old.jsonl"), line("task_started"));
utimesSync(join(codex, "2026", "old.jsonl"), new Date(0), new Date(0));
writeFileSync(join(codex, "2026", "working.jsonl"),
  JSON.stringify({ type: "session_meta", payload: { id: "abc", cwd: "E:\\Games\\Racing", originator: "codex_exec" } }) + "\n" + line("task_started"));
writeFileSync(join(codex, "index"), JSON.stringify({ id: "abc", thread_name: "Дрифт" }) + "\n");
const found = busyCodex(join(codex, "2026"), join(codex, "index"));
assert.deepEqual(found.map((s) => s.label), ["Racing · Дрифт (Codex)"]);

// Ответил, но запустил что-то в фоне: занят, пока не придёт отметка о завершении.
const journal = join(codex, "chat.jsonl");
const started = (at) => JSON.stringify({ timestamp: new Date(at).toISOString(), toolUseResult: { backgroundTaskId: "b1" } }) + "\n";
writeFileSync(journal, started(5000));
let clockTime = 6000;
const pending = createBackground(() => journal, () => clockTime);
assert.equal(pending("chat", 0), 5000);
assert.equal(pending("chat", 5001), 0); // запущено прошлым процессом чата
clockTime = 5000 + BACKGROUND_LIMIT_MS;
assert.equal(pending("chat", 0), 0); // слишком долго
clockTime = 6000;
pending.keep("chat"); // «ещё актуально»: отсчёт заново
assert.equal(pending("chat", 0), 6000);
const idleOnly = (pid) => pid === 2;
assert.deepEqual(busyClaude(claude, idleOnly, () => 7).map((s) => [s.label, s.background]), [["без проекта · s2 (Claude)", 7]]);
assert.deepEqual(busyClaude(claude, idleOnly, () => 0), []);
const finishedNote = JSON.stringify({ type: "queue-operation", content: "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>" }) + "\n";
appendFileSync(journal, finishedNote.slice(0, 20));
assert.equal(pending("chat", 0), 6000); // строка ещё не дописана
appendFileSync(journal, finishedNote.slice(20));
assert.equal(pending("chat", 0), 0);
appendFileSync(journal, started(5500));
assert.equal(pending("chat", 0), 5500);
pending.drop("chat"); // «не актуально»
assert.equal(pending("chat", 0), 0);

// 3. Ожидание: занято -> не трогаем; тихо и человек не у ПК -> предупреждаем, через минуту выполняем.
let time = 0;
let working = ["Claude: s1"];
let idle = 0;
const done = [];
const messages = [];
const watcher = createWatcher({
  busy: () => working,
  idleMs: async () => idle,
  run: async (action) => void done.push(action),
  notify: async (text) => void messages.push(text),
  now: () => time,
});
watcher.arm("sleep");
time += QUIET_MS * 2; await watcher.check();
working = []; await watcher.check();
time += QUIET_MS; await watcher.check(); // человек ещё печатает
assert.equal(messages.length, 0);
idle = QUIET_MS; await watcher.check(); // предупреждение
assert.deepEqual([messages.length, done.length], [1, 0]);
working = ["Codex: x"]; await watcher.check(); // появилась работа: отсчёт сброшен
working = []; time += WARNING_MS; await watcher.check();
assert.deepEqual(done, []);
time += QUIET_MS; await watcher.check();
time += WARNING_MS; await watcher.check();
await watcher.check(); // второй раз не срабатывает
assert.deepEqual(done, ["sleep"]);

// 4. Таймер не смотрит на сессии, отмена работает, «уведомить» ничего не выключает.
working = ["Claude: s1"];
watcher.arm("shutdown", 30);
time += 29 * 60_000; await watcher.check();
assert.equal(watcher.state().minutesLeft, 1);
time += 60_000; await watcher.check();
watcher.disarm(); // отменили во время предупредительной минуты
time += WARNING_MS; await watcher.check();
assert.deepEqual(done, ["sleep"]);
working = []; idle = 0;
watcher.arm("notify"); await watcher.check();
time += QUIET_MS; await watcher.check();
assert.match(messages.at(-1), /закончили/);
assert.deepEqual(done, ["sleep"]);

// 5. Чтение настроек Telegram из файла ключей.
assert.equal(readSetting("A=1\r\nPASEO_BOT= abc \r\n", "PASEO_BOT"), "abc");
assert.equal(readSetting("A=1", "PASEO_BOT"), "");
console.log("OK: все проверки прошли");

// Последнее слово перед сном приходит раньше самого сна, отмена его снимает.
{
  const { mock } = await import("node:test");
  const { createPower } = await import("../server/power.ts");
  const order = [];
  const power = createPower(async (file) => order.push(file), async (text) => order.push(text));
  const flush = async () => { for (let i = 0; i < 10; i++) await null; };
  mock.timers.enable({ apis: ["setTimeout"] });
  await power("hibernate");
  mock.timers.tick(5000);
  await flush();
  assert.deepEqual(order.splice(0), ["💤 Ухожу в гибернацию.", "shutdown.exe"]);
  await power("shutdown");
  await power("cancel");
  mock.timers.tick(60_000);
  await flush();
  assert.ok(!order.some((entry) => entry.startsWith("⏻")));
  mock.timers.reset();
  console.log("OK: сообщения перед сном");
}

// Задача в фоне дольше получаса: один вопрос, после «да» следующий ещё через полчаса.
{
  let at = ASK_MS - 1;
  let task = { chat: "c", label: "L", since: 0 };
  const questions = [];
  const watcher = createWatcher({
    busy: () => ["L"], idleMs: async () => 0, run: async () => {}, notify: async () => {},
    background: () => [task], ask: async (_, minutes) => questions.push(minutes), now: () => at,
  });
  watcher.arm("shutdown");
  await watcher.check();
  assert.deepEqual(questions, []);
  at = ASK_MS;
  await watcher.check();
  await watcher.check();
  assert.deepEqual(questions, [30]);
  task = { ...task, since: at };
  await watcher.check();
  at += ASK_MS;
  await watcher.check();
  assert.deepEqual(questions, [30, 30]);
  watcher.disarm();
  console.log("OK: вопрос о долгой задаче проверен");
}

// План переживает перезагрузку плагина, но не настоящее выключение; отмена и выполнение его стирают.
{
  let saved = null;
  let at = 1000;
  const ran = [];
  const make = () => createWatcher({
    busy: () => [], idleMs: async () => QUIET_MS, run: async (action) => ran.push(action), notify: async () => {},
    remember: (plan) => (saved = plan), now: () => at,
  });
  const first = make();
  first.arm("shutdown");
  first.stop();
  assert.deepEqual(saved, { action: "shutdown", dueAt: null, at: 1000 });
  const second = make();
  second.restore(saved);
  assert.equal(second.state().armed, "shutdown");
  await second.check();
  at += QUIET_MS; await second.check();
  at += WARNING_MS; await second.check();
  assert.deepEqual([ran, saved], [["shutdown"], null]);
  second.arm("sleep", 30);
  second.disarm();
  assert.equal(saved, null);
  const plan = { action: "shutdown", dueAt: null, at: 5000 };
  assert.equal(survives(plan, 9000, 0, 10_000), true);
  assert.equal(survives(plan, 9000, 6000, 10_000), false); // Windows запустилась позже
  assert.equal(survives(plan, 9000, 0, 9000 + 3 * 60_000), false); // долго не работал
  console.log("OK: план переживает перезагрузку");
}

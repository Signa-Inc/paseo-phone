// Написать пользователю в Telegram из Claude Code или Codex.
//   node E:\Programming_Games\paseo-phone\tools\tg.mjs say "Готово: ..." --chat "Название чата"
//   node E:\Programming_Games\paseo-phone\tools\tg.mjs ask "Вопрос?" --chat "Название чата"
// ask ждёт ответ (по умолчанию 9 минут) и печатает его.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const [kind, ...rest] = process.argv.slice(2);
const option = (name, fallback) => {
  const at = rest.indexOf(name);
  return at === -1 ? fallback : rest.splice(at, 2)[1];
};
const chat = option("--chat", "чат без названия");
const minutes = Number(option("--wait", "9"));
const text = rest.join(" ").trim();
if (!["say", "ask"].includes(kind) || !text) {
  console.log('Использование: tg.mjs say|ask "текст" [--chat "название"] [--wait минут]');
  process.exit(2);
}

const directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "outbox");
mkdirSync(directory, { recursive: true });
const id = `${Date.now()}-${process.pid}`;
const request = join(directory, id + ".json");
writeFileSync(request + ".tmp", JSON.stringify({ id, kind, text, chat, project: process.cwd() }));
renameSync(request + ".tmp", request);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
for (let i = 0; i < 20 && existsSync(request); i++) await sleep(1000);
if (existsSync(request)) {
  unlinkSync(request);
  console.log("Бот не запущен (служба Paseo не отвечает). Спроси прямо в чате.");
  process.exit(1);
}
if (kind === "say") {
  console.log(`Отправлено в Telegram (проект ${basename(process.cwd())}).`);
  process.exit(0);
}
const answer = join(directory, id + ".answer");
const deadline = Date.now() + minutes * 60_000;
while (Date.now() < deadline) {
  if (existsSync(answer)) {
    console.log("Ответ пользователя из Telegram: " + readFileSync(answer, "utf8"));
    unlinkSync(answer);
    process.exit(0);
  }
  await sleep(2000);
}
console.log("За это время ответа не было. Позже он появится в .telegram-files/journal.md проекта.");
process.exit(3);

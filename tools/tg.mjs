// Написать пользователю в Telegram из Claude Code или Codex.
//   node E:\Programming_Games\paseo-phone\tools\tg.mjs say "Готово: ..." --chat "Название чата"
//   node E:\Programming_Games\paseo-phone\tools\tg.mjs ask "Вопрос?" --chat "Название чата"
//   node E:\Programming_Games\paseo-phone\tools\tg.mjs file "путь" ["ещё путь"] --text "подпись" --chat "Название чата"
// file отправляет файлы (каждый до 50 МБ) и печатает, дошли ли они.
// ask ждёт ответ (по умолчанию 9 минут) и печатает его.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

const [kind, ...rest] = process.argv.slice(2);
const option = (name, fallback) => {
  const at = rest.indexOf(name);
  return at === -1 ? fallback : rest.splice(at, 2)[1];
};
const chat = option("--chat", "чат без названия");
const minutes = Number(option("--wait", "9"));
const caption = option("--text", "");
const files = kind === "file" ? rest.map((path) => resolve(path)) : [];
const text = kind === "file" ? caption : rest.join(" ").trim();
if (!["say", "ask", "file"].includes(kind) || !(text || files.length) || (kind === "file" && !files.length)) {
  console.log('Использование: tg.mjs say|ask "текст" [--chat "название"] [--wait минут]');
  console.log('               tg.mjs file "путь" ["ещё путь"] [--text "подпись"] [--chat "название"]');
  process.exit(2);
}

const directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "outbox");
mkdirSync(directory, { recursive: true });
const id = `${Date.now()}-${process.pid}`;
const request = join(directory, id + ".json");
writeFileSync(request + ".tmp", JSON.stringify({
  id, kind, text, chat, project: process.cwd(),
  ...(kind === "file" ? { files, agent: process.env.PASEO_AGENT_ID } : {}),
}));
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
    const reply = readFileSync(answer, "utf8");
    unlinkSync(answer);
    if (kind === "file") {
      const { done, failed } = JSON.parse(reply);
      for (const path of done) console.log("Отправлено в Telegram: " + path);
      for (const reason of failed) console.log("Не отправлено: " + reason);
      process.exit(failed.length ? 1 : 0);
    }
    console.log("Ответ пользователя из Telegram: " + reply);
    process.exit(0);
  }
  await sleep(2000);
}
if (kind === "file") {
  console.log("Файл ещё загружается, итог неизвестен. Не отправляй повторно, сначала спроси пользователя.");
  process.exit(3);
}
console.log("За это время ответа не было. Позже он появится в .telegram-files/journal.md проекта.");
process.exit(3);

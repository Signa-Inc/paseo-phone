// Claude ответил и «свободен», но запущенное им в фоне (замер, сборка, помощник) ещё идёт.
// Видно это только по журналу чата: там есть отметки о запуске и о завершении.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { transcriptPath } from "./desktop";

// Дольше не ждём: иначе забытый в фоне сервер навсегда отменил бы выключение.
export const BACKGROUND_LIMIT_MS = 3 * 60 * 60_000;
// Первый раз читаем только конец журнала: он бывает в сотни мегабайт.
const FIRST_READ_BYTES = 64 * 1024 * 1024;

type Journal = { offset: number; rest: Buffer; running: Map<string, number> };

// Одна строка журнала: что-то запустилось в фоне или закончилось.
function note(line: string, running: Map<string, number>) {
  if (!/backgroundTaskId|"taskId"|"task_id"|async_launched|<task-notification>/.test(line)) return;
  let entry: any;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const result = entry.toolUseResult;
  if (result) {
    // Остановили вручную.
    if (result.task_id) running.delete(result.task_id);
    const started =
      result.backgroundTaskId ??
      (result.status === "async_launched" ? (result.agentId ?? result.taskId) : undefined) ??
      // Наблюдатель (Monitor).
      (result.timeoutMs !== undefined ? result.taskId : undefined);
    if (started) running.set(started, Date.parse(entry.timestamp) || 0);
  }
  const text = entry.content ?? entry.message?.content ?? entry.attachment?.prompt;
  if (typeof text !== "string" || !text.startsWith("<task-notification>")) return;
  // Промежуточные сообщения наблюдателя приходят без <status>: он ещё работает.
  const id = text.match(/<task-id>([\w-]+)<\/task-id>/)?.[1];
  if (id && text.includes("<status>")) running.delete(id);
}

function readNew(path: string, journal: Journal) {
  const handle = openSync(path, "r");
  try {
    const size = fstatSync(handle).size;
    // Журнал переписали заново: читаем сначала.
    if (size < journal.offset) Object.assign(journal, { offset: 0, rest: Buffer.alloc(0) });
    if (size === journal.offset) return;
    const from = journal.offset || Math.max(0, size - FIRST_READ_BYTES);
    const buffer = Buffer.alloc(size - from);
    readSync(handle, buffer, 0, buffer.length, from);
    const data = Buffer.concat([journal.rest, buffer]);
    // Последняя строка может быть ещё не дописана: оставляем её до следующего раза.
    const end = data.lastIndexOf(10) + 1;
    for (const line of data.subarray(0, end).toString("utf8").split("\n")) note(line, journal.running);
    journal.offset = size;
    journal.rest = Buffer.from(data.subarray(end));
  } finally {
    closeSync(handle);
  }
}

export function createBackground(find: (chat: string) => string | undefined = transcriptPath, now = Date.now) {
  const journals = new Map<string, Journal>();
  const journalOf = (chat: string) => {
    const path = find(chat);
    return path ? journals.get(path) : undefined;
  };
  // Когда началась самая старая из идущих задач (0: ничего не идёт).
  // since: когда запущен процесс чата. Всё начатое раньше погибло вместе с прошлым процессом.
  const pending = (chat: string, since: number) => {
    const path = find(chat);
    if (!path) return 0;
    let journal = journals.get(path);
    if (!journal) journals.set(path, (journal = { offset: 0, rest: Buffer.alloc(0), running: new Map() }));
    try {
      readNew(path, journal);
    } catch {
      return 0;
    }
    const alive = [...journal.running.values()].filter((at) => at >= since && now() - at < BACKGROUND_LIMIT_MS);
    return alive.length ? Math.min(...alive) : 0;
  };
  return Object.assign(pending, {
    // «Ещё актуально»: отсчёт идёт заново, и до следующего вопроса, и до общего предела.
    keep(chat: string) {
      const running = journalOf(chat)?.running;
      for (const id of running?.keys() ?? []) running!.set(id, now());
    },
    // «Не актуально»: эти задачи больше не ждём.
    drop(chat: string) {
      journalOf(chat)?.running.clear();
    },
  });
}

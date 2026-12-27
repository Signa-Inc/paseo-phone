// Кто сейчас работает. Из служебных файлов берутся только отметки, папка проекта и название чата.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Asked } from "./question";

export type BusySession = {
  key: string;
  label: string; // «Проект · Чат (Claude)»
  fromPaseo: boolean; // про такие бот и так присылает ответ целиком
  project?: string; // папка проекта
  chat?: string; // ID чата Claude
  terminal?: boolean; // запущен в терминале, а не в приложении
  background?: number; // ответил, но запущенное им в фоне идёт с этого времени
};

// Codex без единой записи столько времени считаем остановленным (или ждущим ответа).
const CODEX_STALE_MS = 30 * 60_000;
// Чат, освободившийся сразу после открытия, ещё не работал.
const JUST_OPENED_MS = 3000;
const TAIL_BYTES = 4 * 1024 * 1024;
const HEAD_BYTES = 64 * 1024;

export function makeLabel(cwd: string | undefined, chat: string | undefined, agent: string) {
  const folder = cwd ? basename(cwd.replace(/\\/g, "/")) : "";
  const project = !folder ? "без проекта" : folder.startsWith("scratch-") ? "без папки" : folder;
  return `${project} · ${chat || "чат без названия"} (${agent})`;
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Claude Code (приложение и CLI): по файлу на каждый запущенный процесс.
export function busyClaude(
  directory: string,
  alive: (pid: number) => boolean = isAlive,
  pending: (chat: string, since: number) => number = () => 0,
) {
  const busy: BusySession[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(directory).filter((file) => file.endsWith(".json"));
  } catch {
    return busy;
  }
  for (const file of files) {
    try {
      const session = JSON.parse(readFileSync(join(directory, file), "utf8"));
      if (!alive(session.pid)) continue;
      // idle: ответил. waiting: ждёт твоего ответа. Всё остальное считаем работой.
      const rests = session.status === "idle" || session.status === "waiting";
      // Ответил, но запустил что-то в фоне и ждёт: это тоже работа.
      const background = rests ? pending(session.sessionId, Number(session.startedAt ?? 0)) : 0;
      if (rests && !background) continue;
      busy.push({
        key: "claude:" + file,
        label: makeLabel(session.cwd, session.name, "Claude"),
        fromPaseo: String(session.entrypoint ?? "").startsWith("sdk"),
        project: session.cwd,
        chat: session.sessionId,
        terminal: session.entrypoint === "cli",
        ...(background ? { background } : {}),
      });
    } catch {
      // Файл переписывается прямо сейчас: значит, сессия жива и что-то делает.
      busy.push({ key: "claude:" + file, label: "Claude: " + file, fromPaseo: false });
    }
  }
  return busy;
}

function readPart(path: string, limit: number, fromEnd: boolean) {
  const handle = openSync(path, "r");
  try {
    const size = fstatSync(handle).size;
    const length = Math.min(size, limit);
    const buffer = Buffer.alloc(length);
    readSync(handle, buffer, 0, length, fromEnd ? size - length : 0);
    return buffer.toString("utf8");
  } finally {
    closeSync(handle);
  }
}

// Названия чатов Codex лежат в отдельном списке рядом с журналами.
export function codexTitles(indexFile: string) {
  const titles = new Map<string, string>();
  try {
    for (const line of readFileSync(indexFile, "utf8").split("\n")) {
      try {
        const entry = JSON.parse(line);
        titles.set(entry.id, entry.thread_name);
      } catch {
        continue;
      }
    }
  } catch {
    return titles;
  }
  return titles;
}

// Значение поля из первой строки журнала (она бывает очень длинной, поэтому не JSON.parse).
function field(head: string, name: string) {
  const match = head.match(new RegExp(`"${name}":("(?:[^"\\\\]|\\\\.)*")`));
  return match ? (JSON.parse(match[1]!) as string) : undefined;
}

// Codex (приложение и CLI): в журнале сессии есть «задача начата» и «задача закончена».
export function busyCodex(directory: string, indexFile = "", now = Date.now()) {
  const busy: BusySession[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(directory, { recursive: true, encoding: "utf8" });
  } catch {
    return busy;
  }
  let titles: Map<string, string> | null = null;
  for (const file of files) {
    if (!file.endsWith(".jsonl")) continue;
    const path = join(directory, file);
    if (now - statSync(path).mtimeMs > CODEX_STALE_MS) continue;
    const text = readPart(path, TAIL_BYTES, true);
    const started = text.lastIndexOf('"type":"task_started"');
    const ended = Math.max(
      text.lastIndexOf('"type":"task_complete"'),
      text.lastIndexOf('"type":"turn_aborted"'),
    );
    // Ни одной отметки в хвосте свежего файла: задача длинная и ещё идёт.
    if (ended !== -1 && started <= ended) continue;
    const head = readPart(path, HEAD_BYTES, false);
    const id = field(head, "id") ?? "";
    titles ??= codexTitles(indexFile);
    busy.push({
      key: "codex:" + basename(file),
      label: makeLabel(field(head, "cwd"), titles.get(id), "Codex"),
      fromPaseo: /paseo/i.test(field(head, "originator") ?? ""),
      terminal: /cli|tui|exec/i.test(field(head, "originator") ?? ""),
      project: field(head, "cwd"),
    });
  }
  return busy;
}

export type Finish = {
  key: string;
  label: string;
  project: string;
  at: number;
  chat?: string; // ID чата Claude: по нему читается вопрос
  waiting?: boolean;
  terminal?: boolean; // открыт в терминале
  reply?: string; // последний ответ Codex
  question?: Asked;
};

// Когда закончил каждый чат Claude: приложение само записывает время смены состояния.
// Работающий чат тоже может стоять на вопросе: тогда считается время вопроса.
export function finishedClaude(
  directory: string,
  alive: (pid: number) => boolean = isAlive,
  ask: (chat: string, permission: boolean) => Asked | undefined = () => undefined,
) {
  const finished: Finish[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(directory).filter((file) => file.endsWith(".json"));
  } catch {
    return finished;
  }
  for (const file of files) {
    try {
      const session = JSON.parse(readFileSync(join(directory, file), "utf8"));
      if (String(session.entrypoint ?? "").startsWith("sdk") || !alive(session.pid)) continue;
      const waiting = session.status === "waiting";
      const found = session.status === "idle" ? undefined : ask(session.sessionId, waiting);
      const question = found?.blocking ? found : undefined;
      if (session.status !== "idle" && !waiting && !question) continue;
      const at = question?.at || Number(session.statusUpdatedAt);
      // Чат только что открыли: он свободен, но ещё ничего не делал.
      if (!at || at - Number(session.startedAt ?? 0) < JUST_OPENED_MS) continue;
      finished.push({
        key: "claude:" + file,
        label: makeLabel(session.cwd, session.name, "Claude"),
        project: session.cwd ?? "",
        at,
        chat: session.sessionId,
        waiting,
        terminal: session.entrypoint === "cli",
        ...(question ? { question } : {}),
      });
    } catch {
      continue; // файл переписывается: прочитаем в следующий раз
    }
  }
  return finished;
}

// Codex спросил что-то инструментом и ждёт: вызов есть, ответа на него ещё нет.
export function codexQuestion(jsonl: string): Asked | undefined {
  const from = jsonl.lastIndexOf('"name":"request_user_input');
  if (from === -1) return undefined;
  const rows = jsonl.slice(jsonl.lastIndexOf("\n", from) + 1).split("\n");
  // Ход уже закончен или прерван: этот вопрос ответа не ждёт.
  if (rows.some((row) => /"type":"(task_complete|turn_aborted|task_started)"/.test(row))) return undefined;
  try {
    const entry = JSON.parse(rows[0]!);
    const call = entry.payload;
    if (!/call$/.test(call?.type) || !/^request_user_input/.test(call.name)) return undefined;
    if (rows.slice(1).some((row) => row.includes(call.call_id) && row.includes("_output"))) return undefined;
    const input = JSON.parse(call.arguments ?? call.input);
    const questions: any[] = input.questions ?? [];
    const text = questions
      .map((item) =>
        [
          item.question,
          ...(item.options ?? []).map((option: any) => "• " + (option.label ?? option)),
        ].join("\n"),
      )
      .join("\n\n");
    return text ? { text, options: [], at: Date.parse(entry.timestamp) || 0, blocking: true } : undefined;
  } catch {
    return undefined;
  }
}

// То же для чатов Codex. Запуски codex exec пропускаем: это помощники других агентов.
export function finishedCodex(directory: string, indexFile: string, since: number) {
  const finished: Finish[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(directory, { recursive: true, encoding: "utf8" });
  } catch {
    return finished;
  }
  let titles: Map<string, string> | null = null;
  for (const file of files) {
    if (!file.endsWith(".jsonl")) continue;
    try {
      const path = join(directory, file);
      if (statSync(path).mtimeMs <= since) continue;
      const head = readPart(path, HEAD_BYTES, false);
      if (/paseo|codex_exec/i.test(field(head, "originator") ?? "")) continue;
      const text = readPart(path, TAIL_BYTES, true);
      const ended = Math.max(
        text.lastIndexOf('"type":"task_complete"'),
        text.lastIndexOf('"type":"turn_aborted"'),
      );
      const asked = codexQuestion(text);
      if (asked) {
        titles ??= codexTitles(indexFile);
        if (asked.at > since) {
          finished.push({
            key: "codex:" + basename(file),
            label: makeLabel(field(head, "cwd"), titles.get(field(head, "id") ?? ""), "Codex"),
            project: field(head, "cwd") ?? "",
            at: asked.at,
            question: asked,
          });
        }
        continue;
      }
      if (ended === -1) continue;
      const line = text.slice(text.lastIndexOf("\n", ended) + 1, ended);
      const at = Date.parse(field(line, "timestamp") ?? "");
      if (!at) continue;
      titles ??= codexTitles(indexFile);
      finished.push({
        key: "codex:" + basename(file),
        label: makeLabel(field(head, "cwd"), titles.get(field(head, "id") ?? ""), "Codex"),
        project: field(head, "cwd") ?? "",
        at,
        reply: field(text.slice(ended).split("\n")[0]!, "last_agent_message") ?? "",
      });
    } catch {
      continue;
    }
  }
  return finished;
}

// О каждом завершении сообщаем один раз, даже если ответ занял пару секунд.
export function createFinishTracker(since: number) {
  const reported = new Map<string, number>();
  return (finished: Finish[]) => {
    const fresh = finished.filter((entry) => entry.at > (reported.get(entry.key) ?? since));
    for (const entry of fresh) reported.set(entry.key, entry.at);
    return fresh;
  };
}

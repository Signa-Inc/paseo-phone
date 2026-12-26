import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createAlive } from "./server/alive";
import { createBoard, type Working } from "./server/board";
import { paseoHome, readConfig } from "./server/config";
import { COMMANDS, createBot, poll, type BotState } from "./server/bot";
import { createBatteryWatch, machineSummary, readPower, type Power } from "./server/machine";
import { paseoCli } from "./server/paseo";
import { createHandlers, createPower } from "./server/power";
import { lastMessages, listDesktopChats, transcriptPath } from "./server/desktop";
import { claudeSession, openDesktop, terminalChat } from "./server/open";
import { takeNotes } from "./server/outbox";
import { chatQuestion, questionInText } from "./server/question";
import { createProject, listProjects } from "./server/projects";
import { readIdleMs, runProgram } from "./server/run";
import { busyClaude, busyCodex, createFinishTracker, finishedClaude, finishedCodex, makeLabel } from "./server/sessions";
import { transcribe } from "./server/speech";
import { downloadFile, sendTelegram, telegramApi, telegramReady, telegramSettings } from "./server/telegram";
import { createWatcher } from "./server/watcher";
import { powerRpc, statusRpc } from "./shared/power";

const STATE_FILE = join(paseoHome(), "power-bot.json");
// После перезапуска досылаем то, что закончилось не раньше этого времени.
const CATCH_UP_MS = 10 * 60_000;

function loadState(): BotState {
  const empty: BotState = { current: null, draft: null, notify: true };
  try {
    return { ...empty, ...JSON.parse(readFileSync(STATE_FILE, "utf8")) };
  } catch {
    return empty;
  }
}

export default function contribute(server: PluginServerContext) {
  // Откуда берётся список проектов для /new и какие всегда сверху.
  const { projectsRoot, pinned } = readConfig();
  mkdirSync(projectsRoot, { recursive: true });
  // Папки чатов без проекта: пустые, по одной на чат.
  const scratch = () => {
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const path = join(paseoHome(), "no-folder", "scratch-" + stamp);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
  // Агенты, запущенные из самого Paseo: он сам сообщает о начале и конце работы.
  const paseoBusy = new Map<string, string>();
  // То же для закреплённого списка: вместе с теми, кто ждёт разрешения.
  const cliChats = new Map<string, Working>();

  const otherSessions = () => [
    ...busyClaude(join(claudeHome, "sessions")),
    ...busyCodex(join(codexHome, "sessions"), join(codexHome, "session_index.jsonl")),
  ];
  const busy = () => [
    ...new Set([...paseoBusy.values(), ...otherSessions().map((session) => session.label)]),
  ];

  const power = createPower(runProgram, sendTelegram);
  const watcher = createWatcher({ busy, idleMs: readIdleMs, run: power, notify: sendTelegram });

  // Последнее, что Windows сказала о батарее и процессоре.
  let lastPower: Power | null = null;
  const refreshPower = async () => (lastPower = await readPower().catch(() => lastPower));

  const state = loadState();
  const bot = createBot({
    api: telegramApi,
    cli: paseoCli,
    owner: () => telegramSettings().chat,
    state,
    save: (next) => writeFileSync(STATE_FILE, JSON.stringify(next)),
    projects: () => listProjects(pinned, projectsRoot),
    createProject: (name) => createProject(projectsRoot, name),
    scratch,
    agents: () => readConfig().agents,
    pinned,
    busy,
    machine: async () => machineSummary(await refreshPower()),
    download: downloadFile,
    desktopChats: () => listDesktopChats(),
    desktopHistory: (id, count) => {
      const path = transcriptPath(id);
      return path ? lastMessages(path, count) : [];
    },
    desktopWorking: (id) =>
      busyClaude(join(claudeHome, "sessions")).some((session) => session.chat === id) && !chatQuestion(id)?.blocking,
    claudeSession,
    terminalChat: (session) => terminalChat(session, join(claudeHome, "sessions")),
    closeTerminal: (pid) => process.kill(pid),
    openDesktop,
    transcribe,
    power,
    arm: watcher.arm,
    disarm: watcher.disarm,
  });
  const report = (error: unknown) => console.error(error instanceof Error ? error.message : String(error));

  const board = createBoard({
    api: telegramApi,
    owner: () => telegramSettings().chat,
    load: () => state.board,
    save: bot.saveBoard,
  });
  // Чаты вне Paseo (его чаты бот знает точно): приложения и терминал на этом компьютере.
  const firstSeen = new Map<string, number>();
  let asking: Working[] = []; // чаты на ПК, которые стоят и ждут ответа
  const workingNow = (): Working[] => {
    const outside = [
      ...busyClaude(join(claudeHome, "sessions")),
      ...busyCodex(join(codexHome, "sessions"), join(codexHome, "session_index.jsonl")),
    ].filter((session) => !session.fromPaseo);
    for (const key of firstSeen.keys()) {
      if (!outside.some((session) => session.key === key)) firstSeen.delete(key);
    }
    const waiting = new Set(asking.map((chat) => chat.label));
    return [
      ...cliChats.values(),
      ...asking,
      ...outside
        .filter((session) => !waiting.has(session.label))
        .map((session) => {
          if (!firstSeen.has(session.key)) firstSeen.set(session.key, Date.now());
          return { label: session.label, since: firstSeen.get(session.key)!, app: !session.terminal };
        }),
    ];
  };
  const refreshBoard = () => {
    if (telegramReady()) board(workingNow).catch(report);
  };
  const works = (agent: { id: string; cwd: string; title: string | null; provider: string }, asks = false) => {
    const label = makeLabel(agent.cwd, agent.title ?? undefined, agent.provider);
    if (asks) paseoBusy.delete(agent.id);
    else paseoBusy.set(agent.id, label);
    cliChats.set(agent.id, { label, since: cliChats.get(agent.id)?.since ?? Date.now(), asks });
    refreshBoard();
  };
  const rests = (id: string) => {
    paseoBusy.delete(id);
    cliChats.delete(id);
    refreshBoard();
  };
  // После перезагрузки плагина: кто уже работал до неё.
  paseoCli(["ls", "-g", "--json"])
    .then((agents) => {
      for (const agent of Array.isArray(agents) ? agents : []) {
        if (agent.status === "running" && !cliChats.has(agent.id)) works({ ...agent, title: agent.name });
      }
      refreshBoard();
    })
    .catch(report);

  server.on("agent.turn_started", ({ agent }) => works(agent));
  server.on("agent.turn_ended", ({ agent, outcome }) => {
    rests(agent.id);
    if (telegramReady() && !agent.background && !agent.parentAgentId) {
      bot.turnEnded(agent, outcome).catch(report);
    }
  });
  server.on("agent.permission_requested", ({ agent, request }) => {
    works(agent, true);
    if (telegramReady()) bot.permission(agent, request).catch(report);
  });
  server.on("agent.permission_resolved", ({ agent }) => works(agent));
  server.on("agent.closed", ({ agent }) => rests(agent.id));

  server.handle(powerRpc, createHandlers(runProgram, watcher, power));
  server.handle(statusRpc, () => ({
    ...watcher.state(),
    machine: machineSummary(lastPower),
    telegram: telegramReady(),
  }));

  const stop = new AbortController();
  const alive = createAlive(join(paseoHome(), "alive"), (text) => {
    if (telegramReady()) sendTelegram(text).catch(report);
  });
  const beat = () => {
    try {
      alive();
    } catch (error) {
      report(error);
    }
  };
  beat();
  const heartbeat = setInterval(beat, 30_000);
  const startedAt = Date.now();
  const since = Math.max(state.finishedAt ?? startedAt, startedAt - CATCH_UP_MS);
  const tracker = createFinishTracker(since);
  // Что не дошло до Telegram (нет связи), отправляется снова при следующей проверке.
  let unsent: (() => Promise<unknown>)[] = [];
  const post = (job: () => Promise<unknown>) =>
    job().catch((error) => {
      report(error);
      unsent = [...unsent, job].slice(-50);
    });
  const finished = setInterval(() => {
    const claudeChats = finishedClaude(join(claudeHome, "sessions"), undefined, chatQuestion);
    asking = claudeChats
      .filter((entry) => entry.waiting || entry.question)
      .map((entry) => ({ label: entry.label, since: entry.at, asks: true, app: !entry.terminal }));
    refreshBoard();
    for (const job of unsent.splice(0)) post(job);
    const done = tracker([
      ...claudeChats,
      ...finishedCodex(join(codexHome, "sessions"), join(codexHome, "session_index.jsonl"), since),
    ]);
    const delivered = (at: number) => bot.remember(at);
    if (done.length && !(state.notify && telegramReady())) delivered(Math.max(...done.map((entry) => entry.at)));
    if (state.notify && done.length && telegramReady()) {
      for (const session of done) {
        const question =
          session.question ??
          (session.chat ? chatQuestion(session.chat, session.waiting) : questionInText(session.reply ?? ""));
        // Весь ответ после твоего сообщения, а не только «закончил».
        const path = session.chat ? transcriptPath(session.chat) : undefined;
        const last = path ? lastMessages(path, 1)[0] : undefined;
        const reply = session.reply || (last?.who === "Claude" ? last.text : "");
        post(() => bot.finished({ ...session, question, reply }).then(() => delivered(session.at)));
      }
    }
  }, 20_000);
  const batteryWarning = createBatteryWatch();
  const checkBattery = async () => {
    const reading = await refreshPower();
    const warning = reading ? batteryWarning(reading) : "";
    if (warning && telegramReady()) await sendTelegram(warning);
  };
  const battery = setInterval(() => checkBattery().catch(report), 60_000);
  checkBattery().catch(report);
  const outbox = setInterval(() => {
    if (!telegramReady()) return;
    for (const note of takeNotes()) post(() => bot.note(note));
  }, 3000);
  if (telegramReady()) {
    telegramApi("setMyCommands", { commands: COMMANDS }).catch(report);
    poll(telegramApi, bot.handle, stop.signal).catch(report);
  }

  return () => {
    stop.abort();
    clearInterval(finished);
    clearInterval(battery);
    clearInterval(outbox);
    clearInterval(heartbeat);
    watcher.disarm();
  };
}

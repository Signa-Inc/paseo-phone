// Связь с Telegram. Токен читается из файла ключей в момент запроса и никуда не записывается.
// Telegram видит IP компьютера и текст сообщений; IP твоего телефона бот не получает.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readConfig } from "./config";

// Проверка установщика подставляет свой сервер, и только на этом же компьютере.
const TEST_API = process.env.PHONE_TELEGRAM ?? "";
const API = /^http:\/\/127\.0\.0\.1:\d+$/.test(TEST_API) ? TEST_API : "https://api.telegram.org";

const KEY_NAME = "PASEO_BOT";
const CHAT_NAME = "PASEO_CHAT";
const KEY_FILE = join(homedir(), "Documents", "API.txt");

export function readSetting(text: string, name: string) {
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith(name + "="));
  return line ? line.slice(name.length + 1).trim() : "";
}

// Сначала настройки установщика, иначе файл ключей.
export function telegramSettings(file = KEY_FILE) {
  if (file === KEY_FILE) {
    const { token, chat } = readConfig();
    if (token && chat) return { token, chat };
  }
  try {
    const text = readFileSync(file, "utf8");
    return { token: readSetting(text, KEY_NAME), chat: readSetting(text, CHAT_NAME) };
  } catch {
    return { token: "", chat: "" };
  }
}

export function telegramReady() {
  const { token, chat } = telegramSettings();
  return Boolean(token && chat);
}

export type Api = (method: string, body: object, signal?: AbortSignal) => Promise<any>;

// Telegram просит подождать: слишком много сообщений подряд.
class Busy extends Error {
  seconds: number;
  constructor(seconds: number) {
    super("Telegram: слишком много сообщений");
    this.seconds = seconds;
  }
}

const callOnce: Api = async (method, body, signal) => {
  const { token } = telegramSettings();
  if (!token) throw new Error("бот не настроен");
  const limit = new AbortController();
  const stop = () => limit.abort();
  const form = body instanceof FormData; // файл: загружается дольше
  const timeout = setTimeout(stop, form ? 240_000 : 45_000);
  signal?.addEventListener("abort", stop);
  let answer: any;
  try {
    const response = await fetch(`${API}/bot${token}/${method}`, {
      method: "POST",
      ...(form ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      signal: limit.signal,
    });
    // При сбое Telegram присылает страницу вместо JSON: это тоже «нет связи».
    answer = await response.json();
  } catch {
    // Текст исходной ошибки не показываем: в нём может быть адрес с токеном.
    throw new Error("нет связи с Telegram");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", stop);
  }
  if (answer.error_code === 429) throw new Busy(answer.parameters?.retry_after ?? 30);
  if (!answer.ok) throw new Error("Telegram: " + answer.description);
  return answer.result;
};

const RETRY_MS = [2000, 10_000, 30_000, 60_000];

// Связь иногда пропадает на полминуты: сообщения повторяются, чтобы ответ агента не потерялся.
export const telegramApi: Api = async (method, body, signal) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callOnce(method, body, signal);
    } catch (error) {
      const offline = error instanceof Error && error.message === "нет связи с Telegram";
      const busy = error instanceof Busy;
      if (!/^send((Rich)?Message|Document)$/.test(method) || !(offline || busy) || attempt >= RETRY_MS.length) throw error;
      await new Promise((done) => setTimeout(done, busy ? error.seconds * 1000 : RETRY_MS[attempt]));
    }
  }
};

// Telegram отдаёт ботам файлы не больше 20 МБ.
export async function downloadFile(fileId: string) {
  const file = await telegramApi("getFile", { file_id: fileId });
  const { token } = telegramSettings();
  try {
    const response = await fetch(`${API}/file/bot${token}/${file.file_path}`);
    if (!response.ok) throw new Error();
    return Buffer.from(await response.arrayBuffer());
  } catch {
    throw new Error("не удалось скачать файл из Telegram");
  }
}

export async function sendTelegram(text: string) {
  const { chat } = telegramSettings();
  if (!telegramReady()) return;
  await telegramApi("sendMessage", { chat_id: chat, text });
}

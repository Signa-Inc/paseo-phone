// Присланные фото и файлы складываются в папку .telegram-files внутри проекта.
import { File } from "node:buffer";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const UPLOAD_LIMIT = 50 * 1024 * 1024; // больше Telegram от ботов не принимает
// Файлы с ключами в переписку не попадают: сквозного шифрования у бота нет.
const SECRET =
  /(^|[\\/])(\.env[^\\/]*|api\.txt|phone\.json|\.?credentials(\.json)?|auth\.json|id_(rsa|ed25519|ecdsa)|[^\\/]+\.(pem|key|pfx|p12|jks|keystore)|_secret[\\/].*|\.ssh[\\/].*)$/i;

// Файл, который агент отправляет пользователю.
export function readOutgoing(path: string) {
  const name = basename(path);
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new Error(`файла нет: ${path}`);
  }
  if (SECRET.test(path) || SECRET.test(real)) throw new Error(`${name}: похоже на файл с ключами, такие бот не отправляет`);
  const info = statSync(real);
  if (!info.isFile()) throw new Error(`${name}: это папка, сначала упакуй её в zip`);
  if (!info.size) throw new Error(`${name}: файл пустой`);
  if (info.size > UPLOAD_LIMIT) throw new Error(`${name}: ${Math.ceil(info.size / 1024 / 1024)} МБ, а Telegram принимает от ботов до 50 МБ`);
  return new File([readFileSync(real)], name);
}

export function safeName(name: string) {
  return basename(name.replace(/\\/g, "/")).replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^\.+/, "").slice(-80) || "file";
}

export function saveFile(projectDirectory: string, name: string, data: Buffer, stamp = Date.now()) {
  const directory = join(projectDirectory, ".telegram-files");
  mkdirSync(directory, { recursive: true });
  // Чтобы присланное не попало в git вместе с проектом.
  writeFileSync(join(directory, ".gitignore"), "*\n");
  const path = join(directory, `${stamp}-${safeName(name)}`);
  writeFileSync(path, data);
  return path;
}

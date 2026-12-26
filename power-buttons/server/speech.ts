// Голосовые распознаются на этом компьютере: бесплатно и никуда не уходят.
// Основная модель GigaAM v3 (русская речь), запасная faster-whisper small.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readConfig } from "./config";

const execFileAsync = promisify(execFile);

const SCRIPT = `
import os, subprocess, sys
os.environ["HF_HUB_OFFLINE"] = "1"
import numpy as np
raw = subprocess.run([sys.argv[2], "-loglevel", "error", "-i", sys.argv[1], "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                     check=True, capture_output=True).stdout
audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
try:
    import onnx_asr
    model = onnx_asr.load_model("gigaam-v3-e2e-rnnt", quantization="int8").with_vad(onnx_asr.load_vad("silero"))
    text = " ".join(part.text.strip() for part in model.recognize(audio, sample_rate=16000))
except Exception as error:
    print("GigaAM:", error, file=sys.stderr)
    from faster_whisper import WhisperModel
    model = WhisperModel("small", device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(audio, vad_filter=True)
    text = " ".join(part.text.strip() for part in segments)
sys.stdout.buffer.write(text.encode("utf-8"))
`;

export async function transcribe(path: string) {
  const { python, ffmpeg } = readConfig();
  // Пути из настроек: после установки новые программы ещё не видны в PATH.
  const { stdout, stderr } = await execFileAsync(python, ["-c", SCRIPT, path, ffmpeg], {
    windowsHide: true,
    timeout: 10 * 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (stderr.includes("GigaAM:")) console.error(stderr.slice(stderr.indexOf("GigaAM:")).slice(0, 500));
  return stdout.trim();
}

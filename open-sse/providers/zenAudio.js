// https://opencode.ai/inference/v1/models — the first codec is the native
// default used by the router, including for its JSON/base64 envelope.
const speechModels = [
  { id: "grok-voice-tts-1.0", name: "Grok Voice TTS 1.0", kind: "tts", responseFormats: ["mp3", "wav", "pcm"] },
  { id: "sonic-3", name: "Sonic 3", kind: "tts", responseFormats: ["mp3", "wav"] },
  { id: "kokoro-82m", name: "Kokoro 82M", kind: "tts", responseFormats: ["mp3", "pcm"] },
  { id: "gemini-3.8-flash-tts", name: "Gemini 3.8 Flash TTS", kind: "tts", responseFormats: ["wav", "pcm"] },
  { id: "gemini-3.8-flash-lite-tts", name: "Gemini 3.8 Flash Lite TTS", kind: "tts", responseFormats: ["wav", "pcm"] },
  { id: "voxtral-tts-3", name: "Voxtral TTS 3", kind: "tts", responseFormats: ["mp3", "wav", "pcm", "flac", "opus"] },
];

const basic = ["language", "prompt", "response_format"];
const whisper = [...basic, "temperature", "timestamp_granularities"];
const transcriptionModels = [
  { id: "gpt-transcribe", name: "GPT-Transcribe", kind: "stt", params: [...basic, "temperature"], responseFormats: ["json", "text"] },
  { id: "grok-voice-transcribe-2.0", name: "Grok Voice Transcribe 2.0", kind: "stt", params: basic, responseFormats: ["json", "text"] },
  { id: "gemini-transcribe-1", name: "Gemini Transcribe 1", kind: "stt", params: basic, responseFormats: ["json", "text"] },
  { id: "voxtral-mini-transcribe-3", name: "Voxtral Mini Transcribe 3", kind: "stt", params: basic, responseFormats: ["json", "text"] },
  { id: "voxtral-small-transcribe-3", name: "Voxtral Small Transcribe 3", kind: "stt", params: basic, responseFormats: ["json", "text"] },
  { id: "whisper-large-v3", name: "Whisper 3 Large", kind: "stt", params: whisper },
  { id: "whisper-large-v3-turbo", name: "Whisper Large v3 Turbo", kind: "stt", params: whisper },
];

export const audioModels = [...speechModels, ...transcriptionModels];

const audioBase = "https://opencode.ai/inference/openai/v1/audio";
export const ttsConfig = {
  baseUrl: `${audioBase}/speech`,
  authType: "apikey",
  authHeader: "bearer",
  format: "openai",
  defaultModel: speechModels[0].id,
  models: speechModels,
};
export const sttConfig = {
  baseUrl: `${audioBase}/transcriptions`,
  authType: "apikey",
  authHeader: "bearer",
  format: "opencode-zen-stt",
  defaultModel: transcriptionModels[0].id,
  models: transcriptionModels,
};

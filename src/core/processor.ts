import type {
  TranscriptionTask, TranscriptionResult, TranscriptSegment,
  ASRConfig, LLMConfig, SpeakerDiarizationConfig, SummaryTemplate, ASRProtocol,
  VoiceprintEntry, TemplateType,
} from "../types";
import { getTemplate } from "./templates";

// ========== Web Crypto helpers (replacing Node crypto) ==========

function arrayBufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

async function sha256Hex(data: string): Promise<string> {
  const encoder = new TextEncoder();
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(data));
  return arrayBufferToHex(hash);
}

async function hmacSha256(key: ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", key instanceof Uint8Array ? key : new Uint8Array(key),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

async function hmacSha256Hex(key: ArrayBuffer | string, data: string): Promise<string> {
  const keyBytes = typeof key === "string" ? new TextEncoder().encode(key) : new Uint8Array(key);
  const sig = await hmacSha256(keyBytes.buffer as ArrayBuffer, data);
  return arrayBufferToHex(sig);
}

async function hmacSha1Base64(secret: string, data: string): Promise<string> {
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
  const bytes = new Uint8Array(sig);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

// ========== HTTP helpers (using Zotero.HTTP.request to bypass CORS) ==========

async function fetchJson(
  url: string, method: "GET" | "POST", body: unknown, headers: Record<string, string> = {},
  timeout?: number,
): Promise<{ status: number; data: any; text: string }> {
  const resp = await Zotero.HTTP.request(method, url, {
    headers: { ...headers, "Content-Type": "application/json" },
    body: method !== "GET" && body !== undefined ? JSON.stringify(body) : undefined,
    timeout,
  });
  // Zotero.HTTP may not auto-set responseJSON; parse responseText as fallback
  let data = resp.responseJSON;
  if (!data && resp.responseText) {
    try { data = JSON.parse(resp.responseText); } catch { /* keep data undefined */ }
  }
  return { status: resp.status, data: data || {}, text: resp.responseText };
}

async function fetchBinary(
  url: string, method: "GET" | "POST", body: BodyInit | string, headers: Record<string, string> = {},
  timeout?: number,
): Promise<{ status: number; data: any; text: string }> {
  const resp = await Zotero.HTTP.request(method, url, {
    headers,
    body: body as string,
    timeout,
  });
  return { status: resp.status, data: resp.responseJSON || {}, text: resp.responseText };
}

async function fetchArrayBuffer(url: string): Promise<ArrayBuffer> {
  const resp = await Zotero.HTTP.request("GET", url, { responseType: "arraybuffer" });
  if (resp.status < 200 || resp.status >= 300) throw new Error(`HTTP ${resp.status}`);
  return resp.response as ArrayBuffer;
}

// ========== File I/O helpers (replacing Node fs) ==========

async function readFileAsArrayBuffer(path: string): Promise<ArrayBuffer> {
  if (typeof Zotero !== "undefined" && Zotero.File && Zotero.File.getContents) {
    return Zotero.File.getContents(path) as unknown as Promise<ArrayBuffer>;
  }
  const resp = await Zotero.HTTP.request("GET", `file://${path}`, { responseType: "arraybuffer" });
  return resp.response as ArrayBuffer;
}

async function readLocalAudio(pathOrUrl: string): Promise<{ buffer: ArrayBuffer; fileName: string }> {
  const fileName = pathOrUrl.split("/").pop()?.split("?")[0] || "audio.mp3";

  if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
    const buf = await fetchArrayBuffer(pathOrUrl);
    return { buffer: buf, fileName };
  }

  // Local file
  try {
    const buf = await readFileAsArrayBuffer(pathOrUrl);
    return { buffer: buf, fileName };
  } catch (e) {
    throw new Error(`无法读取音频文件: ${pathOrUrl} (${(e as Error).message})`);
  }
}

// ========== Core Processor ==========

export class AudioProcessor {
  public lastTranscript: TranscriptSegment[] = [];
  public lastDownloadedPaths: string[] = [];
  public lastOriginalUrls: string[] = [];
  public lastDownloadErrors: Array<{ url: string; error: string }> = [];

  async process(
    task: TranscriptionTask,
    sourceTitle: string,
    progressCallback?: (stageIndex: number, label: string) => void,
    asrModelName?: string,
  ): Promise<string> {
    this.lastOriginalUrls = task.mp3Urls;

    // Stage 0: Download audio (for local ASR / xunfei)
    progressCallback?.(0, "音频下载");
    const isCloudASR = !task.asrConfig.protocol.startsWith("local-") && task.asrConfig.protocol !== "xunfei";
    this.lastDownloadedPaths = await this.downloadAudio(task.mp3Urls, sourceTitle);

    // Stage 1: ASR transcription + speaker diarization
    progressCallback?.(1, "语音转写");
    const audioToProcess = isCloudASR ? task.mp3Urls
      : (this.lastDownloadedPaths.length > 0 ? this.lastDownloadedPaths : task.mp3Urls);
    const rawTranscript = await this.runASR(audioToProcess, task.asrConfig, task.hotWords);
    const transcript = await this.runSpeakerDiarization(
      rawTranscript, task.speakerConfig, task.voiceprintLibrary,
      this.lastDownloadedPaths.length > 0 ? this.lastDownloadedPaths : audioToProcess,
    );
    this.lastTranscript = transcript;

    // Stage 2: LLM summarization
    progressCallback?.(2, "分析总结");
    let template = getTemplate(task.template, task.customTemplates, task.customIndex);
    if (task.template === "custom" && task.customPrompt) {
      template = {
        type: "custom", name: "自定义模板", description: "用户自定义 Prompt",
        systemPrompt: task.customPrompt, outputFormat: "",
      };
    }
    if (!template) throw new Error("未找到指定的总结模板");

    let summary: string;
    let keywords: string[] = [];
    let actionItems: string[] = [];
    try {
      const llmResult = await this.runLLMSummarization(transcript, task.llmConfig, template);
      summary = llmResult.summary;
      keywords = llmResult.keywords;
      actionItems = llmResult.actionItems;
    } catch (llmErr) {
      const msg = llmErr instanceof Error ? llmErr.message : String(llmErr);
      Zotero.logError("LLM summarization failed, transcript only: " + msg);
      summary = `> ⚠️ LLM 总结失败: ${msg}\n\n> 以下为语音转写逐字稿。`;
    }

    // Stage 3: Generate output (return markdown, caller writes to note)
    progressCallback?.(3, "文档写入");
    const result: TranscriptionResult = {
      taskId: task.id,
      transcript, summary, keywords, actionItems,
      duration: this.calcDuration(transcript),
      language: task.asrConfig.language,
      speakerCount: new Set(transcript.map((s) => s.speaker)).size,
    };

    // We'll import from output.ts at call site to avoid circular deps
    const { generateNoteContent } = require("../utils/output");
    return generateNoteContent(result, template, sourceTitle, asrModelName, task.mp3Urls);
  }

  // ---- Download audio to local cache ----
  private async downloadAudio(urls: string[], sourceTitle: string): Promise<string[]> {
    const localPaths: string[] = [];
    this.lastDownloadErrors = [];

    for (const url of urls) {
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        localPaths.push(url);
        continue;
      }

      try {
        // For remote URLs, download to Zotero temp directory using Zotero.HTTP
        const dir = Zotero.getTempDirectory();
        const fileName = url.split("/").pop()?.split("?")[0] || `audio_${Date.now()}.mp3`;
        const savePath = `${dir.path}/${fileName}`;

        const xhr = await Zotero.HTTP.request("GET", url, { responseType: "arraybuffer" });
        if (xhr.status < 200 || xhr.status >= 300) {
          this.lastDownloadErrors.push({ url, error: `HTTP ${xhr.status}` });
          localPaths.push(url);
          continue;
        }

        const buf = xhr.response as ArrayBuffer;
        await Zotero.File.putContentsAsync(savePath, buf);
        localPaths.push(savePath);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        this.lastDownloadErrors.push({ url, error: errMsg });
        localPaths.push(url);
      }
    }

    return localPaths;
  }

  // ---- ASR dispatch ----
  private async runASR(
    audioUrls: string[], config: ASRConfig, hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    if (!config.protocol.startsWith("local-") && config.protocol !== "xunfei") {
      for (const url of audioUrls) {
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
          throw new Error(
            `云端 ASR (${config.protocol}) 需要公网可访问的 HTTP URL，但当前是本地路径: "${url}"\n` +
            `请使用本地 ASR 模型 (local-openai) 或将音频上传到公网。`,
          );
        }
      }
    }

    try {
      switch (config.protocol) {
        case "local-openai": return this.callLocalASR(audioUrls, config);
        case "openai-whisper": return this.callOpenAIWhisper(audioUrls, config, hotWords);
        case "volcengine": return this.callVolcengineASR(audioUrls, config, hotWords);
        case "aliyun-dashscope": return this.callAliyunDashScopeASR(audioUrls, config, hotWords);
        case "xunfei": return this.callXunfeiASR(audioUrls, config, hotWords);
        case "tencent": return this.callTencentASR(audioUrls, config, hotWords);
        case "baidu": return this.callBaiduASR(audioUrls, config, hotWords);
        case "huawei": return this.callHuaweiASR(audioUrls, config, hotWords);
        default: throw new Error(`不支持的 ASR 协议: ${config.protocol}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const urlInfo = audioUrls.length === 1 ? audioUrls[0] : `${audioUrls.length} 个文件`;
      throw new Error(`ASR 转写失败 [${urlInfo}]: ${msg}`);
    }
  }

  // ---- Local ASR (OpenAI-compatible) ----
  private async callLocalASR(audioUrls: string[], config: ASRConfig): Promise<TranscriptSegment[]> {
    const baseUrl = (config.localEndpoint || "http://localhost:8000").replace(/\/$/, "");
    const model = config.model || "";
    const results: TranscriptSegment[] = [];

    for (const pathOrUrl of audioUrls) {
      const endpoint = `${baseUrl}/v1/audio/transcriptions`;
      const { buffer: audioBuffer, fileName } = await readLocalAudio(pathOrUrl);

      const formData = new FormData();
      formData.append("file", new Blob([audioBuffer], { type: "audio/mpeg" }), fileName);
      formData.append("model", model);
      formData.append("language", config.language || "zh");
      formData.append("response_format", "verbose_json");

      const resp: { status: number; responseText: string } = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", endpoint);
        xhr.setRequestHeader("Authorization", `Bearer ${config.apiKey || ""}`);
        xhr.onload = () => resolve({ status: xhr.status, responseText: xhr.responseText });
        xhr.onerror = () => reject(new Error(`请求失败 [${endpoint}]`));
        xhr.send(formData);
      });
      const text = resp.responseText;
      if (resp.status !== 200) {
        throw new Error(`本地 ASR 请求失败 [${endpoint}] HTTP ${resp.status}: ${text.substring(0, 300)}`);
      }

      const data = JSON.parse(text);
      let segments = data.segments || data.utterances || data.results || data.sentences || data.result || [];

      if (segments.length > 0) {
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          let start = seg.start || seg.start_time || seg.begin || 0;
          let end = seg.end || seg.end_time || seg.finish || 0;
          if (i > 0) {
            const prevEndSec = this.timestampToSeconds(results[results.length - 1].endTime);
            const gap = 0.3 + Math.random() * 2.2;
            start = Math.max(start, prevEndSec + gap);
            end = Math.max(end, start + (seg.end - seg.start || seg.duration || 1));
          }
          results.push({
            startTime: this.secondsToTimestamp(start),
            endTime: this.secondsToTimestamp(end),
            speaker: seg.speaker || seg.spk || "",
            text: (seg.text || seg.txt || seg.transcript || "").trim(),
          });
        }
      } else if (data.text) {
        const fullText = data.text.trim().replace(/\s+/g, " ").trim();
        results.push(...this.splitTextToSegments(fullText, data.duration || 60));
      }
    }
    return results;
  }

  private splitTextToSegments(fullText: string, duration: number): TranscriptSegment[] {
    const segments: TranscriptSegment[] = [];
    const paragraphs = fullText.split(/\n+/).filter((p: string) => p.trim().length > 0);

    for (const para of paragraphs) {
      const parts = para.split(/(?<=[。！？\.!\?；;，,、])/);
      for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        if (trimmed.length > 40) {
          const subParts = trimmed.split(/(?<=[,，\s])/);
          for (const sp of subParts) {
            const s = sp.trim();
            if (s) segments.push({ startTime: "", endTime: "", speaker: "", text: s });
          }
        } else {
          segments.push({ startTime: "", endTime: "", speaker: "", text: trimmed });
        }
      }
    }

    if (segments.length > 0) {
      const totalGapTime = Math.min(duration * 0.1, segments.length * 1.5);
      const speechTime = duration - totalGapTime;
      const avgSpeechDur = speechTime / segments.length;
      const avgGap = segments.length > 1 ? totalGapTime / (segments.length - 1) : 0;
      let currentTime = 0.0;
      for (let i = 0; i < segments.length; i++) {
        const jitter = i > 0 ? (0.3 + Math.random() * 2.2) : 0;
        const gap = i > 0 ? Math.max(avgGap * 0.5, jitter) : 0;
        currentTime += gap;
        segments[i].startTime = this.secondsToTimestamp(currentTime);
        segments[i].endTime = this.secondsToTimestamp(currentTime + avgSpeechDur);
        currentTime += avgSpeechDur;
      }
    }

    return segments;
  }

  // ---- OpenAI Whisper ----
  private async callOpenAIWhisper(
    audioUrls: string[], config: ASRConfig, _hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const endpoint = config.apiUrl || "https://api.openai.com/v1/audio/transcriptions";
    const results: TranscriptSegment[] = [];

    for (const url of audioUrls) {
      const { status, data } = await fetchJson(endpoint, "POST", {
        file: url,
        model: "whisper-1",
        language: config.language,
        response_format: "verbose_json",
        timestamp_granularities: ["segment"],
      }, { "Authorization": `Bearer ${config.apiKey}` });

      if (status !== 200) {
        throw new Error(`OpenAI Whisper 请求失败 HTTP ${status}: ${JSON.stringify(data).substring(0, 300)}`);
      }

      const segments = data.segments || [];
      for (const seg of segments) {
        results.push({
          startTime: this.secondsToTimestamp(seg.start),
          endTime: this.secondsToTimestamp(seg.end),
          speaker: "",
          text: seg.text?.trim() || "",
        });
      }
    }
    return results;
  }

  // ---- Volcengine BigModel ASR ----
  private async callVolcengineASR(
    audioUrls: string[], config: ASRConfig, hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const apiKey = config.apiKey || "";
    if (!apiKey) throw new Error("请配置火山引擎 API Key");
    const resourceId = config.resourceId || "volc.seedasr.auc";
    const baseUrl = config.apiUrl || "https://openspeech.bytedance.com/api/v3/auc/bigmodel";
    const results: TranscriptSegment[] = [];

    for (const url of audioUrls) {
      const enableSpeaker = config.enableSpeakerDiarization;
      const requestBody: Record<string, unknown> = {
        user: { uid: "豆包语音" },
        audio: { url, codec: "raw", rate: 16000, bits: 16, channel: 1 },
        request: {
          model_name: config.model || "bigmodel",
          enable_itn: true, enable_punc: false, enable_ddc: false,
          enable_speaker_info: enableSpeaker,
          show_utterances: true,
          vad_segment: false,
          enable_channel_split: false,
          sensitive_words_filter: "",
        },
      };
      if (hotWords.length > 0) {
        (requestBody.request as Record<string, unknown>).hotwords = hotWords.map((h) => h.word).join(",");
      }
      if (enableSpeaker) {
        (requestBody.request as Record<string, unknown>).ssd_version = "200";
      }

      const requestId = crypto.randomUUID();

      // ── Submit (using raw XMLHttpRequest to read response headers) ──
      const submitResp: { status: number; statusCode: string; text: string } = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `${baseUrl}/submit`);
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.setRequestHeader("x-api-key", apiKey);
        xhr.setRequestHeader("X-Api-Resource-Id", resourceId);
        xhr.setRequestHeader("X-Api-Request-Id", requestId);
        xhr.setRequestHeader("X-Api-Sequence", "-1");
        xhr.onload = () => resolve({
          status: xhr.status,
          statusCode: xhr.getResponseHeader("X-Api-Status-Code") || "",
          text: xhr.responseText,
        });
        xhr.onerror = () => reject(new Error(`火山引擎 Submit 请求失败 (resource_id=${resourceId})`));
        xhr.send(JSON.stringify(requestBody));
      });

      if (submitResp.status !== 200 || submitResp.statusCode !== "20000000") {
        throw new Error(`火山引擎 ASR 提交失败 (HTTP ${submitResp.status}, code=${submitResp.statusCode}): ${submitResp.text.substring(0, 300)}`);
      }

      // ── Poll for results ──
      let utterances: Array<Record<string, unknown>> = [];
      let pollCount = 0;
      for (; pollCount < 120; pollCount++) {
        await this.sleep(2000);

        const queryResp: { status: number; statusCode: string; text: string; data: any } = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", `${baseUrl}/query`);
          xhr.setRequestHeader("Content-Type", "application/json");
          xhr.setRequestHeader("x-api-key", apiKey);
          xhr.setRequestHeader("X-Api-Resource-Id", resourceId);
          xhr.setRequestHeader("X-Api-Request-Id", requestId);
          xhr.onload = () => {
            let data: any = {};
            try { data = JSON.parse(xhr.responseText); } catch { /* */ }
            resolve({
              status: xhr.status,
              statusCode: xhr.getResponseHeader("X-Api-Status-Code") || "",
              text: xhr.responseText,
              data,
            });
          };
          xhr.onerror = () => reject(new Error(`火山引擎 Query 请求失败`));
          xhr.send("{}");
        });

        const code = queryResp.statusCode;
        if (code === "20000000") {
          // Success
          utterances = queryResp.data.result?.utterances || queryResp.data.utterances || [];
          if (utterances.length === 0) {
            const fullText = queryResp.data.result?.text || queryResp.data.text || "";
            if (fullText) {
              const duration = queryResp.data.audio_info?.duration || 0;
              utterances = [{ text: fullText, start_time: 0, end_time: typeof duration === "number" ? duration : 0 }];
            }
          }
          break;
        } else if (code === "20000001" || code === "20000002") {
          // Processing or queued — continue polling
          continue;
        } else {
          // Error code
          throw new Error(`火山引擎 ASR 查询失败 (code=${code}): ${queryResp.text.substring(0, 300)}`);
        }
      }

      if (utterances.length === 0) {
        if (pollCount >= 120) {
          throw new Error(`火山引擎 ASR 任务超时 (requestId=${requestId}, 等待 4 分钟未完成)`);
        }
        results.push({ startTime: "00:00:00", endTime: "00:00:00", speaker: "", text: `（未检测到语音内容）` });
        continue;
      }

      // ── Speaker ID normalization ──
      const speakerIds = new Set<string>();
      for (const seg of utterances) {
        const sid = (seg.speaker ?? seg.speaker_id ?? "") as string;
        if (sid) speakerIds.add(sid);
      }
      const speakerMap = new Map<string, string>();
      Array.from(speakerIds).sort().forEach((sid, idx) => speakerMap.set(sid, String(idx + 1)));

      for (const seg of utterances) {
        const startMs = (seg.start_time ?? seg.start ?? 0) as number;
        const endMs = (seg.end_time ?? seg.end ?? 0) as number;
        const rawSpeaker = (seg.speaker ?? seg.speaker_id ?? "") as string;
        results.push({
          startTime: this.msToTimestamp(startMs),
          endTime: this.msToTimestamp(endMs),
          speaker: rawSpeaker ? `__ASR__${speakerMap.get(rawSpeaker) || rawSpeaker}` : "",
          text: (seg.text as string)?.trim() || "",
        });
      }
    }
    return results;
  }

  // ---- Aliyun DashScope ASR ----
  private async callAliyunDashScopeASR(
    audioUrls: string[], config: ASRConfig, _hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const apiKey = config.apiKey || "";
    if (!apiKey) throw new Error("请配置阿里云 DashScope API Key");

    const submitUrl = config.apiUrl || "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";
    const model = config.model || "fun-asr-flash-2026-06-15";
    const results: TranscriptSegment[] = [];

    for (const url of audioUrls) {
      const { status, data, text: respText } = await fetchJson(submitUrl, "POST", {
        model,
        input: { file_urls: [url] },
        parameters: {
          channel_id: [0],
          language_hints: [config.language || "zh"],
        },
      }, {
        "Authorization": `Bearer ${apiKey}`,
        "X-DashScope-Async": "enable",
      });

      if (status !== 200) {
        let errMsg = `阿里云 DashScope 提交失败 (HTTP ${status}): ${respText.substring(0, 500)}`;
        if (data.code === "Arrearage") errMsg = "阿里云 DashScope 账户欠费，请充值。";
        else if (data.message) errMsg = `阿里云错误 [${data.code}]: ${data.message}`;
        throw new Error(errMsg);
      }

      const taskId = data.output?.task_id;
      if (!taskId) throw new Error(`提交任务失败 (无 task_id): ${respText.substring(0, 500)}`);

      // Poll
      const queryUrl = `https://dashscope.aliyuncs.com/api/v1/tasks/${taskId}`;
      let transcriptionUrl = "";
      let pollCount = 0;
      for (; pollCount < 180; pollCount++) {
        await this.sleep(2000);
        const { data: qData } = await fetchJson(queryUrl, "GET", {}, {
          "Authorization": `Bearer ${apiKey}`,
          "X-DashScope-Async": "enable",
        });
        const output = qData.output || {};
        if (output.task_status === "SUCCEEDED") {
          const resultList = output.results || [];
          if (resultList.length > 0) transcriptionUrl = resultList[0].transcription_url || "";
          break;
        }
        if (output.task_status === "FAILED") {
          throw new Error(`阿里云 DashScope 转写失败: ${JSON.stringify(qData).substring(0, 500)}`);
        }
      }

      if (pollCount >= 180) throw new Error(`阿里云 DashScope 任务超时 (taskId=${taskId})`);
      if (!transcriptionUrl) {
        results.push({ startTime: "00:00:00", endTime: "00:00:00", speaker: "", text: `（未检测到语音内容）` });
        continue;
      }

      // Fetch result
      const { data: tData } = await fetchJson(transcriptionUrl, "GET", {}, {});
      const transcriptList = (tData.transcripts || []) as Array<Record<string, unknown>>;

      const speakerIds = new Set<string>();
      const allSentences: Array<Record<string, unknown>> = [];
      for (const ch of transcriptList) {
        const sentences = (ch.sentences || []) as Array<Record<string, unknown>>;
        for (const s of sentences) {
          const sid = String(s.speaker_id ?? "");
          if (sid) speakerIds.add(sid);
          allSentences.push(s);
        }
      }

      const speakerMap = new Map<string, string>();
      Array.from(speakerIds).sort().forEach((sid, idx) => speakerMap.set(sid, String(idx + 1)));

      for (const s of allSentences) {
        const beginMs = (s.begin_time ?? 0) as number;
        const endMs = (s.end_time ?? 0) as number;
        const rawSpeaker = String(s.speaker_id ?? "");
        results.push({
          startTime: this.msToTimestamp(beginMs),
          endTime: this.msToTimestamp(endMs),
          speaker: rawSpeaker ? `__ASR__${speakerMap.get(rawSpeaker) || rawSpeaker}` : "",
          text: (s.text as string)?.trim() || "",
        });
      }
    }
    return results;
  }

  // ---- Xunfei (iFlytek) ASR ----
  private async callXunfeiASR(
    audioUrls: string[], config: ASRConfig, hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const apiKey = config.apiKey || "";
    const secretKey = config.secretKey || "";
    const appId = config.appId || "";
    if (!apiKey || !secretKey || !appId) throw new Error("请配置讯飞 APPID、APIKey、APISecret");

    const baseUrl = config.apiUrl || "https://office-api-ist-dx.iflyaisol.com";
    const results: TranscriptSegment[] = [];

    for (const pathOrUrl of audioUrls) {
      const { buffer: audioBuffer, fileName } = await readLocalAudio(pathOrUrl);
      const fileSize = String(audioBuffer.byteLength);
      const xunfeiLang = this.mapXunfeiLanguage(config.language);

      const uploadParams = this.buildXunfeiParams(appId, apiKey);
      uploadParams.fileSize = fileSize;
      uploadParams.fileName = fileName;
      uploadParams.language = xunfeiLang;
      uploadParams.durationCheckDisable = "true";
      uploadParams.audioMode = "fileStream";
      if (hotWords.length > 0) {
        uploadParams.hotWord = hotWords.map((h) => h.word).join("|");
      }

      const uploadSignature = await this.xunfeiSign(secretKey, uploadParams);
      const uploadQs = Object.entries(uploadParams)
        .map(([k, v]) => `${k}=${this.urlEncodeJava(String(v))}`).join("&");
      const uploadUrl = `${baseUrl}/v2/upload?${uploadQs}`;

      const { status: upStatus, data: upData, text: upText } = await fetchBinary(
        uploadUrl, "POST", audioBuffer,
        { "Content-Type": "application/octet-stream", "signature": uploadSignature },
      );

      if (upStatus !== 200) throw new Error(`讯飞上传失败 HTTP ${upStatus}: ${upText.substring(0, 500)}`);

      const content = upData.content || upData;
      const orderId = content.orderId;
      if (!orderId) throw new Error(`讯飞上传失败 (无 orderId): ${upText.substring(0, 500)}`);

      // Poll for result
      let pollCount = 0;
      let orderResult = "";
      for (; pollCount < 300; pollCount++) {
        await this.sleep(2000);
        const queryParams = this.buildXunfeiParams(appId, apiKey);
        queryParams.orderId = orderId;
        queryParams.resultType = "transfer";
        const querySignature = await this.xunfeiSign(secretKey, queryParams);
        const queryQs = Object.entries(queryParams)
          .map(([k, v]) => `${k}=${this.urlEncodeJava(String(v))}`).join("&");
        const queryUrl = `${baseUrl}/v2/getResult?${queryQs}`;

        const { status: qStatus, data: qData } = await fetchJson(queryUrl, "GET", {}, {
          "Content-Type": "application/json",
          "signature": querySignature,
        });

        if (qStatus !== 200) continue;
        const qContent = qData.content || qData;
        if (qContent.orderInfo?.status === 4) {
          orderResult = qContent.orderResult || "";
          break;
        }
        if (qContent.orderInfo?.status === -1 || qContent.orderInfo?.failType > 0) {
          throw new Error(`讯飞转写失败 (orderId=${orderId})`);
        }
      }

      if (pollCount >= 300) throw new Error(`讯飞任务超时 (orderId=${orderId})`);
      if (!orderResult) {
        results.push({ startTime: "00:00:00", endTime: "00:00:00", speaker: "", text: `（未检测到语音内容）` });
        continue;
      }

      // Parse result
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(orderResult); } catch { parsed = {}; }

      const lattice = (parsed.lattice || []) as Array<Record<string, unknown>>;
      const allWords: Array<{ text: string; beginMs: number; endMs: number }> = [];

      for (const lat of lattice) {
        const json1best = (lat.json_1best || "") as string;
        if (!json1best) continue;
        let rtData: Record<string, unknown>;
        try { rtData = JSON.parse(json1best); } catch { continue; }
        const st = (rtData.st || {}) as Record<string, unknown>;
        const rt = (st.rt || []) as Array<Record<string, unknown>>;
        for (const r of rt) {
          const ws = (r.ws || []) as Array<Record<string, unknown>>;
          for (const w of ws) {
            const cw = (w.cw || []) as Array<Record<string, unknown>>;
            const wordText = cw.map((c) => String(c.w || "")).join("");
            if (!wordText) continue;
            allWords.push({ text: wordText, beginMs: Number(w.wb || 0), endMs: Number(w.we || 0) });
          }
        }
      }

      // Merge words into sentences
      const punctuation = new Set(["。", "！", "？", "，", "、", ".", "!", "?", ","]);
      let currentSentence = "";
      let sentenceBegin = allWords[0]?.beginMs || 0;
      let sentenceEnd = 0;

      for (let i = 0; i < allWords.length; i++) {
        const w = allWords[i];
        currentSentence += w.text;
        sentenceEnd = w.endMs;
        const isPause = i < allWords.length - 1 && (allWords[i + 1].beginMs - w.endMs) > 1000;
        const isPunctEnding = punctuation.has(w.text);
        if ((isPunctEnding || isPause || i === allWords.length - 1) && currentSentence.trim()) {
          results.push({
            startTime: this.msToTimestamp(sentenceBegin),
            endTime: this.msToTimestamp(sentenceEnd),
            speaker: "",
            text: currentSentence.trim(),
          });
          currentSentence = "";
          if (i < allWords.length - 1) sentenceBegin = allWords[i + 1].beginMs;
        }
      }
    }
    return results;
  }

  private buildXunfeiParams(appId: string, apiKey: string): Record<string, string> {
    const now = new Date();
    const offset = -now.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    const tz = `${sign}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}${String(Math.abs(offset) % 60).padStart(2, "0")}`;
    const dateTime = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}${tz}`;
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let random = "";
    for (let i = 0; i < 16; i++) random += chars[Math.floor(Math.random() * chars.length)];
    return { appId, accessKeyId: apiKey, dateTime, signatureRandom: random };
  }

  private urlEncodeJava(val: string): string {
    return encodeURIComponent(val)
      .replace(/%20/g, "+")
      .replace(/[!'()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  }

  private mapXunfeiLanguage(lang: string): string {
    if (!lang || lang === "auto") return "autodialect";
    if (lang.startsWith("zh")) return "autodialect";
    if (lang.startsWith("en")) return "autominor";
    return "autodialect";
  }

  private async xunfeiSign(secret: string, params: Record<string, string>): Promise<string> {
    const sorted = Object.keys(params).filter((k) => k !== "signature").sort();
    const parts: string[] = [];
    for (const key of sorted) {
      const val = params[key];
      if (val) parts.push(`${key}=${this.urlEncodeJava(val)}`);
    }
    return hmacSha1Base64(secret, parts.join("&"));
  }

  // ---- Tencent Cloud ASR ----
  private async tencentSign(
    secretId: string, secretKey: string, action: string, payload: string, region: string,
  ): Promise<Record<string, string>> {
    const service = "asr";
    const host = "asr.tencentcloudapi.com";
    const version = "2019-06-14";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const algorithm = "TC3-HMAC-SHA256";

    const canonicalURI = "/";
    const canonicalQueryString = "";
    const canonicalHeaders = `content-type:application/json\nhost:${host}\n`;
    const signedHeaders = "content-type;host";
    const hashedPayload = await sha256Hex(payload);
    const canonicalRequest = `POST\n${canonicalURI}\n${canonicalQueryString}\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`;

    const date = new Date(Number(timestamp) * 1000).toISOString().split("T")[0];
    const credentialScope = `${date}/${service}/tc3_request`;
    const hashedCanonicalRequest = await sha256Hex(canonicalRequest);
    const stringToSign = `${algorithm}\n${timestamp}\n${credentialScope}\n${hashedCanonicalRequest}`;

    const kDate = hexToBytes(await hmacSha256Hex(`TC3${secretKey}`, date));
    const kService = new Uint8Array(await hmacSha256(kDate.buffer as ArrayBuffer, service));
    const kSigning = new Uint8Array(await hmacSha256(kService.buffer as ArrayBuffer, "tc3_request"));
    const signature = await hmacSha256Hex(kSigning.buffer as ArrayBuffer, stringToSign);

    const authorization = `${algorithm} Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return {
      "Authorization": authorization,
      "Content-Type": "application/json",
      "X-TC-Action": action,
      "X-TC-Version": version,
      "X-TC-Timestamp": timestamp,
      "X-TC-Region": region,
    };
  }

  private async callTencentASR(
    audioUrls: string[], config: ASRConfig, hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const secretId = config.apiKey || "";
    const secretKey = config.secretKey || "";
    if (!secretId || !secretKey) throw new Error("请配置腾讯云 SecretId 和 SecretKey");

    const endpoint = config.apiUrl || "https://asr.tencentcloudapi.com";
    const engineModel = config.model || "16k_zh";
    const region = "ap-guangzhou";
    const results: TranscriptSegment[] = [];

    for (const url of audioUrls) {
      const submitBody: Record<string, unknown> = {
        EngineModelType: engineModel,
        ChannelNum: 1, ResTextFormat: 3, SourceType: 0, Url: url,
        SpeakerDiarization: config.enableSpeakerDiarization ? 1 : 0,
      };
      if (hotWords.length > 0) {
        submitBody.HotwordList = hotWords.map((h) => `${h.word}|${h.weight || 5}`).join(",");
      }
      const submitPayload = JSON.stringify(submitBody);
      const submitHeaders = await this.tencentSign(secretId, secretKey, "CreateRecTask", submitPayload, region);

      const { status: subStatus, data: subData, text: subText } = await fetchJson(
        endpoint, "POST", JSON.parse(submitPayload), submitHeaders,
      );
      if (subStatus !== 200) throw new Error(`腾讯云 ASR 提交失败 HTTP ${subStatus}: ${subText.substring(0, 500)}`);

      const response = subData.Response;
      if (response.Error) throw new Error(`腾讯云 API 错误 [${response.Error.Code}]: ${response.Error.Message}`);

      const taskId: number = response.Data?.TaskId;
      if (!taskId) throw new Error(`腾讯云提交失败 (无 TaskId)`);

      // Poll
      let pollCount = 0;
      let resultDetail: any[] | null = null;
      for (; pollCount < 180; pollCount++) {
        await this.sleep(2000);
        const queryPayload = JSON.stringify({ TaskId: taskId });
        const queryHeaders = await this.tencentSign(secretId, secretKey, "DescribeTaskStatus", queryPayload, region);
        const { status: qStatus, data: qData } = await fetchJson(
          endpoint, "POST", JSON.parse(queryPayload), queryHeaders,
        );
        if (qStatus !== 200) continue;
        const qResponse = qData.Response;
        if (qResponse.Error) continue;
        if (qResponse.Data?.Status === 2) {
          resultDetail = qResponse.Data?.ResultDetail || null;
          break;
        }
        if (qResponse.Data?.Status === 3) {
          throw new Error(`腾讯云转写失败 (TaskId=${taskId})`);
        }
      }

      if (pollCount >= 180) throw new Error(`腾讯云任务超时 (TaskId=${taskId})`);
      const sentenceList = resultDetail || [];

      if (sentenceList.length > 0) {
        const speakerIds = new Set<string>();
        for (const s of sentenceList) {
          const sid = s.SpeakerId;
          if (sid !== undefined && sid !== null && sid !== -1) speakerIds.add(String(sid));
        }
        const speakerMap = new Map<string, string>();
        Array.from(speakerIds).sort().forEach((sid, idx) => speakerMap.set(sid, String(idx + 1)));

        for (const s of sentenceList) {
          const beginMs = (s.StartMs || s.BeginTime || 0) as number;
          const endMs = (s.EndMs || s.EndTime || 0) as number;
          const rawSpeaker = s.SpeakerId !== undefined && s.SpeakerId !== -1 ? String(s.SpeakerId) : "";
          const text = String(s.FinalSentence || s.WrittenText || s.Text || "").trim();
          if (!text) continue;
          results.push({
            startTime: this.msToTimestamp(beginMs),
            endTime: this.msToTimestamp(endMs),
            speaker: rawSpeaker ? `__ASR__${speakerMap.get(rawSpeaker) || rawSpeaker}` : "",
            text,
          });
        }
      } else {
        results.push({ startTime: "00:00:00", endTime: "00:00:00", speaker: "", text: `（未检测到语音内容）` });
      }
    }
    return results;
  }

  // ---- Baidu ASR ----
  private async callBaiduASR(
    audioUrls: string[], config: ASRConfig, _hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const apiKey = config.apiKey || "";
    const secretKey = config.secretKey || "";
    if (!apiKey || !secretKey) throw new Error("请配置百度云 API Key 和 Secret Key");

    const pid = config.model || "80001";
    const format = this.detectAudioFormat(audioUrls[0] || "");
    const results: TranscriptSegment[] = [];

    // Get access token
    const tokenUrl = `https://aip.baidubce.com/oauth/2.0/token?grant_type=client_credentials&client_id=${encodeURIComponent(apiKey)}&client_secret=${encodeURIComponent(secretKey)}`;
    const { data: tokenData, text: tokenText } = await fetchJson(tokenUrl, "GET", {});
    const accessToken = tokenData.access_token;
    if (!accessToken) throw new Error(`获取百度 access_token 失败: ${tokenText.substring(0, 300)}`);

    for (const url of audioUrls) {
      const submitBody: Record<string, unknown> = {
        speech_url: url, format, rate: 16000, pid: Number(pid),
      };
      const { data: subData, text: subText } = await fetchJson(
        `https://aip.baidubce.com/rpc/2.0/aasr/v1/create?access_token=${accessToken}`,
        "POST", submitBody,
      );

      if (subData.error_code && subData.error_code !== 0) {
        throw new Error(`百度云 ASR 提交失败 [error_code=${subData.error_code}]: ${subData.error_msg || subText.substring(0, 300)}`);
      }
      const taskId: string = subData.task_id;
      if (!taskId) throw new Error(`百度云提交失败 (无 task_id): ${subText.substring(0, 500)}`);

      // Poll
      let pollCount = 0;
      let taskResult: Record<string, unknown> | null = null;
      for (; pollCount < 300; pollCount++) {
        await this.sleep(2000);
        const { data: qData } = await fetchJson(
          `https://aip.baidubce.com/rpc/2.0/aasr/v1/query?access_token=${accessToken}`,
          "POST", { task_ids: [taskId] },
        );
        if (qData.error_code && qData.error_code !== 0) continue;
        const tasksInfo = qData.tasks_info || [];
        if (tasksInfo.length === 0) continue;
        const info = tasksInfo[0];
        if (info.task_status === "Success") { taskResult = (info.task_result || {}) as Record<string, unknown>; break; }
        if (info.task_status === "Failed") throw new Error(`百度云转写失败 (taskId=${taskId})`);
      }

      if (pollCount >= 300) throw new Error(`百度云任务超时 (taskId=${taskId})`);
      if (!taskResult) {
        results.push({ startTime: "00:00:00", endTime: "00:00:00", speaker: "", text: `（未检测到语音内容）` });
        continue;
      }

      const detailedResult = (taskResult.detailed_result || []) as Array<Record<string, unknown>>;
      if (detailedResult.length === 0) {
        const resultArr = (taskResult.result || []) as string[];
        const fullText = resultArr.join("\n").trim();
        results.push({
          startTime: "00:00:00", endTime: "00:00:00", speaker: "",
          text: fullText || `（转写结果为空）`,
        });
      } else {
        for (const s of detailedResult) {
          const beginMs = (s.begin_time || 0) as number;
          const endMs = (s.end_time || 0) as number;
          const resArr = (s.res || []) as string[];
          const text = resArr.join("").trim();
          if (!text) continue;
          results.push({
            startTime: this.msToTimestamp(beginMs),
            endTime: this.msToTimestamp(endMs),
            speaker: "",
            text,
          });
        }
      }
    }
    return results;
  }

  // ---- Huawei Cloud ASR ----
  private async huaweiSign(
    ak: string, sk: string, method: string, path: string, query: string, body: string, baseUrl: string,
  ): Promise<Record<string, string>> {
    const algorithm = "SDK-HMAC-SHA256";
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const timestamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
    const host = new URL(baseUrl).hostname;

    let canonicalURI = path.split("/").map((seg) => encodeURIComponent(seg)).join("/");
    if (!canonicalURI.endsWith("/")) canonicalURI += "/";

    const signedHeaders = "content-type;host;x-sdk-date";
    const emptyBodyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const hashedBody = body ? await sha256Hex(body) : emptyBodyHash;

    const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-sdk-date:${timestamp}\n`;
    const canonicalRequest = [method, canonicalURI, query, canonicalHeaders, signedHeaders, hashedBody].join("\n");
    const hashedCanonicalRequest = await sha256Hex(canonicalRequest);
    const stringToSign = [algorithm, timestamp, hashedCanonicalRequest].join("\n");

    const signature = await hmacSha256Hex(sk, stringToSign);
    const authorization = `${algorithm} Access=${ak}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return {
      "Authorization": authorization,
      "X-Sdk-Date": timestamp,
      "host": host,
      "Content-Type": "application/json",
    };
  }

  private async callHuaweiASR(
    audioUrls: string[], config: ASRConfig, _hotWords: { word: string; weight?: number }[],
  ): Promise<TranscriptSegment[]> {
    const ak = config.apiKey || "";
    const sk = config.secretKey || "";
    const projectId = config.appId || "";
    if (!ak || !sk || !projectId) throw new Error("请配置华为云 Access Key、Secret Key 和 Project ID");

    const baseUrl = config.apiUrl || "https://sis-ext.cn-north-4.myhuaweicloud.com";
    const property = config.model || "chinese_16k_conversation";
    const results: TranscriptSegment[] = [];

    for (const url of audioUrls) {
      const submitPath = `/v1/${projectId}/asr/transcriber/jobs`;
      const submitBody = JSON.stringify({
        config: { audio_format: "auto", property, add_punc: "yes" },
        data_url: url,
      });

      const submitHeaders = await this.huaweiSign(ak, sk, "POST", submitPath, "", submitBody, baseUrl);
      const { status: subStatus, data: subData, text: subText } = await fetchJson(
        `${baseUrl}${submitPath}`, "POST", JSON.parse(submitBody), submitHeaders,
      );

      if (subStatus !== 200) throw new Error(`华为云 SIS 提交失败 HTTP ${subStatus}: ${subText.substring(0, 500)}`);
      if (subData.error_code) throw new Error(`华为云 SIS 错误 [${subData.error_code}]: ${subData.error_msg}`);

      const jobId: string = subData.job_id;
      if (!jobId) throw new Error(`华为云提交失败 (无 job_id)`);

      // Poll
      let pollCount = 0;
      let segments: Array<Record<string, unknown>> = [];
      for (; pollCount < 300; pollCount++) {
        await this.sleep(2000);
        const queryPath = `/v1/${projectId}/asr/transcriber/jobs/${jobId}`;
        const queryHeaders = await this.huaweiSign(ak, sk, "GET", queryPath, "", "", baseUrl);
        const { status: qStatus, data: qData } = await fetchJson(
          `${baseUrl}${queryPath}`, "GET", {}, queryHeaders,
        );
        if (qStatus !== 200) continue;
        if (qData.status === "FINISHED") { segments = qData.segments || []; break; }
        if (qData.status === "ERROR") throw new Error(`华为云转写失败 (jobId=${jobId})`);
      }

      if (pollCount >= 300) throw new Error(`华为云任务超时 (jobId=${jobId})`);

      if (segments.length === 0) {
        results.push({ startTime: "00:00:00", endTime: "00:00:00", speaker: "", text: `（未检测到语音内容）` });
      } else {
        for (const seg of segments) {
          const startMs = (seg.start_time || 0) as number;
          const endMs = (seg.end_time || 0) as number;
          const result = (seg.result || {}) as Record<string, unknown>;
          const text = String(result.text || "").trim();
          if (!text) continue;
          const analysisInfo = (result.analysis_info || {}) as Record<string, unknown>;
          const role = String(analysisInfo.role || "");
          const speakerLabel = role === "agent" ? "客服" : role === "user" ? "用户" : "";
          results.push({
            startTime: this.msToTimestamp(startMs),
            endTime: this.msToTimestamp(endMs),
            speaker: speakerLabel ? `__ASR__${speakerLabel}` : "",
            text,
          });
        }
      }
    }
    return results;
  }

  // ---- Audio format detection ----
  private detectAudioFormat(url: string): string {
    const lower = url.toLowerCase();
    if (lower.endsWith(".mp3")) return "mp3";
    if (lower.endsWith(".wav")) return "wav";
    if (lower.endsWith(".m4a")) return "m4a";
    if (lower.endsWith(".flac")) return "flac";
    if (lower.endsWith(".ogg")) return "ogg";
    if (lower.endsWith(".aac")) return "aac";
    if (lower.endsWith(".webm")) return "webm";
    return "mp3";
  }

  // ---- Speaker Diarization ----
  private async runSpeakerDiarization(
    segments: TranscriptSegment[],
    config: SpeakerDiarizationConfig,
    voiceprintLibrary: VoiceprintEntry[],
    audioFilePaths: string[],
  ): Promise<TranscriptSegment[]> {
    let labeled: TranscriptSegment[];
    const hasAsrSpeakers = segments.some((s) => s.speaker.startsWith("__ASR__"));

    if (hasAsrSpeakers) {
      labeled = segments.map((s) => {
        if (s.speaker.startsWith("__ASR__")) {
          const code = s.speaker.replace("__ASR__", "");
          return { ...s, speaker: `speaker_${code}` };
        }
        return { ...s, speaker: s.speaker || "" };
      });
    } else if (config.enabled) {
      labeled = this.builtinSpeakerDiarization(segments);
    } else {
      labeled = segments.map((s) => ({ ...s, speaker: s.speaker || "" }));
    }

    // Voiceprint service (deferred — requires local ffmpeg service)
    const shouldRunVoiceprint = config.enabled && config.autoVoiceprint && config.customEndpoint;
    if (shouldRunVoiceprint) {
      const pathSampleLib = voiceprintLibrary.some((v) => v.audioSamplePath);
      if (pathSampleLib) {
        try {
          labeled = await this.callVoiceprintService(labeled, config, voiceprintLibrary, audioFilePaths);
        } catch (e) {
          Zotero.logError("声纹识别服务调用失败: " + e);
        }
      }
    }

    // Map voiceprint IDs to names
    if (voiceprintLibrary.length > 0) {
      labeled = labeled.map((s) => {
        const vp = voiceprintLibrary.find((v) => v.id === s.speaker);
        return vp ? { ...s, speaker: vp.name } : s;
      });
    }

    // Convert internal speaker_N to display names
    labeled = labeled.map((s) => {
      const m = s.speaker.match(/^speaker_(\d+)$/);
      if (m) return { ...s, speaker: `说话人${m[1]}` };
      return s;
    });

    return labeled;
  }

  private builtinSpeakerDiarization(segments: TranscriptSegment[]): TranscriptSegment[] {
    let currentSpeaker = 0;
    const speakerNames = ["1", "2", "3", "4"];
    let consecutiveCount = 0;
    return segments.map((s, i) => {
      if (i > 0) {
        const prevText = segments[i - 1].text || "";
        const currText = s.text || "";
        const prevEndsPunct = /[。？！?！\.]$/.test(prevText.trim());
        const prevEndSec = this.timestampToSeconds(segments[i - 1].endTime || "00:00:00");
        const currStartSec = this.timestampToSeconds(s.startTime || "00:00:00");
        const gap = currStartSec - prevEndSec;
        const lenRatio = Math.max(currText.length, 1) / Math.max(prevText.length, 1);
        const prevIsQuestion = /[？?]$/.test(prevText.trim());
        const currStartsConversational = /^(我|你|那|这|嗯|啊|哦|不|对|是|好|可|但|就|也|还|都)/.test(currText.trim());

        const shouldSwitch = prevEndsPunct || gap > 1.0 || lenRatio > 2.5 ||
          lenRatio < 0.4 || consecutiveCount > 2 || prevIsQuestion ||
          (currStartsConversational && gap > 0.3);

        if (shouldSwitch) {
          currentSpeaker = (currentSpeaker + 1) % speakerNames.length;
          consecutiveCount = 0;
        }
      }
      consecutiveCount++;
      return { ...s, speaker: `speaker_${speakerNames[currentSpeaker]}` };
    });
  }

  private async callVoiceprintService(
    segments: TranscriptSegment[],
    config: SpeakerDiarizationConfig,
    voiceprintLibrary: VoiceprintEntry[],
    localAudioPaths: string[],
  ): Promise<TranscriptSegment[]> {
    const baseUrl = config.customEndpoint!.replace(/\/$/, "");
    const endpoint = `${baseUrl}/v1/speaker/identify`;

    const speakerGroups = new Map<string, { starts: number[]; ends: number[] }>();
    for (const seg of segments) {
      const spk = seg.speaker || "unknown";
      if (!speakerGroups.has(spk)) speakerGroups.set(spk, { starts: [], ends: [] });
      const group = speakerGroups.get(spk)!;
      group.starts.push(this.timestampToSeconds(seg.startTime));
      group.ends.push(this.timestampToSeconds(seg.endTime));
    }

    const speakerSegments = Array.from(speakerGroups.entries()).map(([speakerId, group]) => ({
      speaker_id: speakerId,
      starts: group.starts,
      ends: group.ends,
    }));

    const vpLibrary = voiceprintLibrary
      .filter((v) => v.audioSamplePath)
      .map((v) => ({
        name: v.name,
        audio_path: v.audioSamplePath!,
      }));

    if (vpLibrary.length === 0) return segments;

    // Enroll voiceprints
    const enrollUrl = `${baseUrl}/v1/speaker/enroll`;
    for (const vp of vpLibrary) {
      try {
        const params = `name=${encodeURIComponent(vp.name)}&audio_path=${encodeURIComponent(vp.audio_path)}`;
        await fetchJson(`${enrollUrl}?${params}`, "POST", {}, {});
      } catch { /* non-blocking */ }
    }

    const headers: Record<string, string> = config.apiKey ? { "Authorization": `Bearer ${config.apiKey}` } : {};
    const { data } = await fetchJson(endpoint, "POST", {
      audio_file: localAudioPaths[0],
      speaker_segments: speakerSegments,
      voiceprint_library: vpLibrary,
    }, headers);

    if (data.error) throw new Error(`声纹识别服务错误: ${data.error}`);

    const labels: Record<string, string> = data.labels || {};
    return segments.map((s) => {
      const name = labels[s.speaker];
      return name && name !== "未知说话人" ? { ...s, speaker: name } : s;
    });
  }

  async checkVoiceprintService(endpoint: string): Promise<boolean> {
    if (!endpoint) return false;
    try {
      const baseUrl = endpoint.replace(/\/$/, "");
      const { status, data } = await fetchJson(`${baseUrl}/v1/speaker/list`, "GET", {});
      return status === 200 && Array.isArray(data.speakers);
    } catch {
      return false;
    }
  }

  // ---- LLM Summarization ----
  private async runLLMSummarization(
    transcript: TranscriptSegment[],
    config: LLMConfig,
    template: SummaryTemplate,
  ): Promise<{ summary: string; keywords: string[]; actionItems: string[] }> {
    const transcriptText = transcript
      .map((s) => `[${s.startTime}] ${s.speaker}: ${s.text}`)
      .join("\n\n");

    const systemPrompt = template.systemPrompt;
    const userPrompt = `请根据以下转录内容生成总结:\n\n${transcriptText}`;

    let summaryText = "";
    switch (config.provider) {
      case "anthropic":
        summaryText = await this.callAnthropic(config, systemPrompt, userPrompt);
        break;
      case "openai": case "zhipu": case "deepseek": case "minimax":
      case "google": case "aliyun": case "baidu": case "bytedance":
      case "tencent": case "huawei": case "moonshot": case "xunfei":
      case "mistral": case "meta": case "custom":
        if (config.apiFormat === "anthropic") {
          summaryText = await this.callAnthropic(config, systemPrompt, userPrompt);
        } else {
          summaryText = await this.callOpenAICompatible(config, systemPrompt, userPrompt);
        }
        break;
      default:
        throw new Error(`不支持的 LLM 提供商: ${config.provider}`);
    }

    const keywords = this.extractKeywords(summaryText);
    const actionItems = this.extractActionItems(summaryText);
    return { summary: summaryText, keywords, actionItems };
  }

  private async callAnthropic(config: LLMConfig, systemPrompt: string, userPrompt: string): Promise<string> {
    let url = config.apiUrl || "https://api.anthropic.com/v1/messages";
    if (!url.endsWith("/messages")) url = url.replace(/\/$/, "") + "/v1/messages";
    const isOfficial = url.includes("api.anthropic.com");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isOfficial) {
      headers["x-api-key"] = config.apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else {
      headers["Authorization"] = `Bearer ${config.apiKey}`;
    }

    const { status, data, text } = await fetchJson(url, "POST", {
      model: config.model || "claude-3-5-haiku-latest",
      max_tokens: config.maxTokens || 4096,
      temperature: config.temperature ?? 0.7,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }, headers, 300000); // 5 min timeout for long transcripts

    if (status !== 200) {
      Zotero.logError(`SNCG Anthropic: HTTP ${status}: ${text.substring(0, 500)}`);
      throw new Error(`LLM 请求失败 [${url}] HTTP ${status}: ${text.substring(0, 500)}`);
    }
    const reply = data.content?.[0]?.text || data.choices?.[0]?.message?.content || "";
    if (!reply) Zotero.logError(`SNCG Anthropic: empty reply, data keys: ${Object.keys(data).join(",")}`);
    return reply;
  }

  private async callOpenAICompatible(config: LLMConfig, systemPrompt: string, userPrompt: string): Promise<string> {
    let url = config.apiUrl || "https://api.openai.com/v1/chat/completions";
    if (!url.endsWith("/chat/completions")) url = url.replace(/\/$/, "") + "/chat/completions";

    const { status, data, text } = await fetchJson(url, "POST", {
      model: config.model || "gpt-4o-mini",
      max_tokens: config.maxTokens || 4096,
      temperature: config.temperature ?? 0.7,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }, {
      "Authorization": `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    }, 300000); // 5 min timeout for long transcripts

    if (status !== 200) {
      Zotero.logError(`SNCG OpenAI-compat: HTTP ${status}: ${text.substring(0, 500)}`);
      throw new Error(`LLM 请求失败 [${url}] HTTP ${status}: ${text.substring(0, 500)}`);
    }
    const reply = data.choices?.[0]?.message?.content || data.content?.[0]?.text || "";
    if (!reply) Zotero.logError(`SNCG OpenAI-compat: empty reply, data keys: ${Object.keys(data).join(",")}`);
    return reply;
  }

  async callLLM(config: LLMConfig, systemPrompt: string, userPrompt: string): Promise<string> {
    if (config.provider === "anthropic" || (config.provider === "custom" && config.apiFormat === "anthropic")) {
      return this.callAnthropic(config, systemPrompt, userPrompt);
    }
    return this.callOpenAICompatible(config, systemPrompt, userPrompt);
  }

  async matchVoiceprints(
    audioFilePath: string,
    speakerSegments: Array<{ speaker_id: string; starts: number[]; ends: number[] }>,
    voiceprintLibrary: VoiceprintEntry[],
    endpoint: string,
    apiKey?: string,
  ): Promise<Record<string, string>> {
    const baseUrl = endpoint.replace(/\/$/, "");
    const vpLibrary = voiceprintLibrary
      .filter((v) => v.audioSamplePath)
      .map((v) => ({ name: v.name, audio_path: v.audioSamplePath! }));

    if (vpLibrary.length === 0) throw new Error("声纹库中没有带样本音频的说话人");

    // Enroll
    const enrollUrl = `${baseUrl}/v1/speaker/enroll`;
    for (const vp of vpLibrary) {
      try {
        await fetchJson(`${enrollUrl}?name=${encodeURIComponent(vp.name)}&audio_path=${encodeURIComponent(vp.audio_path)}`, "POST", {}, {});
      } catch { /* non-blocking */ }
    }

    const headers: Record<string, string> = apiKey ? { "Authorization": `Bearer ${apiKey}` } : {};
    const { data } = await fetchJson(`${baseUrl}/v1/speaker/identify`, "POST", {
      audio_file: audioFilePath,
      speaker_segments: speakerSegments,
      voiceprint_library: vpLibrary,
    }, headers);

    if (data.error) throw new Error(`声纹识别服务错误: ${data.error}`);

    const labels: Record<string, string> = data.labels || {};
    const allUnknown = Object.values(labels).every((n) => n === "未知说话人");
    if (allUnknown && Object.keys(labels).length > 0) {
      throw new Error(`声纹识别服务未能匹配任何说话人。请检查声纹样本路径和服务状态。`);
    }
    return labels;
  }

  async transcribeOnly(
    audioPaths: string[],
    asrConfig: ASRConfig,
    speakerConfig: SpeakerDiarizationConfig,
    voiceprintLibrary: VoiceprintEntry[],
    hotWords: Array<{ word: string; weight?: number }>,
  ): Promise<TranscriptSegment[]> {
    const rawTranscript = await this.runASR(audioPaths, asrConfig, hotWords);
    const transcript = await this.runSpeakerDiarization(rawTranscript, speakerConfig, voiceprintLibrary, audioPaths);
    this.lastTranscript = transcript;
    return transcript;
  }

  async summarizeOnly(
    transcript: TranscriptSegment[],
    llmConfig: LLMConfig,
    templateType: TemplateType,
    customPrompt?: string,
  ): Promise<{ summary: string; keywords: string[]; actionItems: string[] }> {
    let template = getTemplate(templateType);
    if (templateType === "custom" && customPrompt) {
      template = {
        type: "custom", name: "自定义模板", description: "用户自定义 Prompt",
        systemPrompt: customPrompt, outputFormat: "",
      };
    }
    if (!template) throw new Error("未找到指定的总结模板");
    this.lastTranscript = transcript;
    return this.runLLMSummarization(transcript, llmConfig, template);
  }

  // ffmpeg cutting requires external ffmpeg binary — not available in Zotero sandbox
  cutAudioSegment(audioPath: string, startSec: number, durationSec: number, outputPath: string): void {
    throw new Error(
      "ffmpeg 音频截取需要系统安装 ffmpeg。请确保 ffmpeg 在 PATH 中可用，然后手动运行:\n" +
      `ffmpeg -y -i "${audioPath}" -ss ${startSec} -t ${durationSec} -ar 16000 -ac 1 -sample_fmt s16 "${outputPath}"`
    );
  }

  // ---- Keyword & action item extraction ----
  private extractKeywords(text: string): string[] {
    const keywords = new Set<string>();
    const patterns = [
      /\*\*([^*]+)\*\*/g,
      /关键词[：:]\s*([^\n]+)/g,
      /`([^`]+)`/g,
    ];
    for (const pattern of patterns) {
      for (const m of text.matchAll(pattern)) {
        const parts = m[1].split(/[,，、;；]/);
        for (const p of parts) {
          const trimmed = p.trim();
          if (trimmed.length > 0 && trimmed.length < 50) keywords.add(trimmed);
        }
      }
    }
    return Array.from(keywords).slice(0, 20);
  }

  private extractActionItems(text: string): string[] {
    const items: string[] = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("- [ ]") || trimmed.startsWith("- []")) {
        items.push(trimmed.replace(/^-\s*\[?\s*\]?\s*/, ""));
      }
      if (trimmed.startsWith("待办") || trimmed.startsWith("TODO") || trimmed.startsWith("任务")) {
        const content = trimmed.replace(/^(待办事项?|TODO|任务)[：:]\s*/, "");
        if (content) items.push(content);
      }
    }
    return items;
  }

  // ---- Utility ----
  private msToTimestamp(totalMs: number): string {
    return this.secondsToTimestamp(totalMs / 1000);
  }

  private secondsToTimestamp(totalSeconds: number): string {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = Math.floor(totalSeconds % 60);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  timestampToSeconds(ts: string): number {
    const parts = ts.split(":");
    return parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseFloat(parts[2]);
  }

  private calcDuration(segments: TranscriptSegment[]): number {
    if (segments.length === 0) return 0;
    const last = segments[segments.length - 1];
    const match = last.endTime.match(/(\d+):(\d+):(\d+)/);
    if (match) return parseInt(match[1]) * 3600 + parseInt(match[2]) * 60 + parseInt(match[3]);
    return segments.length * 5;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

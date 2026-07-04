/// <reference types="zotero-types" />

export interface AudioAttachment {
  id: number;
  title: string;
  filename: string;
  url: string;
  localPath: string;
  mimeType: string;
  fileSize: number;
  /** Source note title if extracted from Markdown note */
  sourceNote?: string;
}

const AUDIO_EXTS = [".mp3", ".wav", ".m4a", ".flac", ".ogg", ".wma", ".aac", ".webm"];
const AUDIO_MIMES = ["audio/mpeg", "audio/mp3", "audio/wav", "audio/mp4", "audio/m4a", "audio/flac", "audio/ogg", "audio/x-wav", "audio/aac", "audio/webm"];

// Match audio URLs in Markdown — mirrors Obsidian plugin patterns
const AUDIO_EXT_PATTERN = "(?:mp3|wav|m4a|flac|ogg|wma|aac|webm)";
const AUDIO_URL_RE = /audio_url:\s*["']?([^\s"'\n]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm))["']?/gi;
const BARE_MP3_URL_RE = /https?:\/\/[^\s<>"{}|\\^`\[\]]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm)/gi;
const MD_LINK_RE = /\[([^\]]*)\]\(([^)]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm))\)/gi;
const EMBED_RE = /!\[\[([^\]]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm))\]\]/gi;
const HTML_AUDIO_RE = /<audio[^>]+src=["']([^"']+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm))["']/gi;

/**
 * Find all audio attachments for a given Zotero item (direct MP3/WAV attachments).
 */
export function findAudioAttachments(item: Zotero.Item): AudioAttachment[] {
  const results: AudioAttachment[] = [];

  try {
    const attachmentIds = item.getAttachments();
    if (!attachmentIds || attachmentIds.length === 0) return results;

    for (const attId of attachmentIds) {
      const att = Zotero.Items.get(attId);
      if (!att || !att.isAttachment()) continue;

      const filename = (att.getField("filename") || "").trim();
      const url = (att.getField("url") || "").trim();
      const mimeType = (att.getField("mimeType") || "").trim();

      const lowerName = filename.toLowerCase();
      const extMatch = AUDIO_EXTS.some((ext) => lowerName.endsWith(ext));
      const lowerUrl = url.toLowerCase();
      const urlExtMatch = AUDIO_EXTS.some((ext) => lowerUrl.endsWith(ext));
      const mimeMatch = AUDIO_MIMES.some((m) => mimeType.toLowerCase().startsWith(m) || mimeType.toLowerCase() === m);

      if (extMatch || urlExtMatch || mimeMatch) {
        results.push({
          id: att.id,
          title: att.getField("title") || filename || "Untitled Audio",
          filename,
          url,
          localPath: att.getFilePath() || "",
          mimeType,
          fileSize: att.getField("fileSize") ? Number(att.getField("fileSize")) : 0,
        });
      }
    }
  } catch (e) {
    Zotero.logError(`SonicNoteGeek: Error finding audio attachments: ${String(e)}`);
  }

  return results;
}

/**
 * Extract audio URLs from Markdown notes attached to a Zotero item.
 * Looks for `audio_url: "https://..."` patterns in child notes.
 */
export function extractAudioUrlsFromNotes(item: Zotero.Item): AudioAttachment[] {
  const results: AudioAttachment[] = [];

  try {
    // Check if the item itself is a note
    if (item.isNote()) {
      const text = item.getNote();
      const extracted = parseAudioUrls(text, item.getField("title") || "Note");
      results.push(...extracted);
    }

    // Check child notes
    const noteIds = item.getNotes?.() || [];
    for (const noteId of noteIds) {
      try {
        const note = Zotero.Items.get(noteId);
        if (!note || !note.isNote()) continue;
        const text = note.getNote();
        const noteTitle = note.getField("title") || "Note";
        const extracted = parseAudioUrls(text, noteTitle);
        results.push(...extracted);
      } catch { /* skip inaccessible notes */ }
    }

    // Also check the item's own "extra" field for audio_url
    const extra = item.getField("extra") || "";
    if (extra) {
      const extracted = parseAudioUrls(extra, "Item extra");
      results.push(...extracted);
    }
  } catch (e) {
    Zotero.logError(`SonicNoteGeek: Error extracting audio URLs from notes: ${String(e)}`);
  }

  return results;
}

function parseAudioUrls(text: string, sourceLabel: string): AudioAttachment[] {
  const results: AudioAttachment[] = [];
  const seen = new Set<string>();

  const extractFromRegex = (re: RegExp, groupIndex = 1) => {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const url = (match[groupIndex] || "").trim();
      if (url && !seen.has(url)) {
        seen.add(url);
        addResult(url);
      }
    }
  };

  const addResult = (url: string) => {
    try {
      const urlPath = new URL(url).pathname;
      const filename = urlPath.split("/").pop() || "audio.mp3";
      results.push({
        id: -1,
        title: filename,
        filename,
        url,
        localPath: "",
        mimeType: "",
        fileSize: 0,
        sourceNote: sourceLabel,
      });
    } catch {
      // Relative path — treat as vault/local file
      const filename = url.split("/").pop() || "audio.mp3";
      results.push({
        id: -1,
        title: filename,
        filename: url,
        url,
        localPath: "",
        mimeType: "",
        fileSize: 0,
        sourceNote: sourceLabel,
      });
    }
  };

  // 1. audio_url: "url" or audio_url: url
  extractFromRegex(AUDIO_URL_RE, 1);
  // 2. Bare HTTPS URLs
  extractFromRegex(BARE_MP3_URL_RE, 0);
  // 3. Markdown links [text](url.mp3)
  extractFromRegex(MD_LINK_RE, 2);
  // 4. Embed ![[file.mp3]]
  extractFromRegex(EMBED_RE, 1);
  // 5. HTML audio <audio src="url.mp3">
  extractFromRegex(HTML_AUDIO_RE, 1);

  return results;
}

/**
 * Find all audio sources: direct attachments + URLs from Markdown notes.
 */
export function findAllAudioSources(item: Zotero.Item): AudioAttachment[] {
  const attachments = findAudioAttachments(item);
  const noteUrls = extractAudioUrlsFromNotes(item);
  // Deduplicate by URL
  const seen = new Set(attachments.map((a) => a.url).filter(Boolean));
  for (const nu of noteUrls) {
    if (!seen.has(nu.url)) {
      attachments.push(nu);
      seen.add(nu.url);
    }
  }
  return attachments;
}

/**
 * Get selected Zotero items from the current view.
 */
export function getSelectedItems(): Zotero.Item[] {
  const items: Zotero.Item[] = [];
  try {
    const zp = Zotero.getActiveZoteroPane();
    if (!zp) return items;
    const selected = zp.getSelectedItems();
    if (!selected) return items;
    for (const id of selected) {
      try {
        const item = Zotero.Items.get(id as number);
        if (item) {
          items.push(item);
        }
      } catch {
        // skip inaccessible items
      }
    }
  } catch {
    // no pane available
  }
  return items;
}

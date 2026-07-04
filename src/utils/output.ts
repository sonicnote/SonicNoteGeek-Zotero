/// <reference types="zotero-types" />

import type { TranscriptionResult, TranscriptSegment, SummaryTemplate } from "../types";
import { mdToHtml } from "../modules/sync/mdToHtml";

// ============================================================================
// TinyMCE HTML document model — Zotero 9 notes are stored as HTML.
// We generate native HTML directly; no Markdown ever touches setNote().
// ============================================================================

/**
 * TinyMCE note document structure (what we write and what getNote() returns):
 *
 *   <h1>Note Title</h1>
 *   <h2>总结</h2>
 *   <p>Summary text here…</p>
 *   <h2>关键词</h2>
 *   <p><code>kw1</code>  <code>kw2</code></p>
 *   <h2>行动项</h2>
 *   <ul><li>task</li></ul>
 *   <hr>
 *   <h2>转录信息</h2>
 *   <ul>
 *     <li><strong>时长</strong>：…</li>
 *     <li><strong>语言</strong>：…</li>
 *   </ul>
 *   <hr>
 *   <h2>转录原文</h2>
 *   <p><strong>[00:05] 张三：</strong> Hello</p>
 *
 * The <hr> before "转录信息" and the <h2> heading mark the transcript
 * boundary for our parsers to find and split on.
 */

// ============================================================================
// HTML escaping
// ============================================================================

export function escapeHtml(s: string): string {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c]!,
  );
}

// ============================================================================
// HTML content generators — produce TinyMCE HTML directly
// ============================================================================

/**
 * Generate the summary HTML block: LLM summary + keywords + action items.
 * Inserted after the first heading in existing note content.
 */
export function generateSummaryHtml(
  result: TranscriptionResult,
  template: SummaryTemplate,
  sourceTitle: string,
): string {
  const date = formatDate(new Date());
  const speakers = getUniqueSpeakers(result.transcript);
  const speakerList = speakers.join("、") || "未知";

  // LLM structured summary (with placeholder substitution)
  let summaryText = result.summary
    .replace(/\{标题\}/g, sourceTitle)
    .replace(/\{日期\}/g, date)
    .replace(/\{发言人列表\}/g, speakerList);

  // Convert Markdown summary to proper TinyMCE HTML.
  // LLM output is full Markdown with lists, horizontal rules, inline formatting,
  // multi-level headings, etc. Use the existing mdToHtml converter (same one
  // the sync module uses) to handle ALL Markdown elements correctly.
  let body = mdToHtml(summaryText);

  // Append keywords (after the LLM body)
  if (result.keywords.length > 0) {
    body += "\n<h2>关键词</h2>\n";
    body += `<p>${result.keywords.map((k) => `<code>${escapeHtml(k)}</code>`).join("  ")}</p>`;
  }

  // Append action items (after keywords)
  if (result.actionItems.length > 0) {
    body += "\n<h2>行动项</h2>\n<ul>\n";
    for (const item of result.actionItems) {
      body += `<li>${escapeHtml(item)}</li>\n`;
    }
    body += "</ul>";
  }

  return body;
}

/**
 * Generate the transcript HTML block (appended at end of document).
 */
export function generateTranscriptHtml(
  result: TranscriptionResult,
  template: SummaryTemplate,
  asrModelName?: string,
  audioUrls?: string[],
): string {
  const date = formatDate(new Date());
  const parts: string[] = [];

  // Separator + heading
  parts.push("<hr>");
  parts.push("<h2>转录信息</h2>");
  parts.push("<ul>");
  parts.push(`<li><strong>时长</strong>：${escapeHtml(formatDuration(result.duration))}</li>`);
  parts.push(`<li><strong>语言</strong>：${escapeHtml(result.language)}</li>`);
  if (asrModelName) {
    parts.push(`<li><strong>ASR 引擎</strong>：${escapeHtml(asrModelName)}</li>`);
  }
  parts.push(`<li><strong>说话人数</strong>：${result.speakerCount}</li>`);
  parts.push(`<li><strong>生成模板</strong>：${escapeHtml(template.name)}</li>`);
  parts.push(`<li><strong>生成时间</strong>：${escapeHtml(date)}</li>`);
  if (audioUrls && audioUrls.length > 0) {
    for (const u of audioUrls) {
      if (u.startsWith("http")) {
        parts.push(`<li><strong>原始音频</strong>：${escapeHtml(u)}</li>`);
      }
    }
  }
  parts.push("</ul>");

  // Transcript body
  parts.push("<hr>");
  parts.push("<h2>转录原文</h2>");
  for (const segment of result.transcript) {
    const time = segment.startTime.length <= 5
      ? `00:${segment.startTime}`
      : segment.startTime;
    const speaker = segment.speaker || "未知";
    parts.push(
      `<p><strong>[${escapeHtml(time)}] ${escapeHtml(speaker)}：</strong> ${escapeHtml(segment.text)}</p>`,
    );
  }

  return parts.join("\n");
}

/**
 * Generate a complete note as HTML (for creating new child notes).
 */
export function generateNoteHtml(
  result: TranscriptionResult,
  template: SummaryTemplate,
  sourceTitle: string,
  asrModelName?: string,
  audioUrls?: string[],
): string {
  const summary = generateSummaryHtml(result, template, sourceTitle);
  const transcript = generateTranscriptHtml(result, template, asrModelName, audioUrls);
  return [summary, transcript].join("\n");
}

// ============================================================================
// HTML document operations — operate on TinyMCE HTML directly
// ============================================================================

/**
 * Find the start boundary of the transcript block in HTML content.
 * Returns the character index where transcript begins, or -1 if not found.
 *
 * The transcript block always starts with <hr> followed by <h2>转录信息</h2>.
 */
export function findTranscriptStart(html: string): number {
  // Search for the transcript separator: <hr> or heading before "转录信息" / "转录原文"
  const patterns = [
    // HTML format (generated by in-plugin re-transcribe)
    /<hr[^>]*>\s*<h2[^>]*>转录信息<\/h2>/i,
    /<hr[^>]*>\s*<h2[^>]*>转录原文<\/h2>/i,
    /<h2[^>]*>转录信息<\/h2>/i,
    /<h2[^>]*>转录原文<\/h2>/i,
    // HTML format (generated by sync module — mdToHtml yields <h3>)
    /<h3[^>]*>转录原文<\/h3>/i,
    // Markdown-to-HTML converted: Zotero may wrap headings in <h3>
    /<h3>\s*转录原文\s*<\/h3>/i,
    /<h3[^>]*>\s*转录原文\s*<\/h3>/i,
    // Plain text in HTML content (no heading tags — raw markdown stored in HTML note)
    /#{1,3}\s+转录原文\s*\n/i,
    /#{1,3}\s+转录原文/i,
    /转录原文\s*\n/i,
    // Backward compat: old Markdown format
    /\n\n---\n\n## 转录信息/,
    /\n\n---\n\n## 转录原文/,
    /\n\n### 转录原文/,
    /\n### 转录原文/,
    /\n## 转录原文/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m.index !== undefined) return m.index;
  }

  // Fallback: search for raw "转录原文" substring in plain-text-ish context
  const rawIdx = html.indexOf("转录原文");
  if (rawIdx !== -1) {
    // Only match if it's preceded by heading markers or after a line break / <br> / </p>
    const prefix = html.substring(Math.max(0, rawIdx - 50), rawIdx);
    if (/#{1,3}\s*$/.test(prefix) || />\s*$/.test(prefix) || /\n\s*$/s.test(prefix)) {
      return rawIdx;
    }
  }

  return -1;
}

/**
 * Find the start boundary of plugin-generated summary content (keywords / action items).
 */
export function findSummaryStart(html: string): number {
  const patterns = [
    /<h2[^>]*>关键词<\/h2>/i,
    /<h2[^>]*>行动项<\/h2>/i,
    // Backward compat
    /\n\n## 关键词/,
    /\n\n## 行动项/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m.index !== undefined) return m.index;
  }
  return -1;
}

/**
 * Strip old transcript from HTML, keeping only content before it.
 */
export function stripOldTranscript(html: string): string {
  const idx = findTranscriptStart(html);
  if (idx !== -1) return html.substring(0, idx).trimEnd();
  return html;
}

/**
 * Strip ALL old plugin output (summary + transcript) from HTML.
 */
export function stripOldOutput(html: string): string {
  let cleaned = stripOldTranscript(html);
  const summaryIdx = findSummaryStart(cleaned);
  if (summaryIdx !== -1) cleaned = cleaned.substring(0, summaryIdx).trimEnd();
  return cleaned;
}

/**
 * Insert HTML content after the first <h1> or <h2> heading in the document.
 * If no heading exists, prepend after the <h1> if present, or at the top.
 *
 * Zotero's note editor uses <h1> as the note's display title in the item list;
 * subsequent headings start at <h2> for in-note section hierarchy.
 */
export function insertAfterFirstHeading(docHtml: string, insertHtml: string): string {
  // Find first heading: <h1> or <h2>
  const hMatch = docHtml.match(/<h[12][^>]*>[\s\S]*?<\/h[12]>/i);
  if (hMatch && hMatch.index !== undefined) {
    const afterH = hMatch.index + hMatch[0].length;
    return (
      docHtml.substring(0, afterH) +
      "\n" + insertHtml + "\n" +
      docHtml.substring(afterH)
    );
  }
  // Fallback: prepend
  return insertHtml + "\n<hr>\n" + docHtml;
}

// ============================================================================
// Zotero Note creation
// ============================================================================

/**
 * Create a Zotero Note child item under the parent item with HTML content.
 * Note content must already be TinyMCE-compatible HTML.
 */
export async function createNoteForItem(
  parentItem: Zotero.Item,
  noteContentHtml: string,
  noteTitle: string,
): Promise<number> {
  // Zotero requires parentID to be a regular item — notes cannot have child notes.
  let current: Zotero.Item | false = parentItem;
  while (current && current.isNote && current.isNote()) {
    const pid: number | undefined = (current as any).parentID;
    if (!pid) { current = false; break; }
    const next = Zotero.Items.get(pid);
    if (!next) { current = false; break; }
    current = next;
  }

  const note = new Zotero.Item("note");
  note.setNote(`<h1>${escapeHtml(noteTitle)}</h1>\n${noteContentHtml}`);

  if (current && current.isRegularItem && current.isRegularItem()) {
    note.parentID = current.id;
    Zotero.logError(`SNCG: writing note under regular item #${current.id}`);
  } else {
    Zotero.logError(`SNCG: writing standalone note (no regular parent found)`);
  }

  const noteId = await note.save();
  return noteId as number;
}

// ============================================================================
// HTML-to-plain-text utility — only used for regex parsing (transcript segments)
// ============================================================================

/**
 * Extract plain text from TinyMCE HTML, preserving structural markers that
 * our parsers need. Converts to a Markdown-like intermediate format for the
 * existing regex-based parsers (parseTranscriptFromContent, parseSpeakerSegmentsFromDoc).
 */
export function htmlToParseableText(html: string): string {
  let text = html;

  // <strong> → **text**
  text = text.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**");
  // <em> → *text*
  text = text.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*");

  // Headings → ## heading
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, content) => {
    return "\n" + "#".repeat(Number(level)) + " " + content.replace(/<[^>]*>/g, "").trim() + "\n";
  });

  // Lists: <li> → - item
  text = text.replace(/<ul[^>]*>/gi, "");
  text = text.replace(/<\/ul>/gi, "");
  text = text.replace(/<ol[^>]*>/gi, "");
  text = text.replace(/<\/ol>/gi, "");
  text = text.replace(/<li[^>]*>/gi, "- ");
  text = text.replace(/<\/li>/gi, "\n");

  // Block elements → newline
  text = text.replace(/<\/?(?:p|div|section|blockquote)[^>]*>/gi, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n---\n");

  // Strip remaining tags
  text = text.replace(/<[^>]*>/g, "");

  // Decode entities (TinyMCE uses rich text, so entities are rare, but handle them)
  text = text.replace(/&amp;/g, "&");
  text = text.replace(/&lt;/g, "<");
  text = text.replace(/&gt;/g, ">");
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/&nbsp;/g, " ");

  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return text;
}

// ============================================================================
// Legacy aliases — kept for backward compat during migration
// ============================================================================

/** @deprecated — use generateNoteHtml() instead */
export function generateNoteContent(
  result: TranscriptionResult,
  template: SummaryTemplate,
  sourceTitle: string,
  asrModelName?: string,
  audioUrls?: string[],
): string {
  return generateNoteHtml(result, template, sourceTitle, asrModelName, audioUrls);
}

/** @deprecated — use htmlToParseableText() instead */
export function htmlToPlainText(html: string): string {
  return htmlToParseableText(html);
}

/** @deprecated — use findTranscriptStart() instead */
export function findOldOutputStart(content: string): number {
  return findTranscriptStart(content);
}

// ============================================================================
// Helpers
// ============================================================================

function getUniqueSpeakers(segments: TranscriptSegment[]): string[] {
  const seen = new Set<string>();
  for (const s of segments) {
    if (s.speaker && !seen.has(s.speaker)) {
      seen.add(s.speaker);
    }
  }
  return Array.from(seen);
}

function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}时${m}分${s}秒`;
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

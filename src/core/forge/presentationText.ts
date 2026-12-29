/** Deliberately plain, escaped author prose; general card HTML is never scraped or exported. */
export function presentationHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
/**
 * Author prose as inert Markdown: no markup, and no line that GitLab runs as
 * a quick action (`/merge`, `/close`) when it saves the description; `\/`
 * renders as `/` on both hosts (INF-290 F2).
 */
export function presentationMarkdownText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]()#+.!|~/-]/g, "\\$&")
    .replaceAll("\n", " ");
}

/**
 * A step's command (docs/required-actions.md, "A step that runs in your
 * terminal") as inert Markdown: each line escaped as author prose, so none
 * runs as a quick action, and kept on its own line by a hard break.
 */
export function presentationCommandMarkdown(command: string): string {
  return command.split("\n").map(presentationMarkdownText).join("\\\n");
}

/** A host's web editor changes line endings, not the person's words. */
export const presentationLines = (text: string): string => text.replaceAll("\r\n", "\n");

// content script for extracting visible text from a page and inserting replies into Outlook Web

const OUTLOOK_WEB_HOSTS = [
  "outlook.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.cloud.microsoft",
];

const OUTLOOK_SUBJECT_SELECTORS = [
  '[role="main"] h1',
  '[role="main"] [role="heading"][aria-level="2"]',
  '[role="main"] [role="heading"]',
];

const OUTLOOK_MESSAGE_BODY_SELECTOR = '[role="main"] [aria-label="Message body"]';

const OUTLOOK_COMPOSE_SELECTOR =
  'div[role="textbox"][aria-label*="Message body"], div[contenteditable="true"][aria-label*="Message body"], div[role="textbox"][contenteditable="true"]';

/**
 * Returns the current hostname across content-script contexts (window vs global scope).
 */
function getHostname() {
  try {
    if (typeof window !== "undefined" && window.location && window.location.hostname) {
      return String(window.location.hostname).toLowerCase();
    }
  } catch (error) {
    // Ignore and try the global location below.
  }

  try {
    if (typeof location !== "undefined" && location.hostname) {
      return String(location.hostname).toLowerCase();
    }
  } catch (error) {
    // Ignore missing location.
  }

  return "";
}

/**
 * True when the current page is one of Microsoft's Outlook Web clients.
 */
function isOutlookWebHost() {
  return OUTLOOK_WEB_HOSTS.includes(getHostname());
}

/**
 * Returns the current page URL safely.
 */
function getPageUrl() {
  try {
    if (typeof window !== "undefined" && window.location && window.location.href) {
      return window.location.href;
    }
  } catch (error) {
    // Ignore and fall back below.
  }

  try {
    if (typeof location !== "undefined" && location.href) return location.href;
  } catch (error) {
    // Ignore.
  }

  return "";
}

/**
 * Returns an element matching the selector, or null when the DOM API is unavailable.
 */
function querySelectorSafe(selector, root) {
  const scope = root || (typeof document !== "undefined" ? document : null);
  if (!scope || typeof scope.querySelector !== "function") return null;
  try {
    return scope.querySelector(selector);
  } catch (error) {
    return null;
  }
}

/**
 * Returns all elements matching the selector, or [] when the DOM API is unavailable.
 */
function querySelectorAllSafe(selector, root) {
  const scope = root || (typeof document !== "undefined" ? document : null);
  if (!scope || typeof scope.querySelectorAll !== "function") return [];
  try {
    return Array.from(scope.querySelectorAll(selector));
  } catch (error) {
    return [];
  }
}

/**
 * Collapses all whitespace (including newlines) into single spaces.
 */
function cleanInlineText(value) {
  return String(value == null ? "" : value)
    .replace(/[\s\u00a0]+/g, " ")
    .trim();
}

/**
 * Normalizes body text while keeping meaningful paragraph line breaks.
 */
function cleanMultilineText(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Reads the visible text of an element without trusting innerHTML.
 */
function readElementText(el, multiline) {
  if (!el) return "";
  let raw = "";
  try {
    raw = typeof el.innerText === "string" ? el.innerText : el.textContent || "";
  } catch (error) {
    raw = el.textContent || "";
  }
  return multiline ? cleanMultilineText(raw) : cleanInlineText(raw);
}

/**
 * Extracts the sender/timestamp header lines of a message container, excluding the body text.
 */
function extractMessageHeader(bodyEl) {
  let container = null;
  try {
    container =
      (typeof bodyEl.closest === "function" &&
        bodyEl.closest('[data-app-section="MailReadCompose"], [role="listitem"]')) ||
      bodyEl.parentElement ||
      null;
  } catch (error) {
    container = bodyEl.parentElement || null;
  }

  if (!container) return "";

  const containerText = readElementText(container, true);
  const bodyText = readElementText(bodyEl, true);
  if (!containerText) return "";
  if (!bodyText) return cleanInlineText(containerText);

  let headerText = containerText;
  const bodyIndex = headerText.indexOf(bodyText);
  if (bodyIndex !== -1) {
    headerText = headerText.slice(0, bodyIndex) + "\n" + headerText.slice(bodyIndex + bodyText.length);
  } else {
    // Fall back to line-by-line removal when the body text was reformatted.
    const bodyLines = new Set(
      bodyText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    );
    headerText = headerText
      .split("\n")
      .filter((line) => line.trim() && !bodyLines.has(line.trim()))
      .join("\n");
  }

  return headerText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" | ");
}

/**
 * Extracts the subject of the currently open Outlook conversation.
 */
function extractOutlookSubject(mainEl) {
  for (const selector of OUTLOOK_SUBJECT_SELECTORS) {
    const el = querySelectorSafe(selector, mainEl || null);
    const text = readElementText(el, false);
    if (text) return text;
  }
  try {
    return cleanInlineText(typeof document !== "undefined" ? document.title : "");
  } catch (error) {
    return "";
  }
}

/**
 * Builds the thread payload for currently expanded Outlook messages, or null when none exist.
 */
function extractOutlookThread() {
  if (!isOutlookWebHost()) return null;

  const mainEl = querySelectorSafe('[role="main"]');
  if (!mainEl) return null;

  const bodyEls = querySelectorAllSafe(OUTLOOK_MESSAGE_BODY_SELECTOR, mainEl);
  if (!bodyEls.length) return null;

  const subject = extractOutlookSubject(mainEl) || "Untitled conversation";
  const blocks = [];
  let messageNumber = 0;

  for (const bodyEl of bodyEls) {
    const bodyText = readElementText(bodyEl, true);
    const headerText = extractMessageHeader(bodyEl);
    if (!bodyText && !headerText) continue;

    messageNumber += 1;
    const parts = [`--- Message ${messageNumber} ---`];
    if (headerText) parts.push(headerText);
    parts.push(bodyText || "(empty message body)");
    blocks.push(parts.join("\n"));
  }

  if (!blocks.length) return null;

  const text = `Outlook Email Thread\nSubject: ${subject}\n\n${blocks.join("\n\n")}`;

  return {
    title: subject,
    url: getPageUrl(),
    text,
    isOutlook: true,
  };
}

/**
 * Runs the original generic page extraction on a cloned body so the live DOM stays untouched.
 */
function extractGenericPage() {
  const clonedBody = document.body.cloneNode(true);

  const tagsToRemove = ["script", "style", "noscript", "nav", "footer", "header", "aside", "iframe", "svg"];
  tagsToRemove.forEach((tag) => {
    const elements = clonedBody.querySelectorAll(tag);
    elements.forEach((el) => el.remove());
  });

  let rawText = clonedBody.innerText || "";
  const normalizedText = rawText.replace(/\s+/g, " ").trim();

  return {
    title: document.title,
    url: window.location.href,
    text: normalizedText,
  };
}

/**
 * Replaces the open Outlook compose editor content with safe, paragraph-based text.
 */
function insertReplyIntoCompose(text) {
  const editor = querySelectorSafe(OUTLOOK_COMPOSE_SELECTOR);
  if (!editor) {
    return { ok: false, error: "No open Outlook reply box found. Click Reply in Outlook first." };
  }

  try {
    if (typeof editor.focus === "function") editor.focus();

    const doc = (typeof document !== "undefined" && document) || null;
    if (!doc || typeof doc.createElement !== "function") {
      return { ok: false, error: "No open Outlook reply box found. Click Reply in Outlook first." };
    }

    // Clear existing content without using innerHTML.
    while (editor.firstChild) {
      editor.removeChild(editor.firstChild);
    }

    const fragment = doc.createDocumentFragment();
    const lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");

    for (const line of lines) {
      const paragraph = doc.createElement("p");
      if (line) {
        paragraph.textContent = line;
      } else {
        paragraph.appendChild(doc.createElement("br"));
      }
      fragment.appendChild(paragraph);
    }

    editor.appendChild(fragment);

    // Place the caret at the very end so Outlook keeps focus in the editor.
    try {
      const selection = typeof window !== "undefined" ? window.getSelection && window.getSelection() : null;
      if (selection && doc.createRange) {
        const range = doc.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } catch (error) {
      // Caret placement is a nice-to-have only.
    }

    // Let Outlook's React/RoosterJS editor register the programmatic change.
    editor.dispatchEvent(new Event("input", { bubbles: true }));

    return { ok: true };
  } catch (error) {
    return { ok: false, error: `Failed to insert reply: ${error && error.message ? error.message : "unknown error"}` };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === "INSERT_REPLY") {
    sendResponse(insertReplyIntoCompose(message?.text));
    // Return true to indicate async response
    return true;
  }

  if (message?.type !== "EXTRACT_TEXT") return;

  const outlookResult = extractOutlookThread();
  if (outlookResult) {
    sendResponse(outlookResult);
    return true;
  }

  sendResponse(extractGenericPage());
  // Return true to indicate async response
  return true;
});

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    isOutlookWebHost,
    extractOutlookThread,
    insertReplyIntoCompose,
    extractGenericPage,
  };
}

# Local AI Sidebar

A cross-browser sidebar extension for **Google Chrome**, **Microsoft Edge**, and **Mozilla Firefox** that connects directly to local AI models running on **LM Studio**, **Ollama**, or **Open WebUI**—with streaming responses, page content extraction, and local file parsing (`.pdf`, `.zip`, text).

---

## Quick Download & Install

* **Chrome & Edge Package:** [Download Latest `.zip`](https://github.com/sasanz/localAiSidebar/releases/latest/download/local-ai-sidebar-chrome-edge-v2.0.0.zip)
* **Firefox Package (Developer Edition / ESR):** [Download Latest `.xpi`](https://github.com/sasanz/localAiSidebar/releases/latest/download/local-ai-sidebar-firefox-v2.0.0.xpi)
* **Firefox Unpacked Zip:** [Download Latest `.zip`](https://github.com/sasanz/localAiSidebar/releases/latest/download/local-ai-sidebar-firefox-v2.0.0.zip)
* **All Releases:** [View GitHub Releases](https://github.com/sasanz/localAiSidebar/releases)

### Windows One-Line PowerShell Setup (No Git Required)
Open **PowerShell** and run this command to download the latest release, install it into `%LOCALAPPDATA%\LocalAISidebar`, and open your installed browsers to their extension setup pages:

```powershell
irm https://raw.githubusercontent.com/sasanz/localAiSidebar/main/scripts/install.ps1 -OutFile "$env:TEMP\install-localaisidebar.ps1"; & "$env:TEMP\install-localaisidebar.ps1" -Repo "sasanz/localAiSidebar"
```

## 1. Download & Install

### Option A: Windows Automated Setup (Recommended)
1. Download the latest release from the **Releases** page on GitHub (or clone this repository).
2. Open **PowerShell** in the project folder and run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
   ```
3. Reload your browser, open the extension's sidebar (Chrome/Edge: side panel button; Firefox: sidebar), and pick your provider in the header.

### Option B: Manual Load (Unpacked)
1. Download and unzip the package for your browser (or use this repository folder).
2. **Chrome / Edge:** open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, choose **Load unpacked**, and select the extension folder.
3. **Firefox:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.firefox.json`.

---

## Features

* **Local-first AI chat** — stream responses from LM Studio, Ollama, or Open WebUI without sending data to the cloud.
* **Page context extraction** — pull the active tab's readable text (or your current selection) into the conversation.
* **Local file attachments** — parse and attach `.pdf`, `.zip`, and plain-text files directly in the sidebar.
* **Prompt Templates** — built-in presets plus your own reusable prompts, with variable substitution and one-click apply:
  * **Built-in presets:** Summarize, HOA Board Reply, Vendor RFP Follow-Up, Code Review, and Rewrite in Plain English.
  * **Template variables:** `{{selection}}`, `{{page_title}}`, `{{page_url}}`, `{{guidance}}`, and `{{guidance_block}}` are filled in from the active page, your selected text, and any extra guidance you type.
  * **Sidebar quick-save bar:** a template dropdown to apply a preset instantly, a `+ Save` button to capture the current prompt as a custom template, and a `Delete` control for custom templates.
  * **Full template management in Options:** create, edit, and delete custom templates, and toggle auto-send per template so the rendered prompt is submitted immediately.
* **Cross-browser MV3 build** — a single codebase for Chromium (`side_panel`) and Firefox (`sidebar_action`).

---

## Prompt Templates

Open the template dropdown in the sidebar to apply a template. Applying a built-in or custom template renders it against the current context and drops the result into the prompt box (or sends it right away when the template's auto-send toggle is on).

| Variable | Replaced with |
| --- | --- |
| `{{selection}}` | Text currently selected on the page |
| `{{page_title}}` | Title of the active tab |
| `{{page_url}}` | URL of the active tab |
| `{{guidance}}` | Extra guidance typed in the sidebar |
| `{{guidance_block}}` | The guidance prefixed with `Additional guidance:`, or nothing when empty |

Use **`+ Save`** in the sidebar to store the current prompt as a custom template, and **Delete** to remove a custom template you no longer need. The **Options** page adds a full manager where you can create a template from scratch, edit an existing custom template, delete it, and enable or disable auto-send. Built-in presets are read-only and always available.

---

## Testing

* **Unit tests:** `node --test tests/*.test.js` — 70 tests covering the background service worker, provider adapters, page extraction, file parsing, and the Prompt Templates engine.
* **End-to-end tests:** `npx playwright test` — 13 Playwright E2E tests covering sidebar chat, cross-browser behavior, and the Prompt Templates sidebar/Options flows.

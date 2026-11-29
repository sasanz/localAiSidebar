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

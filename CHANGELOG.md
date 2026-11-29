# Changelog

All notable changes to **Local AI Sidebar** are documented in this file.

## [2.0.0] - 2026-11-28

### Added
- **Prompt Templates engine** (`sidebar/prompt-templates.js`): a shared ESM/CJS/browser module with five built-in presets — Summarize, HOA Board Reply, Vendor RFP Follow-Up, Code Review, and Rewrite in Plain English — plus per-template auto-send flags and persisted custom templates in `chrome.storage.local` under the `promptTemplates` key.
- **Template variable substitution** for `{{selection}}`, `{{page_title}}`, `{{page_url}}`, `{{guidance}}`, and `{{guidance_block}}`, rendered against the active page and sidebar guidance input.
- **Sidebar template bar**: a grouped template selector that applies a rendered prompt, a `+ Save` quick-save button that captures the current prompt as a custom template, and a `Delete` control for custom templates.
- **Options page template manager**: create, edit, and delete custom templates, view built-in presets as read-only, and toggle auto-send per template.
- **Automated test coverage**: 70 unit tests (`node --test tests/*.test.js`) for the templates engine and existing providers, plus 13 Playwright E2E tests (`npx playwright test`) covering the sidebar template flow and the Options page manager.

### Changed
- Sidebar prompt composition now routes through the shared Prompt Templates module, keeping built-in and custom template behavior consistent between the sidebar and Options page.

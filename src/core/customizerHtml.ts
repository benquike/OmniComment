import {
  CommentBoxConfig,
  CommentBoxStylePreset,
  CustomCommentBoxStyle,
  normalizeCustomStyle,
  resolveCommentBoxDimensions,
  resolveCustomStyleCssVars
} from './commentBoxConfig';

const STYLE_PRESETS: { id: CommentBoxStylePreset; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'google-docs', label: 'Google Docs' },
  { id: 'notion', label: 'Notion' },
  { id: 'github', label: 'GitHub PR' },
  { id: 'sticky-note', label: 'Sticky Note' },
  { id: 'glass', label: 'Glass' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'bordered', label: 'Bordered' },
  { id: 'high-contrast', label: 'High Contrast' }
];

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Invariant: Generates self-contained HTML for the WYSIWYG Comment Box Customizer webview.
// Why: Keeping HTML generation pure allows deterministic unit and headless-Chrome E2E verification.
// Example: buildCustomizerHtml(DEFAULT_COMMENT_BOX_CONFIG, 'index.css') returns full studio UI HTML.
export function buildCustomizerHtml(config: CommentBoxConfig, markdownCssHref: string): string {
  const dims = resolveCommentBoxDimensions(config);
  const custom = normalizeCustomStyle(config.customStyle);
  const vars = resolveCustomStyleCssVars(custom);
  const initialStateJson = JSON.stringify({
    ...config,
    customStyle: custom
  }).replace(/</g, '\\u003c');

  const presetButtons = STYLE_PRESETS.map(
    p =>
      `<button type="button" class="omni-cust-preset ${config.uiStyle === p.id ? 'is-active' : ''}" data-preset="${p.id}">${escapeHtml(p.label)}</button>`
  ).join('');

  const inlineStyleVars = Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>OmniComment WYSIWYG UI Customizer</title>
  <link rel="stylesheet" href="${escapeHtml(markdownCssHref)}" />
  <style>
    :root {
      color-scheme: light dark;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      font-size: 13px;
      color: var(--vscode-foreground, #e6edf3);
      background: var(--vscode-editor-background, #1e1e1e);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .omni-cust-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 18px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
      background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
      flex-shrink: 0;
    }
    .omni-cust-topbar__title {
      font-size: 14px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .omni-cust-topbar__actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .omni-cust-layout {
      display: grid;
      grid-template-columns: 360px 1fr;
      flex: 1;
      min-height: 0;
    }
    @media (max-width: 820px) {
      .omni-cust-layout {
        grid-template-columns: 1fr;
        grid-template-rows: 1fr 1fr;
      }
    }
    .omni-cust-controls {
      overflow-y: auto;
      padding: 14px 16px 24px;
      border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .omni-cust-group {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.16));
    }
    .omni-cust-group:last-child { border-bottom: none; }
    .omni-cust-group__title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.72;
    }
    .omni-cust-presets {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
    }
    .omni-cust-preset {
      border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
      background: var(--vscode-input-background, rgba(128,128,128,0.1));
      color: inherit;
      border-radius: 6px;
      padding: 6px 6px;
      font-size: 11.5px;
      cursor: pointer;
      text-align: center;
      transition: border-color 0.12s, background 0.12s;
    }
    .omni-cust-preset:hover {
      border-color: var(--vscode-focusBorder, #3794ff);
    }
    .omni-cust-preset.is-active {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #ffffff);
      border-color: transparent;
      font-weight: 600;
    }
    .omni-cust-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .omni-cust-row label {
      font-size: 12px;
      opacity: 0.9;
    }
    .omni-cust-color-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .omni-cust-color-wrap input[type="color"] {
      width: 28px;
      height: 22px;
      padding: 0;
      border: 1px solid rgba(128,128,128,0.4);
      border-radius: 4px;
      background: transparent;
      cursor: pointer;
    }
    .omni-cust-clear {
      border: none;
      background: transparent;
      color: inherit;
      opacity: 0.6;
      cursor: pointer;
      font-size: 12px;
      padding: 2px 5px;
      border-radius: 3px;
    }
    .omni-cust-clear:hover {
      opacity: 1;
      background: rgba(128,128,128,0.2);
    }
    .omni-cust-slider-val {
      font-size: 11px;
      opacity: 0.75;
      min-width: 38px;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    input[type="range"] { flex: 1; accent-color: var(--vscode-focusBorder, #3794ff); }
    select, input[type="text"] {
      background: var(--vscode-input-background, #2d2d2d);
      color: var(--vscode-input-foreground, #e6edf3);
      border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
      border-radius: 4px;
      padding: 4px 8px;
      font: inherit;
      font-size: 12px;
    }
    .omni-cust-check {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      cursor: pointer;
    }
    .omni-cust-stage {
      display: flex;
      flex-direction: column;
      overflow-y: auto;
      padding: 18px 24px;
      background: var(--vscode-editor-background, #181a1f);
      position: relative;
    }
    .omni-cust-stage.is-light-preview {
      background: #f8f9fa;
      color: #1f1f1f;
      --front-color: #1f1f1f;
      --vscode-editorWidget-background: #ffffff;
      --panel-background-color: #ffffff;
      --border-color: #dadce0;
    }
    .omni-cust-stage.is-dark-preview {
      background: #181a1f;
      color: #e6edf3;
      --front-color: #e6edf3;
      --vscode-editorWidget-background: #252830;
      --panel-background-color: #252830;
      --border-color: rgba(255,255,255,0.16);
    }
    .omni-cust-stage__bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
      gap: 10px;
      flex-wrap: wrap;
    }
    .omni-cust-stage__label {
      font-size: 11.5px;
      font-weight: 600;
      opacity: 0.72;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .omni-cust-doc {
      max-width: 720px;
      padding: 20px 24px;
      border-radius: 10px;
      border: 1px solid rgba(128,128,128,0.2);
      background: color-mix(in srgb, currentColor 2%, transparent);
    }
    .omni-cust-doc p {
      margin: 0 0 12px;
      line-height: 1.6;
      font-size: 14px;
    }
    .omni-cust-highlight {
      background: rgba(251, 188, 4, 0.32);
      border-bottom: 2px solid #f59e0b;
      padding: 1px 2px;
      border-radius: 2px;
    }
    .omni-cust-preview-zone {
      position: relative !important;
      margin-top: 8px;
      left: auto !important;
      top: auto !important;
    }
    .omni-cust-btn {
      border: 1px solid var(--vscode-button-border, rgba(128,128,128,0.35));
      background: var(--vscode-button-secondaryBackground, #3a3d41);
      color: var(--vscode-button-secondaryForeground, #fff);
      border-radius: 5px;
      padding: 5px 12px;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .omni-cust-btn.is-primary {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #fff);
      border-color: transparent;
      font-weight: 600;
    }
    .omni-cust-status {
      font-size: 11.5px;
      opacity: 0.75;
    }
  </style>
</head>
<body>
  <div class="omni-cust-topbar">
    <div class="omni-cust-topbar__title">🎨 OmniComment WYSIWYG UI Customizer</div>
    <div class="omni-cust-topbar__actions">
      <span class="omni-cust-status" id="cust-status"></span>
      <button type="button" class="omni-cust-btn" id="btn-reset-custom">Reset Customizations</button>
      <button type="button" class="omni-cust-btn is-primary" id="btn-save">Save &amp; Apply</button>
    </div>
  </div>

  <div class="omni-cust-layout">
    <aside class="omni-cust-controls">
      <div class="omni-cust-group">
        <div class="omni-cust-group__title">Preset Style</div>
        <div class="omni-cust-presets">${presetButtons}</div>
      </div>

      <div class="omni-cust-group">
        <div class="omni-cust-group__title">Colors (Optional Overrides)</div>
        <div class="omni-cust-row">
          <label for="inp-bg">Card Background</label>
          <div class="omni-cust-color-wrap">
            <input type="color" id="inp-bg" value="${escapeHtml(custom.backgroundColor || '#252830')}" data-color-key="backgroundColor" />
            <button type="button" class="omni-cust-clear" data-clear-color="backgroundColor" title="Use preset default">×</button>
          </div>
        </div>
        <div class="omni-cust-row">
          <label for="inp-border">Border Color</label>
          <div class="omni-cust-color-wrap">
            <input type="color" id="inp-border" value="${escapeHtml(custom.borderColor || '#4b5563')}" data-color-key="borderColor" />
            <button type="button" class="omni-cust-clear" data-clear-color="borderColor" title="Use preset default">×</button>
          </div>
        </div>
        <div class="omni-cust-row">
          <label for="inp-accent">Accent / Primary Button</label>
          <div class="omni-cust-color-wrap">
            <input type="color" id="inp-accent" value="${escapeHtml(custom.accentColor || '#1a73e8')}" data-color-key="accentColor" />
            <button type="button" class="omni-cust-clear" data-clear-color="accentColor" title="Use preset default">×</button>
          </div>
        </div>
        <div class="omni-cust-row">
          <label for="inp-text">Comment Text</label>
          <div class="omni-cust-color-wrap">
            <input type="color" id="inp-text" value="${escapeHtml(custom.textColor || '#e6edf3')}" data-color-key="textColor" />
            <button type="button" class="omni-cust-clear" data-clear-color="textColor" title="Use preset default">×</button>
          </div>
        </div>
      </div>

      <div class="omni-cust-group">
        <div class="omni-cust-group__title">Shape &amp; Spacing</div>
        <div class="omni-cust-row">
          <label for="inp-radius">Corner Radius</label>
          <input type="range" id="inp-radius" min="0" max="24" value="${custom.borderRadius ?? 8}" />
          <span class="omni-cust-slider-val" id="val-radius">${custom.borderRadius !== undefined ? custom.borderRadius + 'px' : 'Preset'}</span>
        </div>
        <div class="omni-cust-row">
          <label for="inp-bw">Border Width</label>
          <input type="range" id="inp-bw" min="0" max="6" value="${custom.borderWidth ?? 1}" />
          <span class="omni-cust-slider-val" id="val-bw">${custom.borderWidth !== undefined ? custom.borderWidth + 'px' : 'Preset'}</span>
        </div>
        <div class="omni-cust-row">
          <label for="inp-shadow">Shadow</label>
          <select id="inp-shadow">
            <option value="preset" ${!custom.shadow ? 'selected' : ''}>Preset Default</option>
            <option value="none" ${custom.shadow === 'none' ? 'selected' : ''}>None</option>
            <option value="subtle" ${custom.shadow === 'subtle' ? 'selected' : ''}>Subtle</option>
            <option value="medium" ${custom.shadow === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="elevated" ${custom.shadow === 'elevated' ? 'selected' : ''}>Elevated</option>
          </select>
        </div>
        <div class="omni-cust-row">
          <label for="inp-padding">Card Padding</label>
          <select id="inp-padding">
            <option value="preset" ${!custom.padding ? 'selected' : ''}>Preset Default</option>
            <option value="compact" ${custom.padding === 'compact' ? 'selected' : ''}>Compact</option>
            <option value="normal" ${custom.padding === 'normal' ? 'selected' : ''}>Normal</option>
            <option value="spacious" ${custom.padding === 'spacious' ? 'selected' : ''}>Spacious</option>
          </select>
        </div>
      </div>

      <div class="omni-cust-group">
        <div class="omni-cust-group__title">Placement &amp; Size</div>
        <div class="omni-cust-row">
          <label for="inp-placement">Box Placement</label>
          <select id="inp-placement">
            <option value="inline" ${config.placement === 'inline' ? 'selected' : ''}>Inline (Below Block)</option>
            <option value="margin-right" ${config.placement === 'margin-right' ? 'selected' : ''}>Right Margin</option>
            <option value="margin-left" ${config.placement === 'margin-left' ? 'selected' : ''}>Left Margin</option>
            <option value="sidebar" ${config.placement === 'sidebar' ? 'selected' : ''}>Sidebar Panel</option>
            <option value="floating" ${config.placement === 'floating' ? 'selected' : ''}>Floating Card</option>
          </select>
        </div>
        <div class="omni-cust-row">
          <label for="inp-width-mode">Width Preset</label>
          <select id="inp-width-mode">
            <option value="compact" ${config.widthMode === 'compact' ? 'selected' : ''}>Compact (280–360px)</option>
            <option value="standard" ${config.widthMode === 'standard' ? 'selected' : ''}>Standard (320–460px)</option>
            <option value="wide" ${config.widthMode === 'wide' ? 'selected' : ''}>Wide (420–640px)</option>
            <option value="custom" ${config.widthMode === 'custom' ? 'selected' : ''}>Custom</option>
          </select>
        </div>
        <div class="omni-cust-row">
          <label for="inp-minw">Min Width</label>
          <input type="range" id="inp-minw" min="220" max="600" step="10" value="${dims.minWidth}" />
          <span class="omni-cust-slider-val" id="val-minw">${dims.minWidth}px</span>
        </div>
        <div class="omni-cust-row">
          <label for="inp-maxw">Max Width</label>
          <input type="range" id="inp-maxw" min="280" max="800" step="10" value="${dims.maxWidth}" />
          <span class="omni-cust-slider-val" id="val-maxw">${dims.maxWidth}px</span>
        </div>
        <div class="omni-cust-row">
          <label for="inp-fontsize">Font Size</label>
          <input type="range" id="inp-fontsize" min="10" max="18" value="${dims.fontSize}" />
          <span class="omni-cust-slider-val" id="val-fontsize">${dims.fontSize}px</span>
        </div>
      </div>

      <div class="omni-cust-group">
        <div class="omni-cust-group__title">Display &amp; Behavior</div>
        <label class="omni-cust-check"><input type="checkbox" id="chk-avatars" ${config.showAvatars ? 'checked' : ''} /> Show Author Avatars</label>
        <label class="omni-cust-check"><input type="checkbox" id="chk-guide" ${config.showThreadGuide ? 'checked' : ''} /> Show Thread Connector Guide</label>
        <label class="omni-cust-check"><input type="checkbox" id="chk-resolved" ${config.showResolved ? 'checked' : ''} /> Show Resolved Comments</label>
        <label class="omni-cust-check"><input type="checkbox" id="chk-markdown" ${config.enableMarkdown ? 'checked' : ''} /> Enable Markdown in Comments</label>
        <div class="omni-cust-row" style="margin-top:4px;">
          <label for="inp-author">Default Author</label>
          <input type="text" id="inp-author" placeholder="(Git / OS user)" value="${escapeHtml(config.defaultAuthor || '')}" />
        </div>
      </div>
    </aside>

    <main class="omni-cust-stage" id="preview-stage">
      <div class="omni-cust-stage__bar">
        <span class="omni-cust-stage__label">Live WYSIWYG Preview</span>
        <div style="display:flex;gap:6px;align-items:center;">
          <button type="button" class="omni-cust-btn" data-backdrop="vscode">VS Code Theme</button>
          <button type="button" class="omni-cust-btn" data-backdrop="light">Light Surface</button>
          <button type="button" class="omni-cust-btn" data-backdrop="dark">Dark Surface</button>
        </div>
      </div>

      <div class="omni-cust-doc">
        <p>This paragraph demonstrates how <span class="omni-cust-highlight">highlighted text in your document</span> connects to the inline comment thread below.</p>
        <div id="preview-zone"
             class="omni-inline-zone omni-cust-preview-zone ${config.showAvatars ? '' : 'no-avatars'} ${config.showThreadGuide ? '' : 'no-thread-guide'}"
             data-omni-style="${escapeHtml(config.uiStyle)}"
             data-omni-placement="${escapeHtml(config.placement || 'inline')}"
             style="--omni-comment-min-width:${dims.minWidth}px;--omni-comment-max-width:${dims.maxWidth}px;--omni-comment-font-size:${dims.fontSize}px;${escapeHtml(inlineStyleVars)}">
          <div class="omni-inline-zone__arrow"></div>
          <div class="omni-inline-zone__stack">
            <div class="omni-inline-thread is-focused">
              <div class="omni-inline-thread__header">
                <div class="omni-inline-thread__header-left">
                  <span class="omni-inline-avatar" id="preview-avatar">A</span>
                  <span class="omni-inline-author" id="preview-author">${escapeHtml(config.defaultAuthor || 'Alice')}</span>
                  <span class="omni-inline-sep">·</span>
                  <span class="omni-inline-time">2m ago</span>
                  <span class="omni-inline-anchor-pill">highlighted text</span>
                </div>
                <div class="omni-inline-thread__header-actions">
                  <button type="button" class="omni-inline-header-btn" data-action="resolve" title="Resolve">✓</button>
                  <button type="button" class="omni-inline-header-btn" title="Edit">✎</button>
                  <button type="button" class="omni-inline-header-btn" title="Hide">^</button>
                </div>
              </div>
              <div class="omni-inline-thread__body">
                <div class="omni-inline-item">
                  <div class="omni-inline-item__text">Let's clarify <strong>this invariant</strong> and keep <code class="omni-comment-inline-code">resolveConfig()</code> deterministic.</div>
                </div>
                <div class="omni-inline-replies-section">
                  <div class="omni-inline-replies-list">
                    <div class="omni-inline-item omni-inline-item--reply">
                      <div class="omni-inline-item__meta">
                        <span class="omni-inline-avatar is-reply">B</span>
                        <span class="omni-inline-item__author">Bob</span>
                        <span class="omni-inline-item__time">just now</span>
                      </div>
                      <div class="omni-inline-item__text">Agreed — updated the unit tests to cover edge cases.</div>
                    </div>
                  </div>
                </div>
                <div class="omni-inline-reply-container is-active">
                  <input type="text" class="omni-inline-reply-input" value="Looks good to me!" readonly />
                  <div class="omni-inline-reply-actions">
                    <button type="button" class="omni-inline-btn">Cancel</button>
                    <button type="button" class="omni-inline-btn is-primary">Reply</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  </div>

  <script>
    (function () {
      const vscodeApi = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
      let state = ${initialStateJson};
      if (!state.customStyle) state.customStyle = {};

      const SHADOW_MAP = {
        none: 'none',
        subtle: '0 1px 4px rgba(0, 0, 0, 0.10)',
        medium: '0 3px 12px rgba(0, 0, 0, 0.18)',
        elevated: '0 6px 22px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.14)'
      };
      const PADDING_MAP = {
        compact: '4px 8px',
        normal: '8px 12px',
        spacious: '12px 16px'
      };

      const zone = document.getElementById('preview-zone');
      const stage = document.getElementById('preview-stage');
      const statusEl = document.getElementById('cust-status');

      function computeDims() {
        const mode = state.widthMode || 'standard';
        if (mode === 'compact') return { min: 280, max: 360 };
        if (mode === 'wide') return { min: 420, max: 640 };
        if (mode === 'custom') return { min: Math.max(160, state.minWidth || 320), max: Math.max(state.minWidth || 320, state.maxWidth || 460) };
        return { min: 320, max: 460 };
      }

      function renderPreview() {
        const dims = computeDims();
        zone.setAttribute('data-omni-style', state.uiStyle || 'default');
        zone.setAttribute('data-omni-placement', state.placement || 'inline');
        zone.classList.toggle('no-avatars', !state.showAvatars);
        zone.classList.toggle('no-thread-guide', !state.showThreadGuide);
        zone.style.setProperty('--omni-comment-min-width', dims.min + 'px');
        zone.style.setProperty('--omni-comment-max-width', dims.max + 'px');
        zone.style.setProperty('--omni-comment-font-size', (state.fontSize || 12) + 'px');

        const cs = state.customStyle || {};
        const setOpt = (attr, cssVar, val) => {
          if (val !== undefined && val !== '') {
            zone.setAttribute('data-' + attr, '1');
            zone.style.setProperty(cssVar, String(val));
          } else {
            zone.removeAttribute('data-' + attr);
            zone.style.removeProperty(cssVar);
          }
        };
        setOpt('custom-bg', '--omni-custom-bg', cs.backgroundColor);
        setOpt('custom-border', '--omni-custom-border', cs.borderColor);
        setOpt('custom-accent', '--omni-custom-accent', cs.accentColor);
        setOpt('custom-text', '--omni-custom-text', cs.textColor);
        setOpt('custom-radius', '--omni-custom-radius', cs.borderRadius !== undefined ? cs.borderRadius + 'px' : '');
        setOpt('custom-bw', '--omni-custom-border-width', cs.borderWidth !== undefined ? cs.borderWidth + 'px' : '');
        setOpt('custom-shadow', '--omni-custom-shadow', cs.shadow && SHADOW_MAP[cs.shadow] ? SHADOW_MAP[cs.shadow] : '');
        setOpt('custom-padding', '--omni-custom-padding', cs.padding && PADDING_MAP[cs.padding] ? PADDING_MAP[cs.padding] : '');

        const authorName = (state.defaultAuthor || '').trim() || 'Alice';
        document.getElementById('preview-author').textContent = authorName;
        document.getElementById('preview-avatar').textContent = authorName.charAt(0).toUpperCase();

        document.querySelectorAll('.omni-cust-preset').forEach(btn => {
          btn.classList.toggle('is-active', btn.getAttribute('data-preset') === state.uiStyle);
        });
        document.getElementById('val-radius').textContent = cs.borderRadius !== undefined ? cs.borderRadius + 'px' : 'Preset';
        document.getElementById('val-bw').textContent = cs.borderWidth !== undefined ? cs.borderWidth + 'px' : 'Preset';
        document.getElementById('val-minw').textContent = dims.min + 'px';
        document.getElementById('val-maxw').textContent = dims.max + 'px';
        document.getElementById('val-fontsize').textContent = (state.fontSize || 12) + 'px';
      }

      document.querySelectorAll('.omni-cust-preset').forEach(btn => {
        btn.addEventListener('click', () => {
          state.uiStyle = btn.getAttribute('data-preset');
          renderPreview();
        });
      });

      document.querySelectorAll('[data-color-key]').forEach(inp => {
        inp.addEventListener('input', () => {
          state.customStyle[inp.getAttribute('data-color-key')] = inp.value;
          renderPreview();
        });
      });

      document.querySelectorAll('[data-clear-color]').forEach(btn => {
        btn.addEventListener('click', () => {
          delete state.customStyle[btn.getAttribute('data-clear-color')];
          renderPreview();
        });
      });

      document.getElementById('inp-radius').addEventListener('input', e => {
        state.customStyle.borderRadius = Number(e.target.value);
        renderPreview();
      });
      document.getElementById('inp-bw').addEventListener('input', e => {
        state.customStyle.borderWidth = Number(e.target.value);
        renderPreview();
      });
      document.getElementById('inp-shadow').addEventListener('change', e => {
        if (e.target.value === 'preset') delete state.customStyle.shadow;
        else state.customStyle.shadow = e.target.value;
        renderPreview();
      });
      document.getElementById('inp-padding').addEventListener('change', e => {
        if (e.target.value === 'preset') delete state.customStyle.padding;
        else state.customStyle.padding = e.target.value;
        renderPreview();
      });
      document.getElementById('inp-placement').addEventListener('change', e => {
        state.placement = e.target.value;
        renderPreview();
      });
      document.getElementById('inp-width-mode').addEventListener('change', e => {
        state.widthMode = e.target.value;
        renderPreview();
      });
      document.getElementById('inp-minw').addEventListener('input', e => {
        state.widthMode = 'custom';
        document.getElementById('inp-width-mode').value = 'custom';
        state.minWidth = Number(e.target.value);
        renderPreview();
      });
      document.getElementById('inp-maxw').addEventListener('input', e => {
        state.widthMode = 'custom';
        document.getElementById('inp-width-mode').value = 'custom';
        state.maxWidth = Number(e.target.value);
        renderPreview();
      });
      document.getElementById('inp-fontsize').addEventListener('input', e => {
        state.fontSize = Number(e.target.value);
        renderPreview();
      });
      document.getElementById('chk-avatars').addEventListener('change', e => {
        state.showAvatars = e.target.checked;
        renderPreview();
      });
      document.getElementById('chk-guide').addEventListener('change', e => {
        state.showThreadGuide = e.target.checked;
        renderPreview();
      });
      document.getElementById('chk-resolved').addEventListener('change', e => {
        state.showResolved = e.target.checked;
        renderPreview();
      });
      document.getElementById('chk-markdown').addEventListener('change', e => {
        state.enableMarkdown = e.target.checked;
        renderPreview();
      });
      document.getElementById('inp-author').addEventListener('input', e => {
        state.defaultAuthor = e.target.value;
        renderPreview();
      });

      document.querySelectorAll('[data-backdrop]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.getAttribute('data-backdrop');
          stage.classList.toggle('is-light-preview', mode === 'light');
          stage.classList.toggle('is-dark-preview', mode === 'dark');
        });
      });

      document.getElementById('btn-reset-custom').addEventListener('click', () => {
        state.customStyle = {};
        document.getElementById('inp-shadow').value = 'preset';
        document.getElementById('inp-padding').value = 'preset';
        renderPreview();
        statusEl.textContent = 'Custom overrides cleared (click Save & Apply to persist)';
      });

      document.getElementById('btn-save').addEventListener('click', () => {
        if (vscodeApi) {
          vscodeApi.postMessage({ type: 'saveConfig', config: state });
          statusEl.textContent = 'Saved & applied!';
        }
      });

      window.__omniCustomizerState = () => ({ ...state });
      renderPreview();
    })();
  </script>
</body>
</html>`;
}


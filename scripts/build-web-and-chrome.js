#!/usr/bin/env node
/**
 * Build script for OmniComment Web Module Component (`dist/web/`)
 * and Chrome Extension Manifest V3 (`dist/chrome-extension/`).
 *
 * Usage:
 *   node scripts/build-web-and-chrome.js --target=web
 *   node scripts/build-web-and-chrome.js --target=chrome
 *   node scripts/build-web-and-chrome.js --target=all
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_WEB_DIR = path.join(ROOT_DIR, 'dist', 'web');
const DIST_CHROME_DIR = path.join(ROOT_DIR, 'dist', 'chrome-extension');

const WEB_CSS = `/* OmniComment Standalone Web Component & Embed Stylesheet */
:root {
  --omni-highlight-bg: rgba(255, 212, 0, 0.28);
  --omni-highlight-border: #d97706;
  --omni-highlight-resolved-bg: rgba(16, 185, 129, 0.16);
  --omni-surface-bg: #1e293b;
  --omni-surface-fg: #f8fafc;
  --omni-border-color: #334155;
  --omni-accent-color: #3b82f6;
}

mark.omni-web-highlight {
  background: var(--omni-highlight-bg);
  border-bottom: 2px solid var(--omni-highlight-border);
  border-radius: 2px;
  padding: 0 2px;
  cursor: pointer;
  color: inherit;
  transition: background-color 0.15s ease;
}

mark.omni-web-highlight:hover {
  background: rgba(255, 190, 0, 0.45);
}

mark.omni-web-highlight[data-resolved="true"] {
  background: var(--omni-highlight-resolved-bg);
  border-bottom: 1px dashed #10b981;
}

.omni-web-element-highlight {
  outline: 2px solid #f59e0b !important;
  outline-offset: 2px;
  cursor: pointer;
}

.omni-floating-chip {
  position: absolute;
  z-index: 2147483640;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid #f59e0b;
  border-radius: 999px;
  padding: 5px 12px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
  cursor: pointer;
}

.omni-floating-chip:hover {
  background: #1e293b;
}

.omni-inline-composer {
  position: absolute;
  z-index: 2147483641;
  width: 340px;
  background: #ffffff;
  color: #0f172a;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  padding: 12px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.22);
}

.omni-inline-composer-quote {
  font-size: 12px;
  color: #475569;
  border-left: 3px solid #f59e0b;
  padding-left: 8px;
  margin-bottom: 8px;
  max-height: 48px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.omni-inline-composer textarea {
  width: 100%;
  min-height: 68px;
  box-sizing: border-box;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  padding: 8px;
  font-size: 13px;
  font-family: inherit;
  resize: vertical;
}

.omni-inline-composer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}

.omni-btn {
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  color: #0f172a;
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.omni-btn-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
`;

const WEB_JS_CORE = `/**
 * OmniComment Web Module Component & Browser SDK
 * Provides both <omni-comment> Custom Element and initOmniComment() API.
 */
(function (globalScope) {
  'use strict';

  function createLocalAdapter(docId) {
    var storageKey = 'omnicomment_doc_' + docId;
    return {
      loadComments: function () {
        try {
          var raw = localStorage.getItem(storageKey);
          return Promise.resolve(raw ? JSON.parse(raw) : []);
        } catch (_e) {
          return Promise.resolve([]);
        }
      },
      createComment: function (payload) {
        return this.loadComments().then(function (list) {
          var now = new Date().toISOString();
          var comment = {
            id: payload.id || ('comment-' + Math.random().toString(36).slice(2, 10)),
            documentId: docId,
            anchor: payload.anchor,
            content: payload.content,
            author: payload.author || 'Anonymous',
            createdAt: now,
            updatedAt: now,
            resolved: false,
            visibility: payload.visibility || 'public',
            voice: payload.voice || undefined,
            replies: []
          };
          list.push(comment);
          localStorage.setItem(storageKey, JSON.stringify(list));
          return comment;
        });
      },
      addReply: function (commentId, payload) {
        return this.loadComments().then(function (list) {
          var target = list.find(function (c) { return c.id === commentId; });
          if (!target) return null;
          var reply = {
            id: 'reply-' + Math.random().toString(36).slice(2, 10),
            content: payload.content,
            author: payload.author || 'Anonymous',
            createdAt: new Date().toISOString()
          };
          target.replies = target.replies || [];
          target.replies.push(reply);
          localStorage.setItem(storageKey, JSON.stringify(list));
          return reply;
        });
      },
      toggleResolve: function (commentId, resolved) {
        return this.loadComments().then(function (list) {
          var target = list.find(function (c) { return c.id === commentId; });
          if (!target) return null;
          target.resolved = resolved;
          localStorage.setItem(storageKey, JSON.stringify(list));
          return target;
        });
      },
      toggleThumbsUp: function (commentId, userId) {
        return this.loadComments().then(function (list) {
          var target = list.find(function (c) { return c.id === commentId; });
          if (!target) return null;
          var arr = Array.isArray(target.thumbsUp) ? target.thumbsUp.slice() : [];
          var idx = arr.indexOf(userId);
          if (idx >= 0) arr.splice(idx, 1);
          else arr.push(userId);
          target.thumbsUp = arr;
          localStorage.setItem(storageKey, JSON.stringify(list));
          return target;
        });
      },
      updateVisibility: function (commentId, visibility) {
        return this.loadComments().then(function (list) {
          var target = list.find(function (c) { return c.id === commentId; });
          if (!target) return null;
          target.visibility = visibility;
          localStorage.setItem(storageKey, JSON.stringify(list));
          return target;
        });
      },
      deleteComment: function (commentId) {
        return this.loadComments().then(function (list) {
          var next = list.filter(function (c) { return c.id !== commentId; });
          localStorage.setItem(storageKey, JSON.stringify(next));
          return true;
        });
      }
    };
  }

  function createRestAdapter(endpoint, headers) {
    var baseHeaders = Object.assign({ 'Content-Type': 'application/json' }, headers || {});
    var cleanEndpoint = endpoint.replace(/\\/+$/, '');
    return {
      loadComments: function () {
        return fetch(cleanEndpoint, { headers: baseHeaders })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.comments || []; });
      },
      createComment: function (payload) {
        return fetch(cleanEndpoint, {
          method: 'POST',
          headers: baseHeaders,
          body: JSON.stringify(payload)
        })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.comment; });
      },
      addReply: function (commentId, payload) {
        return fetch(cleanEndpoint + '/' + encodeURIComponent(commentId) + '/replies', {
          method: 'POST',
          headers: baseHeaders,
          body: JSON.stringify(payload)
        })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.reply; });
      },
      toggleResolve: function (commentId, resolved) {
        return fetch(cleanEndpoint + '/' + encodeURIComponent(commentId), {
          method: 'PATCH',
          headers: baseHeaders,
          body: JSON.stringify({ resolved: resolved })
        })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.comment; });
      },
      toggleThumbsUp: function (commentId, _userId, nextList) {
        return fetch(cleanEndpoint + '/' + encodeURIComponent(commentId), {
          method: 'PATCH',
          headers: baseHeaders,
          body: JSON.stringify({ thumbsUp: nextList })
        })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.comment; });
      },
      updateVisibility: function (commentId, visibility) {
        return fetch(cleanEndpoint + '/' + encodeURIComponent(commentId), {
          method: 'PATCH',
          headers: baseHeaders,
          body: JSON.stringify({ visibility: visibility })
        })
          .then(function (r) { return r.json(); })
          .then(function (data) { return data.comment; });
      },
      deleteComment: function (commentId) {
        return fetch(cleanEndpoint + '/' + encodeURIComponent(commentId), {
          method: 'DELETE',
          headers: baseHeaders
        }).then(function (r) { return r.json(); });
      }
    };
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMathAndText(raw) {
    var parts = String(raw || '').split(/(\\$\\$[^$]+\\$\\$|\\$[^$\\n]+\\$)/g);
    return parts.map(function (part) {
      if (part.indexOf('$$') === 0 && part.lastIndexOf('$$') === part.length - 2 && part.length > 4) {
        return '<div class="omni-math-block">' + escapeHtml(part.slice(2, -2).trim()) + '</div>';
      }
      if (part.indexOf('$') === 0 && part.lastIndexOf('$') === part.length - 1 && part.length > 2) {
        return '<span class="omni-math-inline">' + escapeHtml(part.slice(1, -1).trim()) + '</span>';
      }
      return escapeHtml(part).replace(/\\n/g, '<br>');
    }).join('');
  }

  function canViewComment(comment, viewer) {
    var vis = (comment && comment.visibility) || 'public';
    if (vis === 'public') return true;
    if (!viewer) return false;
    var uid = typeof viewer.userId === 'string' ? viewer.userId.trim() : '';
    var isAuthor = Boolean(uid && comment.author === uid);
    if (vis === 'private') return isAuthor;
    return Boolean(viewer.isAdmin || isAuthor);
  }

  function createMemoryAdapter() {
    var list = [];
    return {
      loadComments: function () { return Promise.resolve(list.slice()); },
      createComment: function (payload) {
        var now = new Date().toISOString();
        var c = {
          id: payload.id || ('comment-' + Math.random().toString(36).slice(2, 10)),
          documentId: 'memory',
          anchor: payload.anchor,
          content: payload.content,
          author: payload.author || 'Anonymous',
          createdAt: now,
          updatedAt: now,
          resolved: false,
          visibility: payload.visibility || 'public',
          voice: payload.voice || undefined,
          replies: []
        };
        list.push(c);
        return Promise.resolve(c);
      },
      addReply: function (cid, p) {
        var t = list.find(function (c) { return c.id === cid; });
        if (!t) return Promise.resolve(null);
        var r = { id: 'reply-' + Math.random().toString(36).slice(2, 10), content: p.content, author: p.author || 'Anonymous', createdAt: new Date().toISOString() };
        (t.replies = t.replies || []).push(r);
        return Promise.resolve(r);
      },
      toggleResolve: function (cid, res) {
        var t = list.find(function (c) { return c.id === cid; });
        if (t) t.resolved = res;
        return Promise.resolve(t || null);
      },
      toggleThumbsUp: function (cid, uid) {
        var t = list.find(function (c) { return c.id === cid; });
        if (!t) return Promise.resolve(null);
        var a = Array.isArray(t.thumbsUp) ? t.thumbsUp.slice() : [];
        var i = a.indexOf(uid);
        if (i >= 0) a.splice(i, 1); else a.push(uid);
        t.thumbsUp = a;
        return Promise.resolve(t);
      },
      updateVisibility: function (cid, vis) {
        var t = list.find(function (c) { return c.id === cid; });
        if (t) t.visibility = vis;
        return Promise.resolve(t || null);
      },
      deleteComment: function (cid) {
        list = list.filter(function (c) { return c.id !== cid; });
        return Promise.resolve(true);
      }
    };
  }

  function createIndexedDBAdapter(docId) {
    var localFallback = createLocalAdapter(docId);
    if (typeof indexedDB === 'undefined') return localFallback;
    var dbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open('omnicomment_web', 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains('docs')) {
          req.result.createObjectStore('docs');
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    function readAll() {
      return dbPromise.then(function (db) {
        return new Promise(function (resolve) {
          var tx = db.transaction('docs', 'readonly');
          var getReq = tx.objectStore('docs').get(docId);
          getReq.onsuccess = function () { resolve(Array.isArray(getReq.result) ? getReq.result : []); };
          getReq.onerror = function () { resolve([]); };
        });
      }).catch(function () { return localFallback.loadComments(); });
    }
    function writeAll(items) {
      return dbPromise.then(function (db) {
        return new Promise(function (resolve) {
          var tx = db.transaction('docs', 'readwrite');
          tx.objectStore('docs').put(items, docId);
          tx.oncomplete = function () { resolve(items); };
          tx.onerror = function () { resolve(items); };
        });
      }).catch(function () { return items; });
    }
    return {
      loadComments: readAll,
      createComment: function (payload) {
        return readAll().then(function (list) {
          var now = new Date().toISOString();
          var c = {
            id: payload.id || ('comment-' + Math.random().toString(36).slice(2, 10)),
            documentId: docId,
            anchor: payload.anchor,
            content: payload.content,
            author: payload.author || 'Anonymous',
            createdAt: now,
            updatedAt: now,
            resolved: false,
            visibility: payload.visibility || 'public',
            voice: payload.voice || undefined,
            replies: []
          };
          list.push(c);
          return writeAll(list).then(function () { return c; });
        });
      },
      addReply: function (cid, p) {
        return readAll().then(function (list) {
          var t = list.find(function (c) { return c.id === cid; });
          if (!t) return null;
          var r = { id: 'reply-' + Math.random().toString(36).slice(2, 10), content: p.content, author: p.author || 'Anonymous', createdAt: new Date().toISOString() };
          (t.replies = t.replies || []).push(r);
          return writeAll(list).then(function () { return r; });
        });
      },
      toggleResolve: function (cid, res) {
        return readAll().then(function (list) {
          var t = list.find(function (c) { return c.id === cid; });
          if (t) t.resolved = res;
          return writeAll(list).then(function () { return t || null; });
        });
      },
      toggleThumbsUp: function (cid, uid) {
        return readAll().then(function (list) {
          var t = list.find(function (c) { return c.id === cid; });
          if (!t) return null;
          var a = Array.isArray(t.thumbsUp) ? t.thumbsUp.slice() : [];
          var i = a.indexOf(uid);
          if (i >= 0) a.splice(i, 1); else a.push(uid);
          t.thumbsUp = a;
          return writeAll(list).then(function () { return t; });
        });
      },
      updateVisibility: function (cid, vis) {
        return readAll().then(function (list) {
          var t = list.find(function (c) { return c.id === cid; });
          if (t) t.visibility = vis;
          return writeAll(list).then(function () { return t || null; });
        });
      },
      deleteComment: function (cid) {
        return readAll().then(function (list) {
          return writeAll(list.filter(function (c) { return c.id !== cid; })).then(function () { return true; });
        });
      }
    };
  }

  function extractMentions(text) {
    var out = [];
    var re = /@([A-Za-z0-9_.-]+)/g;
    var m;
    while ((m = re.exec(String(text || '')))) {
      if (out.indexOf(m[1]) < 0) out.push(m[1]);
    }
    return out;
  }

  function initOmniComment(options) {
    var config = options || {};
    var targetOpt = config.target || 'body';
    var docId = config.documentId || (typeof location !== 'undefined' ? location.pathname : 'default');
    var author = config.author || 'Guest';
    var viewer = config.viewer || { userId: author, isAdmin: false };
    var defaultVisibility = config.defaultVisibility || 'public';
    var voiceEnabled = config.voiceEnabled !== false;
    var storageOpt = config.storage || 'local';
    var adapter;

    function resolveTargetEl() {
      if (!targetOpt) return document.body;
      if (typeof targetOpt === 'string') return document.querySelector(targetOpt);
      return targetOpt;
    }

    var viewerHeaders = {};
    if (viewer && viewer.userId) viewerHeaders['X-Omni-User'] = String(viewer.userId);
    if (viewer && viewer.isAdmin) viewerHeaders['X-Omni-Admin'] = 'true';

    if (typeof storageOpt === 'object' && typeof storageOpt.loadComments === 'function') {
      adapter = storageOpt;
    } else if (typeof storageOpt === 'object' && storageOpt.type === 'rest') {
      adapter = createRestAdapter(storageOpt.endpoint, Object.assign({}, viewerHeaders, storageOpt.headers || {}));
    } else if (storageOpt === 'indexeddb') {
      adapter = createIndexedDBAdapter(docId);
    } else if (storageOpt === 'memory') {
      adapter = createMemoryAdapter();
    } else if (typeof storageOpt === 'string' && (storageOpt.indexOf('http') === 0 || storageOpt.indexOf('/') === 0)) {
      adapter = createRestAdapter(storageOpt, viewerHeaders);
    } else if (config.apiEndpoint) {
      adapter = createRestAdapter(config.apiEndpoint, viewerHeaders);
    } else {
      adapter = createLocalAdapter(docId);
    }

    var queueKey = 'omnicomment_offline_queue_' + docId;
    function readQueue() {
      try { return JSON.parse(localStorage.getItem(queueKey) || '[]'); } catch (_e) { return []; }
    }
    function writeQueue(q) {
      try { localStorage.setItem(queueKey, JSON.stringify(q)); } catch (_e) {}
    }
    function flushOfflineQueue() {
      var q = readQueue();
      if (!q.length) return Promise.resolve(0);
      writeQueue([]);
      return Promise.all(q.map(function (item) {
        return adapter.createComment(item).catch(function () {
          var cur = readQueue(); cur.push(item); writeQueue(cur);
        });
      })).then(function () { return q.length; });
    }

    var state = {
      comments: [],
      chipEl: null,
      composerEl: null,
      activeSelectedText: '',
      panelContainer: config.panelContainer || null
    };

    function removeFloatingUi() {
      if (state.chipEl && state.chipEl.parentNode) {
        state.chipEl.parentNode.removeChild(state.chipEl);
      }
      if (state.composerEl && state.composerEl.parentNode) {
        state.composerEl.parentNode.removeChild(state.composerEl);
      }
      state.chipEl = null;
      state.composerEl = null;
      state.activeSelectedText = '';
    }

    function openComposer(rect, selectedText) {
      if (state.composerEl && state.activeSelectedText === selectedText) {
        removeFloatingUi();
        return;
      }
      removeFloatingUi();
      state.activeSelectedText = selectedText;
      var box = document.createElement('div');
      box.className = 'omni-inline-composer';
      box.style.top = Math.max(8, window.scrollY + rect.bottom + 8) + 'px';
      box.style.left = Math.max(8, window.scrollX + rect.left) + 'px';
      box.innerHTML =
        '<div class="omni-inline-composer-quote">"' + escapeHtml(selectedText) + '"</div>' +
        '<div class="omni-tpl-row" style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px">' +
        '  <button type="button" class="omni-btn" data-tpl="Nit: ">Nit</button>' +
        '  <button type="button" class="omni-btn" data-tpl="Needs test coverage.">Needs test</button>' +
        '  <button type="button" class="omni-btn" data-tpl="LGTM">LGTM</button>' +
        '</div>' +
        '<textarea placeholder="Write a comment... (Ctrl+Enter to submit, Esc to cancel)"></textarea>' +
        '<div class="omni-inline-composer-actions" style="justify-content:space-between;align-items:center">' +
        '  <select class="omni-visibility-select" title="Visibility">' +
        '    <option value="public"' + (defaultVisibility === 'public' ? ' selected' : '') + '>🌐 Public</option>' +
        '    <option value="author_and_admin"' + (defaultVisibility === 'author_and_admin' ? ' selected' : '') + '>🔒 Author & Admin</option>' +
        '    <option value="private"' + (defaultVisibility === 'private' ? ' selected' : '') + '>👤 Private</option>' +
        '  </select>' +
        '  <div style="display:flex;gap:6px">' +
        (voiceEnabled ? '    <button type="button" class="omni-btn" data-action="voice" title="Record voice">🎙</button>' : '') +
        '    <button type="button" class="omni-btn" data-action="cancel">Cancel</button>' +
        '    <button type="button" class="omni-btn omni-btn-primary" data-action="submit">Add Comment</button>' +
        '  </div>' +
        '</div>';
      document.body.appendChild(box);
      state.composerEl = box;

      var textarea = box.querySelector('textarea');
      var tplBtns = box.querySelectorAll('[data-tpl]');
      for (var ti = 0; ti < tplBtns.length; ti++) {
        (function (b) {
          b.addEventListener('click', function () {
            if (textarea) { textarea.value = b.getAttribute('data-tpl') || ''; textarea.focus(); }
          });
        })(tplBtns[ti]);
      }
      var visSelect = box.querySelector('.omni-visibility-select');
      var draftVoice = null;
      var voiceBtn = box.querySelector('[data-action="voice"]');
      if (voiceBtn) {
        var mediaRec = null;
        var chunks = [];
        var recStart = 0;
        voiceBtn.addEventListener('click', function () {
          if (mediaRec && mediaRec.state !== 'inactive') { mediaRec.stop(); return; }
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') return;
          navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
            var mime = MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';
            chunks = [];
            recStart = Date.now();
            mediaRec = new MediaRecorder(stream, { mimeType: mime });
            mediaRec.ondataavailable = function (ev) { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
            mediaRec.onstop = function () {
              stream.getTracks().forEach(function (t) { t.stop(); });
              var dur = Math.max(0.1, Number(((Date.now() - recStart) / 1000).toFixed(1)));
              var fr = new FileReader();
              fr.onloadend = function () {
                draftVoice = { audioUrl: String(fr.result || ''), mimeType: mime, durationSec: dur };
                voiceBtn.textContent = '🎙 ✓';
              };
              fr.readAsDataURL(new Blob(chunks, { type: mime }));
              mediaRec = null;
            };
            mediaRec.start();
            voiceBtn.textContent = '⏹';
          }).catch(function () {});
        });
      }
      if (textarea) textarea.focus();

      function submit() {
        var text = textarea ? textarea.value.trim() : '';
        if (!text && !draftVoice) return;
        var payload = {
          anchor: {
            text: selectedText,
            startLine: 0,
            startChar: 0,
            endLine: 0,
            endChar: selectedText.length
          },
          content: text || '(voice comment)',
          author: author,
          visibility: visSelect ? visSelect.value : defaultVisibility,
          voice: draftVoice || undefined
        };
        adapter.createComment(payload).then(function (created) {
          removeFloatingUi();
          if (window.getSelection) {
            var sel = window.getSelection();
            if (sel) sel.removeAllRanges();
          }
          if (config.onCommentAdded && created) {
            config.onCommentAdded(created);
          }
          refresh();
        });
      }

      box.querySelector('[data-action="cancel"]').addEventListener('click', removeFloatingUi);
      box.querySelector('[data-action="submit"]').addEventListener('click', submit);
      if (textarea) {
        textarea.addEventListener('keydown', function (ev) {
          if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
            ev.preventDefault();
            submit();
          } else if (ev.key === 'Escape') {
            removeFloatingUi();
          }
        });
      }
    }

    function showSelectionChip(rect, selectedText) {
      removeFloatingUi();
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'omni-floating-chip';
      chip.textContent = '💬 Add Comment';
      chip.style.top = Math.max(8, window.scrollY + rect.top - 36) + 'px';
      chip.style.left = Math.max(8, window.scrollX + rect.left) + 'px';
      chip.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        openComposer(rect, selectedText);
      });
      document.body.appendChild(chip);
      state.chipEl = chip;
    }

    function onMouseUp(ev) {
      if (state.composerEl && state.composerEl.contains(ev.target)) return;
      if (state.chipEl && state.chipEl.contains(ev.target)) return;
      var targetEl = resolveTargetEl();
      if (!targetEl || !window.getSelection) return;
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        removeFloatingUi();
        return;
      }
      var range = sel.getRangeAt(0);
      if (!targetEl.contains(range.commonAncestorContainer)) return;
      var selectedText = sel.toString().trim();
      if (!selectedText) return;
      if (state.composerEl && state.activeSelectedText === selectedText) {
        removeFloatingUi();
        return;
      }
      var rect = range.getBoundingClientRect();
      showSelectionChip(rect, selectedText);
    }

    function onKeyDown(ev) {
      if (ev.key === 'Escape' && (state.composerEl || state.chipEl)) {
        ev.preventDefault();
        removeFloatingUi();
      }
    }

    var isHighlighting = false;
    var penMode = false;
    var activeInk = null;
    var focusedId = null;
    var triageFilter = 'all';

    function unwrapOldHighlights(targetEl) {
      if (!targetEl) return;
      var old = targetEl.querySelectorAll('mark.omni-web-highlight');
      for (var i = 0; i < old.length; i++) {
        var mk = old[i];
        var parent = mk.parentNode;
        if (!parent) continue;
        while (mk.firstChild) parent.insertBefore(mk.firstChild, mk);
        parent.removeChild(mk);
        parent.normalize();
      }
    }

    function highlightVisibleCommentsInDom(targetEl, visibleComments) {
      if (!targetEl || typeof document === 'undefined') return;
      var prevEls = document.querySelectorAll('.omni-web-element-highlight[data-omni-doc="' + docId.replace(/"/g, '') + '"]');
      for (var j = 0; j < prevEls.length; j++) {
        prevEls[j].classList.remove('omni-web-element-highlight');
        prevEls[j].removeAttribute('data-omni-element-comment-id');
        prevEls[j].removeAttribute('data-omni-doc');
      }
      isHighlighting = true;
      try {
        unwrapOldHighlights(targetEl);
        visibleComments.forEach(function (c) {
          if (c.anchor && c.anchor.element && c.anchor.element.selector) {
            try {
              var hostEl = document.querySelector(c.anchor.element.selector);
              if (hostEl) {
                hostEl.classList.add('omni-web-element-highlight');
                hostEl.setAttribute('data-omni-element-comment-id', c.id);
                hostEl.setAttribute('data-omni-doc', docId);
              }
            } catch (_e) {}
            return;
          }
          var q = c.anchor && c.anchor.text;
          if (!q || q.indexOf('[') === 0) return;
          var walker = document.createTreeWalker(targetEl, NodeFilter.SHOW_TEXT, null);
          var node;
          while ((node = walker.nextNode())) {
            var p = node.parentElement;
            if (!p || p.closest('.omni-panel, .omni-inline-composer, .omni-floating-chip, mark.omni-web-highlight')) continue;
            var idx = node.nodeValue.indexOf(q);
            if (idx >= 0) {
              var range = document.createRange();
              range.setStart(node, idx);
              range.setEnd(node, idx + q.length);
              var mark = document.createElement('mark');
              mark.className = 'omni-web-highlight';
              mark.setAttribute('data-comment-id', c.id);
              if (c.resolved) mark.setAttribute('data-resolved', 'true');
              try {
                range.surroundContents(mark);
              } catch (_e) {}
              break;
            }
          }
        });
      } finally {
        isHighlighting = false;
      }
    }

    function renderPanel() {
      var targetEl = resolveTargetEl();
      var visibleAll = state.comments.filter(function (c) { return canViewComment(c, viewer); });
      highlightVisibleCommentsInDom(targetEl, visibleAll);
      var visibleComments = visibleAll.filter(function (c) {
        if (triageFilter === 'open') return !c.resolved;
        if (triageFilter === 'resolved') return Boolean(c.resolved);
        if (triageFilter === 'admin') return c.visibility === 'author_and_admin' || c.visibility === 'private';
        return true;
      });
      if (!state.panelContainer) return;
      state.panelContainer.innerHTML = '';
      var wrapper = document.createElement('div');
      wrapper.className = 'omni-panel';
      var header = document.createElement('div');
      header.className = 'omni-panel-header';
      header.innerHTML =
        '<strong>💬 Comments (' + visibleComments.length + ')</strong>' +
        '<span style="display:inline-flex;gap:6px;align-items:center">' +
        '  <select class="omni-triage-select" title="Triage filter">' +
        '    <option value="all"' + (triageFilter === 'all' ? ' selected' : '') + '>All</option>' +
        '    <option value="open"' + (triageFilter === 'open' ? ' selected' : '') + '>Open</option>' +
        '    <option value="admin"' + (triageFilter === 'admin' ? ' selected' : '') + '>🔒 Admin-Only</option>' +
        '    <option value="resolved"' + (triageFilter === 'resolved' ? ' selected' : '') + '>Resolved</option>' +
        '  </select>' +
        '  <button type="button" class="omni-pen-btn" data-act="toggle-pen">' + (penMode ? '✒ Pen ON' : '✒ Pen') + '</button>' +
        '  <span class="omni-badge">' + escapeHtml(config.preset || 'documentation-site') + '</span>' +
        '</span>';
      header.querySelector('.omni-triage-select').addEventListener('change', function (ev) {
        triageFilter = ev.target.value || 'all';
        renderPanel();
      });
      header.querySelector('[data-act="toggle-pen"]').addEventListener('click', function () {
        penMode = !penMode;
        renderPanel();
      });
      wrapper.appendChild(header);

      if (visibleComments.length === 0) {
        var empty = document.createElement('p');
        empty.className = 'omni-empty';
        empty.textContent = 'Select any text in the document to add a comment.';
        wrapper.appendChild(empty);
      } else {
        visibleComments.forEach(function (comment) {
          var card = document.createElement('div');
          card.className = 'omni-card' + (comment.resolved ? ' is-resolved' : '') + (comment.id === focusedId ? ' is-focused' : '');
          card.setAttribute('data-comment-card-id', comment.id);
          var repliesHtml = (comment.replies || []).map(function (r) {
            return '<div class="omni-reply"><strong>' + escapeHtml(r.author) + ':</strong> ' + renderMathAndText(r.content) + '</div>';
          }).join('');
          var visBadge = comment.visibility && comment.visibility !== 'public'
            ? '<span class="omni-vis-badge">' + (comment.visibility === 'private' ? '👤 Private' : '🔒 Author & Admin') + '</span>'
            : '';
          var voiceHtml = voiceEnabled && comment.voice && comment.voice.audioUrl
            ? '<audio controls preload="metadata" style="width:100%;height:28px;margin-top:4px" src="' + escapeHtml(comment.voice.audioUrl) + '"></audio>'
            : '';
          var inkHtml = (comment.anchor && Array.isArray(comment.anchor.strokes) && comment.anchor.strokes.length)
            ? '<svg viewBox="0 0 1000 1000" preserveAspectRatio="none" style="width:100%;height:42px;border:1px solid #cbd5e1;border-radius:6px;margin-top:4px">' +
              comment.anchor.strokes.map(function (s) {
                var d = (s.points || []).map(function (pt, i) { return (i === 0 ? 'M ' : 'L ') + (pt.x * 1000).toFixed(1) + ' ' + (pt.y * 1000).toFixed(1); }).join(' ');
                return '<path fill="none" stroke="' + escapeHtml(s.color || '#ef4444') + '" stroke-width="18" stroke-linecap="round" d="' + d + '" />';
              }).join('') + '</svg>'
            : '';
          var thumbs = Array.isArray(comment.thumbsUp) ? comment.thumbsUp : [];
          var canEditVis = Boolean(viewer && (viewer.isAdmin || (viewer.userId && viewer.userId === comment.author)));
          var visControl = canEditVis
            ? '<select class="omni-card-vis-select" title="Change visibility">' +
              '<option value="public"' + (!comment.visibility || comment.visibility === 'public' ? ' selected' : '') + '>🌐 Public</option>' +
              '<option value="author_and_admin"' + (comment.visibility === 'author_and_admin' ? ' selected' : '') + '>🔒 Admin</option>' +
              '<option value="private"' + (comment.visibility === 'private' ? ' selected' : '') + '>👤 Private</option>' +
              '</select>'
            : '';
          var customFooter = typeof config.renderCardFooter === 'function'
            ? String(config.renderCardFooter(comment) || '')
            : '';
          card.innerHTML =
            '<div class="omni-card-meta">' +
            '  <strong>' + escapeHtml(comment.author) + ' ' + visBadge + '</strong>' +
            '  <span>' + visControl + ' ' + (comment.resolved ? '✓ Resolved' : 'Open') + '</span>' +
            '</div>' +
            '<blockquote class="omni-card-quote">"' + escapeHtml(comment.anchor && comment.anchor.text) + '"</blockquote>' +
            inkHtml +
            '<div class="omni-card-body">' + renderMathAndText(comment.content) + '</div>' +
            voiceHtml +
            customFooter +
            '<div class="omni-replies">' + repliesHtml + '</div>' +
            '<div class="omni-card-actions">' +
            '  <input type="text" class="omni-reply-input" placeholder="Reply..." />' +
            '  <button type="button" data-act="thumbs">👍' + (thumbs.length ? ' ' + thumbs.length : '') + '</button>' +
            '  <button type="button" data-act="reply">Reply</button>' +
            '  <button type="button" data-act="resolve">' + (comment.resolved ? 'Reopen' : 'Resolve') + '</button>' +
            '  <button type="button" data-act="delete">Delete</button>' +
            '</div>';

          var visSel = card.querySelector('.omni-card-vis-select');
          if (visSel) {
            visSel.addEventListener('change', function () {
              adapter.updateVisibility(comment.id, visSel.value).then(function () { broadcastChange(); return refresh(); });
            });
          }
          var replyInput = card.querySelector('.omni-reply-input');
          card.querySelector('[data-act="thumbs"]').addEventListener('click', function () {
            var next = thumbs.slice();
            var idx = next.indexOf(author);
            if (idx >= 0) next.splice(idx, 1);
            else next.push(author);
            adapter.toggleThumbsUp(comment.id, author, next).then(function () { broadcastChange(); return refresh(); });
          });
          card.querySelector('[data-act="reply"]').addEventListener('click', function () {
            var val = replyInput.value.trim();
            if (!val) return;
            adapter.addReply(comment.id, { content: val, author: author }).then(function () { broadcastChange(); return refresh(); });
          });
          card.querySelector('[data-act="resolve"]').addEventListener('click', function () {
            adapter.toggleResolve(comment.id, !comment.resolved).then(function () {
              if (config.onCommentResolved) config.onCommentResolved(comment.id);
              broadcastChange();
              refresh();
            });
          });
          card.querySelector('[data-act="delete"]').addEventListener('click', function () {
            adapter.deleteComment(comment.id).then(function () { broadcastChange(); return refresh(); });
          });
          wrapper.appendChild(card);
        });
      }
      state.panelContainer.appendChild(wrapper);
    }

    var bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('omnicomment_' + docId) : null;
    if (bc) {
      bc.onmessage = function () { refresh(); };
    }
    var ws = null;
    if (config.realtimeUrl && typeof WebSocket !== 'undefined') {
      try {
        ws = new WebSocket(config.realtimeUrl);
        ws.onmessage = function () { refresh(); };
      } catch (_e) {}
    }
    function broadcastChange() {
      if (bc) { try { bc.postMessage({ type: 'updated', docId: docId }); } catch (_e) {} }
    }

    function refresh() {
      return adapter.loadComments().then(function (comments) {
        state.comments = Array.isArray(comments) ? comments : [];
        renderPanel();
        return state.comments;
      });
    }

    var mutTimer = null;
    var mutObserver = null;
    if (typeof document !== 'undefined') {
      document.addEventListener('mouseup', onMouseUp);
      document.addEventListener('keydown', onKeyDown);
      document.addEventListener('click', function (ev) {
        var mk = ev.target && ev.target.closest && ev.target.closest('mark.omni-web-highlight');
        if (mk) {
          focusedId = mk.getAttribute('data-comment-id');
          renderPanel();
        }
      });
      document.addEventListener('pointerdown', function (ev) {
        if (!penMode && ev.pointerType !== 'pen') return;
        var targetEl = resolveTargetEl();
        if (!targetEl || !targetEl.contains(ev.target)) return;
        var r = targetEl.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) return;
        activeInk = {
          rect: r,
          points: [{ x: Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)) }]
        };
      });
      document.addEventListener('pointermove', function (ev) {
        if (!activeInk) return;
        var r = activeInk.rect;
        activeInk.points.push({ x: Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)) });
      });
      document.addEventListener('pointerup', function () {
        if (!activeInk) return;
        var pts = activeInk.points;
        activeInk = null;
        if (pts.length < 2) return;
        adapter.createComment({
          anchor: { text: '[Ink annotation]', startLine: 0, startChar: 0, endLine: 0, endChar: 0, strokes: [{ color: '#ef4444', width: 2.5, tool: 'pen', points: pts }] },
          content: '',
          author: author,
          visibility: defaultVisibility
        }).then(function () { broadcastChange(); return refresh(); });
      });
      var initialTarget = resolveTargetEl();
      if (initialTarget && typeof MutationObserver !== 'undefined') {
        mutObserver = new MutationObserver(function () {
          if (isHighlighting) return;
          clearTimeout(mutTimer);
          mutTimer = setTimeout(function () {
            highlightVisibleCommentsInDom(resolveTargetEl(), state.comments.filter(function (c) { return canViewComment(c, viewer); }));
          }, 80);
        });
        mutObserver.observe(initialTarget, { childList: true, subtree: true, characterData: true });
      }
      refresh();
    }

    function createCommentSafe(payload) {
      var nextPayload = payload;
      if (typeof config.onBeforeCreate === 'function') {
        var res = config.onBeforeCreate(payload);
        if (res === false) return Promise.resolve(null);
        if (res && typeof res === 'object') nextPayload = res;
      }
      return adapter.createComment(nextPayload).then(function (created) {
        if (created && typeof config.onMention === 'function') {
          var mentions = extractMentions(created.content);
          if (mentions.length) config.onMention(mentions, created);
        }
        if (config.onCommentAdded && created) config.onCommentAdded(created);
        broadcastChange();
        return refresh();
      }).catch(function (err) {
        if (config.offlineQueue) {
          var q = readQueue(); q.push(nextPayload); writeQueue(q);
          return state.comments;
        }
        throw err;
      });
    }

    if (typeof window !== 'undefined' && config.offlineQueue) {
      window.addEventListener('online', function () { flushOfflineQueue().then(refresh); });
    }

    return {
      refresh: refresh,
      flushOfflineQueue: flushOfflineQueue,
      getComments: function () { return state.comments.slice(); },
      addComment: function (payload) { return createCommentSafe(payload); },
      attachToElement: function (elOrSelector, label, content) {
        var selector = typeof elOrSelector === 'string'
          ? elOrSelector
          : (elOrSelector && elOrSelector.id ? '#' + elOrSelector.id : '');
        if (!selector) return Promise.resolve(null);
        var textLabel = label || selector;
        return createCommentSafe({
          anchor: { text: textLabel, startLine: 0, startChar: 0, endLine: 0, endChar: textLabel.length, element: { selector: selector, label: textLabel } },
          content: content || '',
          author: author,
          visibility: defaultVisibility
        });
      },
      deleteComment: function (id) { return adapter.deleteComment(id).then(function () { broadcastChange(); return refresh(); }); },
      destroy: function () {
        removeFloatingUi();
        if (mutObserver) mutObserver.disconnect();
        if (bc) bc.close();
        if (ws) ws.close();
        if (typeof document !== 'undefined') {
          document.removeEventListener('mouseup', onMouseUp);
          document.removeEventListener('keydown', onKeyDown);
        }
      }
    };
  }

  if (typeof HTMLElement !== 'undefined') {
    class OmniCommentElement extends HTMLElement {
      static get observedAttributes() {
        return ['preset', 'target', 'storage', 'document-id', 'api-endpoint', 'author', 'viewer-user', 'viewer-admin', 'default-visibility'];
      }
      connectedCallback() {
        if (typeof document === 'undefined') return;
        if (!this.shadowRoot && 'attachShadow' in this) {
          this.shadow = this.attachShadow({ mode: 'open' });
          var style = document.createElement('style');
          style.textContent =
            ':host { display: block; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin-top: 16px; }' +
            '.omni-panel { border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; background: #f8fafc; color: #0f172a; }' +
            '.omni-panel-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }' +
            '.omni-badge { display: inline-flex; padding: 2px 8px; border-radius: 999px; background: #2563eb; color: #fff; font-size: 11px; }' +
            '.omni-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; margin-top: 8px; }' +
            '.omni-card.is-resolved { opacity: 0.68; }' +
            '.omni-card-meta { display: flex; justify-content: space-between; font-size: 12px; color: #475569; }' +
            '.omni-card-quote { margin: 6px 0; padding-left: 8px; border-left: 3px solid #f59e0b; color: #334155; font-size: 12px; }' +
            '.omni-card-body { font-size: 13px; margin: 6px 0; }' +
            '.omni-reply { font-size: 12px; padding: 4px 8px; background: #f1f5f9; border-radius: 4px; margin-top: 4px; }' +
            '.omni-card-actions { display: flex; gap: 6px; margin-top: 8px; }' +
            '.omni-reply-input { flex: 1; padding: 4px 8px; border: 1px solid #cbd5e1; border-radius: 4px; font-size: 12px; }' +
            '.omni-card-actions button { padding: 4px 8px; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 4px; background: #f8fafc; cursor: pointer; }';
          this.container = document.createElement('div');
          this.container.className = 'omni-comment-root';
          this.shadow.appendChild(style);
          this.shadow.appendChild(this.container);
        }
        this.mountInstance();
      }
      disconnectedCallback() {
        if (this._instance) {
          this._instance.destroy();
          this._instance = null;
        }
      }
      attributeChangedCallback(_name, oldVal, newVal) {
        if (oldVal !== newVal && this.isConnected) {
          this.mountInstance();
        }
      }
      mountInstance() {
        if (this._instance) {
          this._instance.destroy();
        }
        this._instance = initOmniComment({
          target: this.getAttribute('target') || 'body',
          preset: this.getAttribute('preset') || 'documentation-site',
          storage: this.getAttribute('storage') || 'local',
          documentId: this.getAttribute('document-id') || undefined,
          apiEndpoint: this.getAttribute('api-endpoint') || undefined,
          author: this.getAttribute('author') || 'Guest',
          defaultVisibility: this.getAttribute('default-visibility') || 'public',
          viewer: {
            userId: this.getAttribute('viewer-user') || this.getAttribute('author') || 'Guest',
            isAdmin: this.getAttribute('viewer-admin') === 'true'
          },
          panelContainer: this.container
        });
      }
    }

    if (typeof customElements !== 'undefined' && !customElements.get('omni-comment')) {
      customElements.define('omni-comment', OmniCommentElement);
    }
    globalScope.OmniCommentElement = OmniCommentElement;
  }

  globalScope.initOmniComment = initOmniComment;
})(typeof window !== 'undefined' ? window : globalThis);
`;

function buildWebBundle() {
  fs.mkdirSync(DIST_WEB_DIR, { recursive: true });
  fs.writeFileSync(path.join(DIST_WEB_DIR, 'omnicomment-web.css'), WEB_CSS, 'utf8');
  fs.writeFileSync(path.join(DIST_WEB_DIR, 'omnicomment-web.js'), WEB_JS_CORE, 'utf8');
  const esmContent = `${WEB_JS_CORE}\nexport const initOmniComment = globalThis.initOmniComment;\nexport const OmniCommentElement = globalThis.OmniCommentElement;\n`;
  fs.writeFileSync(path.join(DIST_WEB_DIR, 'omnicomment-web.esm.js'), esmContent, 'utf8');
  const dtsContent = `export interface OmniWebViewer {
  userId?: string;
  isAdmin?: boolean;
}

export interface OmniWebOptions {
  target?: string | HTMLElement;
  documentId?: string;
  preset?: string;
  author?: string;
  viewer?: OmniWebViewer;
  defaultVisibility?: 'public' | 'author_and_admin' | 'private';
  voiceEnabled?: boolean;
  realtimeUrl?: string;
  offlineQueue?: boolean;
  storage?: 'local' | 'indexeddb' | 'memory' | string | { type: 'rest'; endpoint: string; headers?: Record<string, string> } | Record<string, any>;
  apiEndpoint?: string;
  panelContainer?: HTMLElement | null;
  onBeforeCreate?: (payload: any) => any;
  onMention?: (mentions: string[], comment: any) => void;
  renderCardFooter?: (comment: any) => string;
  onCommentAdded?: (comment: any) => void;
  onCommentResolved?: (commentId: string) => void;
}

export interface OmniCommentInstance {
  refresh(): Promise<any[]>;
  flushOfflineQueue(): Promise<number>;
  getComments(): any[];
  addComment(payload: any): Promise<any[]>;
  attachToElement(elOrSelector: string | HTMLElement, label?: string, content?: string): Promise<any>;
  deleteComment(id: string): Promise<any[]>;
  destroy(): void;
}

export function initOmniComment(options?: OmniWebOptions): OmniCommentInstance;
export class OmniCommentElement extends HTMLElement {}
`;
  fs.writeFileSync(path.join(DIST_WEB_DIR, 'omnicomment-web.d.ts'), dtsContent, 'utf8');

  const wrappersDir = path.join(DIST_WEB_DIR, 'wrappers');
  fs.mkdirSync(wrappersDir, { recursive: true });
  fs.writeFileSync(
    path.join(wrappersDir, 'react.mjs'),
    `import { useEffect, useRef } from 'react';
import { initOmniComment } from '../omnicomment-web.esm.js';

export function useOmniComment(options) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current = initOmniComment(options);
    return () => { ref.current?.destroy(); ref.current = null; };
  }, [options?.documentId, options?.author, options?.target]);
  return ref;
}
`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(wrappersDir, 'react.d.ts'),
    `import type { MutableRefObject } from 'react';
import type { OmniCommentInstance, OmniWebOptions } from '../omnicomment-web';
export function useOmniComment(options?: OmniWebOptions): MutableRefObject<OmniCommentInstance | null>;
`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(wrappersDir, 'vue.mjs'),
    `import { onBeforeUnmount, onMounted, ref } from 'vue';
import { initOmniComment } from '../omnicomment-web.esm.js';

export function useOmniComment(options) {
  const instance = ref(null);
  onMounted(() => { instance.value = initOmniComment(options); });
  onBeforeUnmount(() => { instance.value?.destroy(); instance.value = null; });
  return instance;
}
`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(wrappersDir, 'vue.d.ts'),
    `import type { OmniCommentInstance, OmniWebOptions } from '../omnicomment-web';
export function useOmniComment(options?: OmniWebOptions): { value: OmniCommentInstance | null };
`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(wrappersDir, 'angular.mjs'),
    `import { initOmniComment } from '../omnicomment-web.esm.js';

export function createOmniCommentController(options) {
  let instance = null;
  return {
    mount() {
      if (typeof window === 'undefined') return null;
      instance = initOmniComment(options);
      return instance;
    },
    destroy() {
      instance?.destroy();
      instance = null;
    }
  };
}
`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(wrappersDir, 'angular.d.ts'),
    `import type { OmniCommentInstance, OmniWebOptions } from '../omnicomment-web';
export function createOmniCommentController(options?: OmniWebOptions): {
  mount(): OmniCommentInstance | null;
  destroy(): void;
};
`,
    'utf8'
  );
  console.log('[build:web] Built dist/web/omnicomment-web.js, dist/web/omnicomment-web.esm.js, dist/web/omnicomment-web.d.ts, dist/web/wrappers/*, and dist/web/omnicomment-web.css');
}

function buildChromeExtension() {
  fs.mkdirSync(DIST_CHROME_DIR, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: 'OmniComment - Universal Web Annotator',
    version: '0.3.8',
    description: 'Select any text on any webpage to add inline comments, replies, and sync with a Python SQLite server or local storage.',
    permissions: ['storage', 'activeTab', 'contextMenus'],
    host_permissions: ['<all_urls>'],
    action: {
      default_popup: 'popup.html',
      default_title: 'OmniComment Annotations'
    },
    background: {
      service_worker: 'background.js'
    },
    content_scripts: [
      {
        matches: ['<all_urls>'],
        css: ['omnicomment-web.css'],
        js: ['omnicomment-web.js', 'contentScript.js'],
        run_at: 'document_idle'
      }
    ]
  };

  const backgroundJs = `chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'omnicomment-add',
    title: 'Add OmniComment on selection',
    contexts: ['selection']
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'omnicomment-add' && tab && tab.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'OMNICOMMENT_OPEN_COMPOSER', selectionText: info.selectionText || '' });
  }
});
`;

  const contentScriptJs = `(function () {
  if (window.__omniCommentChromeLoaded) return;
  window.__omniCommentChromeLoaded = true;

  var docId = encodeURIComponent(location.host + location.pathname);
  chrome.storage.sync.get(['apiBaseUrl', 'authorName'], function (cfg) {
    var apiBase = (cfg && cfg.apiBaseUrl) ? cfg.apiBaseUrl.replace(/\\/+$/, '') : '';
    var endpoint = apiBase ? (apiBase + '/api/documents/' + docId + '/comments') : undefined;
    window.__omniCommentInstance = window.initOmniComment({
      target: 'body',
      documentId: docId,
      author: (cfg && cfg.authorName) || 'ChromeUser',
      apiEndpoint: endpoint,
      storage: endpoint ? 'rest' : 'local'
    });
  });
})();
`;

  const popupHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>OmniComment</title>
  <style>
    body { width: 300px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 12px; color: #0f172a; }
    h3 { margin: 0 0 8px; font-size: 15px; }
    label { display: block; font-size: 12px; font-weight: 600; margin-top: 8px; }
    input { width: 100%; box-sizing: border-box; padding: 6px; margin-top: 4px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 12px; }
    button { margin-top: 10px; width: 100%; padding: 7px; background: #2563eb; color: #fff; border: none; border-radius: 6px; font-weight: 600; cursor: pointer; }
    .status { font-size: 11px; color: #16a34a; margin-top: 6px; }
  </style>
</head>
<body>
  <h3>💬 OmniComment Settings</h3>
  <label for="authorName">Author Name</label>
  <input id="authorName" type="text" placeholder="Alice" />
  <label for="apiBaseUrl">Python SQLite Server URL (optional)</label>
  <input id="apiBaseUrl" type="text" placeholder="http://localhost:8000" />
  <button id="saveBtn" type="button">Save Settings</button>
  <div id="status" class="status"></div>
  <script src="popup.js"></script>
</body>
</html>
`;

  const popupJs = `document.addEventListener('DOMContentLoaded', function () {
  var authorInput = document.getElementById('authorName');
  var apiInput = document.getElementById('apiBaseUrl');
  var statusEl = document.getElementById('status');

  chrome.storage.sync.get(['authorName', 'apiBaseUrl'], function (cfg) {
    if (cfg.authorName) authorInput.value = cfg.authorName;
    if (cfg.apiBaseUrl) apiInput.value = cfg.apiBaseUrl;
  });

  document.getElementById('saveBtn').addEventListener('click', function () {
    chrome.storage.sync.set({
      authorName: authorInput.value.trim() || 'ChromeUser',
      apiBaseUrl: apiInput.value.trim()
    }, function () {
      statusEl.textContent = 'Saved! Reload tab to apply.';
    });
  });
});
`;

  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'omnicomment-web.css'), WEB_CSS, 'utf8');
  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'omnicomment-web.js'), WEB_JS_CORE, 'utf8');
  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'background.js'), backgroundJs, 'utf8');
  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'contentScript.js'), contentScriptJs, 'utf8');
  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'popup.html'), popupHtml, 'utf8');
  fs.writeFileSync(path.join(DIST_CHROME_DIR, 'popup.js'), popupJs, 'utf8');
  console.log('[build:chrome] Built unpacked Manifest V3 extension in dist/chrome-extension/');
}

function main() {
  const targetArg = process.argv.find((a) => a.startsWith('--target='));
  const target = targetArg ? targetArg.split('=')[1] : 'all';
  if (target === 'web' || target === 'all') {
    buildWebBundle();
  }
  if (target === 'chrome' || target === 'all') {
    buildChromeExtension();
  }
}

main();

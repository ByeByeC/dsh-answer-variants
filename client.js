/**
 * answer-variants — browser half.
 *
 * Registers one entry in `conversation.chat.assistant-actions`: the turn's
 * action strip gets a compact version control (‹ n/m › + 重新生成). The strip
 * only renders on the message that the host marks as the captured turn's
 * anchor, so historical turns do not offer controls that the host would reject.
 *
 * Clicking a version calls the host's CAS-guarded select route and then switches
 * the whole conversation with `ctx.uiWorkspace.openSession(sessionId)`; the
 * host confirms the target session in the response, so the client never guesses.
 *
 * @module @byebyec/dsh-answer-variants/client
 */
window.__ModuleLoader__.load({
  id: '@byebyec/dsh-answer-variants',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var UI = require('@deepseek-ai/dsh-client-ui-primitives')
    var h = React.createElement

    var NS = 'answerVariants'
    var STYLE_ID = '@byebyec/dsh-answer-variants/versions.css'
    var ENTRY_ID = 'answer-variants'
    var ENTRY_ORDER = 30
    var POLL_MS = 700
    var ANCHOR_RETRY_MS = 1200
    var ANCHOR_MAX_ATTEMPTS = 6
    var NOTICE_MS = 6000
    var ROUTES = {
      resolve: '/api/answer-variants/resolve',
      view: '/api/answer-variants/view',
      adopt: '/api/answer-variants/adopt',
      retry: '/api/answer-variants/retry',
      rewrite: '/api/answer-variants/rewrite',
      visible: '/api/answer-variants/rewrite/visible',
      left: '/api/answer-variants/rewrite/left',
      select: '/api/answer-variants/select',
      styles: '/api/answer-variants/styles',
      updateStyles: '/api/answer-variants/styles/update',
      cancel: '/api/answer-variants/cancel',
      status: '/api/answer-variants/status',
    }

    // Host primitives own materials, buttons and dialogs; CSS here only composes them.
    var CSS = [
      '.av-root,.av-row { display: inline-flex; align-items: center; gap: 2px; }',
      '.av-root { min-width: 0; }',
      '.av-row { flex-shrink: 0; }',
      '.av-row .av-retry,.av-row .av-rewrite { white-space: nowrap; flex-shrink: 0; }',
      '.av-row .av-icon,.av-row .av-count,.av-row .av-retry,.av-row .av-rewrite,.av-row .av-cancel { height: calc(24px + var(--dsh-content-font-delta,0px)); padding: 0 4px; font-size: var(--dsh-content-font-size-secondary,13px); color: var(--dsw-alias-label-tertiary); }',
      '.av-row .av-icon { width: 24px; padding: 0; }',
      '.av-row .av-retry .av-spinner,.av-row .av-rewrite .av-spinner { margin-right: 6px; }',
      '.av-spinner { display: inline-flex; flex: 0 0 auto; width: 12px; height: 12px; }',
      '.av-spinner svg { display: block; width: 12px; height: 12px; animation: av-spin .8s linear infinite; }',
      '.av-spinner-track { fill: none; stroke: currentColor; stroke-width: 2; opacity: .22; }',
      '.av-spinner-arc { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-dasharray: 11 27; }',
      '@keyframes av-spin { to { transform: rotate(360deg); } }',
      '@media (prefers-reduced-motion: reduce) { .av-spinner svg { animation: none; } .av-spinner-arc { stroke-dasharray: 14 27; } }',
      '.av-count { font-variant-numeric: tabular-nums; }',
      '.av-live-rewrite { display: flex; gap: 10px; align-items: center; justify-content: center; padding: 8px 0; color: var(--dsw-alias-label-secondary); }',
      '[data-composer-seat]:has(.av-live-rewrite) [data-composer-card] { interactivity: inert; opacity: .6; }',
      '.av-notice { font-size: var(--dsh-content-font-size-secondary,13px); color: var(--dsw-alias-label-secondary); }',
      '.av-notice { margin-left: 6px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.av-failure,.av-error { color: var(--dsw-alias-label-error); }',
      '.av-dialog { width: min(480px,calc(100vw - 32px)); }',
      '.av-fields { display: flex; flex-direction: column; gap: 16px; }',
      '.av-field { display: flex; flex-direction: column; gap: 8px; min-width: 0; }',
      '.av-label { font-size: 14px; color: var(--dsw-alias-label-primary); }',
      '.av-style-line,.av-form-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
      '.av-style-menu { flex: 1; min-width: 0; }',
      '.av-style-menu > * { width: 100%; }',
      '.av-style-picker { width: 100%; min-width: 0; justify-content: space-between; }',
      '.av-style-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.av-help,.av-error { margin: 0; font-size: 12px; line-height: 18px; }',
      '.av-help { color: var(--dsw-alias-label-secondary); }',
      '.av-guide { width: 100%; box-sizing: border-box; min-height: 104px; max-height: 35vh; resize: vertical; padding: 10px 12px; border: .5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); outline: none; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 14px; line-height: 22px; }',
      '.av-guide::placeholder { color: var(--dsw-alias-label-tertiary); }',
      '.av-guide:focus { border-color: var(--dsw-alias-state-business-primary); }',
      '.av-style-name { width: 100%; box-sizing: border-box; }',
      '.av-saved-styles { display: flex; gap: 6px; flex-wrap: wrap; }',
      '.av-saved-styles > button { max-width: 100%; min-width: 0; }',
      '.av-saved-styles [aria-pressed="true"] { background: var(--dsw-alias-button-ghost-active-fill); }',
      '.av-quick { display: flex; gap: 6px; flex-wrap: wrap; max-height: 134px; overflow-y: auto; }',
      '.av-quick button,.av-history button { max-width: 100%; min-width: 0; }',
      '.av-history { display: grid; gap: 2px; min-width: 0; }',
      '.av-history button { justify-content: flex-start; }',
      '.av-fields .av-compact { min-height: 62px; }',
      '.av-version-meta { flex-shrink: 0; }',
      '.av-version-list { display: flex; flex-direction: column; gap: 4px; }',
      '.av-version { justify-content: space-between; width: 100%; }',
      '.av-version[data-selected="true"] { background: var(--dsw-alias-button-ghost-active-fill); font-weight: 500; }',
      '.av-version-meta { color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.av-delete { color: var(--dsw-alias-label-error); margin-right: auto; }',
    ].join('\n')

    var DICT = {
      zh: {
        'action.prev': '上一个版本',
        'action.next': '下一个版本',
        'action.versions': '回答版本',
        'action.retry': '重新回答',
        'action.again': '重试',
        'action.editGuide': '修改要求',
        'version.original': '原始回答',
        'version.followUp': '有后续',
        'styles.recent': '最近用过',
        'styles.setDefault': '设为默认',
        'styles.isDefault': '默认风格',
        'styles.quick': '点选立即改写',
        'styles.natural': '去 AI 味',
        'styles.chat': '更口语化',
        'styles.naturalGuide': '用自然、具体的措辞，删掉套话和不必要的总结，保留事实和细节。',
        'styles.chatGuide': '像和朋友解释一样，用短句和日常用语表达，保留事实和细节。',
        'styles.enter': '回车提交，Shift + 回车换行',
        'styles.edit': '风格设置',
        'action.rewrite': '修改回复',
        'action.rewriting': '修改中…',
        'guide.retryHelp': '从原问题重新执行本轮任务，可能再次调用工具。',
        'guide.rewriteHelp': '基于现有答案修改文字，不重新执行工具；修改后保存为新版本，可切回原版。',
        'action.cancel': '停止',
        'action.generate': '生成',
        'action.close': '关闭',
        'action.running': '生成中…',
        'action.notLoaded': '插件宿主未就绪（重启应用后再试）',
        'action.staleTurn': '这一轮已经变化，请刷新后重试',
        'action.history': '只能重跑或修改当前分支的最后一轮',
        'action.empty': '还没有其他版本',
        'guide.placeholder': '本次回答要求（只对这一次生成生效）',
        'preset.default': '默认',
        'preset.brief': '简洁',
        'preset.analysis': '展开分析',
        'status.running': '生成中',
        'status.ready': '完成',
        'status.failed': '失败',
        'status.cancelled': '已取消',
        'notice.ready': '已生成新版本',
        'notice.saved': '新版本已保存；会话已有变化，未自动切换。',
        'notice.attachment': '切换版本不会保留输入框里未发送的附件；再次点击同一版本以确认切换。',
        'notice.generateAttachment': '输入框有未发送的附件。生成会切换页面，附件不会保留。可以先关闭弹窗处理附件。',
        'action.confirmGenerate': '放弃附件并生成',
        'notice.statusLost': '暂时无法确认生成状态，正在重连…',
        'notice.generating': '生成中暂不能切换版本，请先停止或等待完成。',
        'notice.cancelled': '已停止生成',
        'notice.failed': '生成失败：{message}',
        'notice.selected': '已切换到该版本',
        'styles.label': '回答风格',
        'styles.manage': '管理风格',
        'styles.title': '管理回答风格',
        'styles.description': '风格保存在插件配置中，可在其它会话复用；本次要求只影响这一次生成。',
        'styles.name': '风格名称',
        'styles.namePlaceholder': '例如：代码审查、产品说明',
        'styles.instruction': '回答要求',
        'styles.currentGuide': '本次要求',
        'styles.save': '保存并使用',
        'styles.saveAs': '保存为新风格',
        'styles.new': '新建风格',
        'styles.empty': '还没有保存的自定义风格',
        'styles.back': '返回',
        'styles.delete': '删除风格',
        'styles.confirmDelete': '确认删除',
        'styles.saved': '已保存的风格',
        'styles.loading': '正在读取风格…',
        'styles.saving': '正在保存…',
        'styles.persistence': '风格只用于本次，设为默认后才会在其他会话中使用。',
        'styles.changed': '风格配置已变化，请重新选择风格后再生成。',
        'notice.hasContinuation': '该版本后面已有对话，P1 暂不支持切换（先另开分支）',
      },
      en: {
        'action.prev': 'Previous version',
        'action.next': 'Next version',
        'action.versions': 'Answer versions',
        'action.retry': 'Rerun turn',
        'action.again': 'Retry',
        'action.editGuide': 'Edit instructions',
        'version.original': 'Original answer',
        'version.followUp': 'Has follow-ups',
        'styles.recent': 'Recently used',
        'styles.setDefault': 'Set as default',
        'styles.isDefault': 'Default style',
        'styles.quick': 'Click to revise immediately',
        'styles.natural': 'More natural',
        'styles.chat': 'Conversational',
        'styles.naturalGuide': 'Use concrete, natural wording. Remove filler and formulaic summaries while keeping facts and details.',
        'styles.chatGuide': 'Explain it to a friend in everyday language. Keep the facts and details.',
        'styles.enter': 'Enter to submit, Shift + Enter for a new line',
        'styles.edit': 'Style settings',
        'action.rewrite': 'Revise answer',
        'action.rewriting': 'Revising…',
        'guide.retryHelp': 'Run the original question again. Tools may be called again.',
        'guide.rewriteHelp': 'Revise the existing answer without rerunning tools. Save as a new version and keep the original.',
        'action.cancel': 'Stop',
        'action.generate': 'Generate',
        'action.close': 'Close',
        'action.running': 'Generating…',
        'action.notLoaded': 'Plugin host is not ready (restart the app)',
        'action.staleTurn': 'This turn changed — refresh and retry',
        'action.history': 'Only the last turn of this branch can be rerun or revised',
        'action.empty': 'No other versions yet',
        'guide.placeholder': 'Guidance for this generation only',
        'preset.default': 'Default',
        'preset.brief': 'Brief',
        'preset.analysis': 'Analysis',
        'status.running': 'Running',
        'status.ready': 'Complete',
        'status.failed': 'Failed',
        'status.cancelled': 'Cancelled',
        'notice.ready': 'New version ready',
        'notice.saved': 'New version saved. The conversation changed, so it was not switched.',
        'notice.attachment': 'Switching versions drops unsent attachments; click the same version again to confirm.',
        'notice.generateAttachment': 'Generating switches sessions and drops unsent attachments. Close this dialog to keep them.',
        'action.confirmGenerate': 'Discard attachments and generate',
        'notice.statusLost': 'Generation status unavailable. Reconnecting…',
        'notice.generating': 'Switching versions is unavailable while a generation is running; stop it or wait.',
        'notice.cancelled': 'Generation stopped',
        'notice.failed': 'Generation failed: {message}',
        'notice.selected': 'Switched to that version',
        'styles.label': 'Answer style',
        'styles.manage': 'Manage styles',
        'styles.title': 'Manage answer styles',
        'styles.description': 'Saved styles can be reused across sessions. Guidance applies only to this generation.',
        'styles.name': 'Style name',
        'styles.namePlaceholder': 'For example: Code review',
        'styles.instruction': 'Instructions',
        'styles.currentGuide': 'Guidance for this generation',
        'styles.save': 'Save and use',
        'styles.saveAs': 'Save as a new style',
        'styles.new': 'New style',
        'styles.empty': 'No saved custom styles yet',
        'styles.back': 'Back',
        'styles.delete': 'Delete style',
        'styles.confirmDelete': 'Confirm deletion',
        'styles.saved': 'Saved styles',
        'styles.loading': 'Loading styles…',
        'styles.saving': 'Saving…',
        'styles.persistence': 'A selection applies once. Set a default explicitly to reuse it in other chats.',
        'styles.changed': 'Styles changed in another page. Select a style again before generating.',
        'notice.hasContinuation': 'That version already has later turns; switching is not supported yet',
      },
    }

    function ensureStyle() {
      if (typeof document === 'undefined') return
      if (document.querySelector('style[data-plugin-css=' + JSON.stringify(STYLE_ID) + ']') !== null) return
      var tag = document.createElement('style')
      tag.dataset.plugin = '@byebyec/dsh-answer-variants'
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    function messageOf(error) {
      return error && typeof error.message === 'string' ? error.message : String(error)
    }

    async function post(url, body, signal) {
      var response = await fetch(url, {
        signal: signal,
        method: 'POST',
        credentials: 'include',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      var payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (payload === null || payload.ok !== true) {
        var error = new Error(payload !== null && typeof payload.message === 'string' ? payload.message : 'HTTP ' + response.status)
        error.code = payload !== null && typeof payload.code === 'string' ? payload.code : 'HTTP_' + response.status
        error.status = response.status
        throw error
      }
      return payload
    }

    function newId(prefix) {
      return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
    }

    function hash(text) {
      var value = 5381
      for (var index = 0; index < text.length; index += 1) value = ((value << 5) + value + text.charCodeAt(index)) | 0
      return 'h' + Math.abs(value).toString(36)
    }

    // Only keep a small, in-memory list of recent prompts per conversation.
    var recentPrompts = new Map()
    var recentStyles = []
    function remember(id, guide, preset) {
      if (preset && preset.id) {
        recentStyles = [preset.id].concat(recentStyles.filter(function (key) { return key !== preset.id })).slice(0, 6)
      } else if (guide) {
        var recent = recentPrompts.get(id) || []
        recentPrompts.delete(id)
        recentPrompts.set(id, [guide].concat(recent.filter(function (text) { return text !== guide })).slice(0, 3))
        if (recentPrompts.size > 30) recentPrompts.delete(recentPrompts.keys().next().value)
      }
    }

    function createController(ctx, sessionId, t) {
      var state = { phase: 'idle', view: null, error: null, running: null, notice: null, conversationId: sessionId }
      var pendingAttachmentSwitch = null
      var lastAttempt = null
      var listeners = new Set()
      var pollTimer = null
      var disposed = false
      var missingAnchors = new Set()
      var anchorRetryTimer = null
      var reconcilingAnchors = false
      var attachments = 0
      var visible = true
      var reentering = false
      var restoreLive = false
      var openingTarget = null

      function snapshot() { return state }
      function emit(patch) {
        state = Object.assign({}, state, patch)
        if (disposed) return
        listeners.forEach(function (listener) { listener(state) })
      }
      function subscribe(listener) {
        listeners.add(listener)
        return function () { listeners.delete(listener) }
      }
      function dispose() {
        disposed = true
        stopPolling()
        if (loadRetryTimer !== null) { clearTimeout(loadRetryTimer); loadRetryTimer = null }
        if (anchorRetryTimer !== null) { clearTimeout(anchorRetryTimer); anchorRetryTimer = null }
        missingAnchors.clear()
        listeners.clear()
      }

      function hasPendingAttachment() {
        try {
          var session = Array.from(document.querySelectorAll('[data-conversation-session]')).find(function (element) {
            return element.getAttribute('data-conversation-session') === sessionId
          })
          var composer = (session || document).querySelector('[contenteditable="true"]')
          if (composer === null) return false
          // DSH mounts file cards and image thumbnails in the composer's rail.
          // A filename mentioned in the text of the draft isn't an attachment.
          var root = composer.closest('[data-composer-seat], [class*="_composerStack"]')
          return !!(root && root.querySelector('[class*="_rail"] [class*="_item"]'))
        } catch { return false }
      }

      function openSession(target) {
        if (typeof target !== 'string' || target === '') return
        var workspace = ctx.get('uiWorkspace')
        if (workspace !== undefined && workspace !== null && typeof workspace.openSession === 'function') {
          try { workspace.openSession(target) } catch {}
        }
      }

      function attach() {
        attachments += 1
        visible = true
      }

      function detach() {
        attachments = Math.max(0, attachments - 1)
        if (attachments > 0) return
        visible = false
        reentering = true
        restoreLive = false
        openingTarget = null
      }

      function openIfCurrent(target) {
        if (disposed || !visible || typeof target !== 'string' || target === sessionId || target === openingTarget) return
        var workspace = ctx.get('uiWorkspace')
        var sessions = ctx.get('sessions')
        var selection = workspace && workspace.selection && typeof workspace.selection.getSnapshot === 'function' && workspace.selection.getSnapshot()
        var sessionList = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function' && sessions.list.getSnapshot()
        var current = selection && selection.sessionId ? selection.sessionId : sessionList && sessionList.current
        if (current && current !== sessionId) return
        if (workspace && typeof workspace.openSession === 'function') {
          openingTarget = target
          try { workspace.openSession(target) } catch { openingTarget = null }
        }
      }

      function returnFromEdit(runId, target) {
        openIfCurrent(target)
        if (!sessionId.startsWith('answer-rewrite-')) return
        var workspace = ctx.get('uiWorkspace')
        var selection = workspace && workspace.selection && workspace.selection.getSnapshot()
        if (selection && selection.sessionId && selection.sessionId !== sessionId) {
          void post(ROUTES.left, { sessionId: sessionId, runId: runId }).catch(function () {})
        }
      }

      function synchronizeView(view, returning) {
        if (!view) return
        var live = liveRunOf(view)
        if (live !== null && returning) {
          restoreLive = true
          if (live.state === 'RUNNING' || (live.kind === 'rewrite' && live.state === 'SUBMITTED')) openIfCurrent(live.sessionId)
          return
        }
        if (live === null && returning) openIfCurrent(view.activeSessionId)
      }

      function lastTurn() {
        var view = state.view
        if (!view || !Array.isArray(view.turns)) return null
        // The newest turn may belong to a different path. A fresh continuation
        // may also share its parent's answer until its first follow-up.
        var head = view.activeHeadRef
        return view.turns.find(function (turn) {
          return turn.variants.some(function (variant) {
            return variant.selected && (variant.branchId === view.activeBranchId ||
              (head && variant.sessionId === head.sessionId && variant.responseEndSeq === head.seq))
          })
        }) || null
      }

      function currentHead() {
        var view = state.view
        if (view === null || view === undefined) return null
        var head = view.activeHeadRef
        if (head && typeof head.sessionId === 'string' && typeof head.seq === 'number') return head
        return null
      }

      var loadRetryTimer = null
      var loadAttempts = 0

      function isTransientLoadError(error) {
        return (error && ['NOT_LIVE', 'NOT_MATERIALIZED', 'NO_COMPLETED_TURN'].indexOf(error.code) !== -1)
          || /completed turn|NO_COMPLETED_TURN|not ready|stale/i.test(messageOf(error))
      }

      function liveRunOf(view) {
        if (view === null || view === undefined || !Array.isArray(view.runs)) return null
        var live = view.runs.filter(function (run) {
          return run && (run.state === 'PREPARING' || run.state === 'SUBMITTED' || run.state === 'RUNNING' || run.settling)
        })
        return live.length > 0 ? live[live.length - 1] : null
      }

      function adoptLiveRun(view) {
        if (disposed) return
        var live = liveRunOf(view)
        if (live === null) return
        if (state.running !== null && state.running.runId === live.runId) return
        emit({ running: { runId: live.runId, turnId: live.turnId, kind: live.kind || 'retry', sessionId: live.sessionId }, notice: null })
        watchStatus(live.runId)
      }

      async function load(force) {
        if (disposed || (state.phase === 'loading' && force !== 'retry')) return
        var returning = reentering
        if (state.phase === 'ready' && !returning && force !== true) return
        reentering = false
        emit({ phase: state.view === null ? 'loading' : state.phase })
        try {
          if (state.view !== null) {
            if (returning) synchronizeView(await readView(), true)
            else await refresh()
            return
          }
          // A candidate session belongs to a logical conversation started on the
          // base session; resolve first so switching never loses the version list.
          var resolved = await post(ROUTES.resolve, { sessionId: sessionId })
          if (resolved.found === true && resolved.view !== null && resolved.view !== undefined) {
            emit({ phase: 'ready', view: resolved.view, error: null, conversationId: resolved.view.conversationId })
            adoptLiveRun(resolved.view)
            synchronizeView(resolved.view, true)
            return
          }
          var payload = await post(ROUTES.adopt, { conversationId: sessionId, sessionId: sessionId, turnId: 'turn@' + sessionId })
          loadAttempts = 0
          emit({ phase: 'ready', view: payload.view, error: null, conversationId: payload.view.conversationId })
          adoptLiveRun(payload.view)
          synchronizeView(payload.view, returning || reentering)
        } catch (error) {
          var message = messageOf(error)
          console.warn('[answer-variants] load failed:', message)
          // The first render can happen while the turn is still streaming; the
          // host only adopts completed turns, so retry until it finishes.
          if (isTransientLoadError(error) && loadAttempts < 25) {
            loadAttempts += 1
            if (loadRetryTimer !== null) clearTimeout(loadRetryTimer)
            emit({ phase: 'loading' })
            loadRetryTimer = setTimeout(function () { loadRetryTimer = null; load('retry') }, 1200)
            return
          }
          emit({ phase: 'error', error: message })
        }
      }

      async function readView(strict) {
        var running = state.running
        try {
          var payload = await post(ROUTES.view, { conversationId: state.conversationId }, AbortSignal.timeout(5000))
          var view = payload.view
          if (disposed || running !== state.running || (state.view && view.storeRevision < state.view.storeRevision)) return state.view
          emit({ phase: 'ready', view: view, error: null, conversationId: view.conversationId })
          adoptLiveRun(view)
          return view
        } catch (error) {
          if (strict) throw error
          return state.view
        }
      }

      var refreshPromise = null
      async function refreshResult() {
        if (refreshPromise !== null) return refreshPromise
        refreshPromise = (async function () {
          try {
            // Never register the preview as a new base turn while its rerun is still settling.
            var live = liveRunOf(state.view)
            if (live && live.sessionId === sessionId) return { view: await readView(), error: null }
            // adopt is idempotent for known turns and registers a new completed turn
            var running = state.running
            var payload = await post(ROUTES.adopt, {
              conversationId: state.conversationId,
              sessionId: sessionId,
              turnId: 'turn@' + sessionId,
            })
            if (disposed || running !== state.running || (state.view && payload.view.storeRevision < state.view.storeRevision)) {
              return { view: state.view, error: null }
            }
            emit({ phase: 'ready', view: payload.view, error: null, conversationId: payload.view.conversationId })
            adoptLiveRun(payload.view)
            return { view: payload.view, error: null }
          } catch (error) {
            console.warn('[answer-variants] refresh failed:', messageOf(error))
            return { view: state.view, error: error }
          } finally {
            refreshPromise = null
          }
        })()
        return refreshPromise
      }

      async function refresh() {
        return (await refreshResult()).view
      }

      function turnForMessage(messageId) {
        var view = state.view
        if (view === null || !Array.isArray(view.turns)) return null
        // Historical strips keep their own turn's version list; each variant
        // records the anchor of its assistant message.
        for (var turnIndex = view.turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
          var turn = view.turns[turnIndex]
          if (turn.anchorMessageId === messageId) return turn
          for (var index = 0; index < turn.variants.length; index += 1) {
            if (turn.variants[index].anchorMessageId === messageId) return turn
          }
        }
        return null
      }

      function ensureAnchor(messageId) {
        if (disposed || turnForMessage(messageId) !== null) return
        missingAnchors.add(messageId)
        if (!reconcilingAnchors && anchorRetryTimer === null) void reconcileAnchors(1)
      }

      async function reconcileAnchors(attempt) {
        if (disposed || missingAnchors.size === 0) return
        reconcilingAnchors = true
        var result = await refreshResult()
        reconcilingAnchors = false
        if (disposed) return
        missingAnchors.forEach(function (messageId) {
          if (turnForMessage(messageId) !== null) missingAnchors.delete(messageId)
        })
        if (missingAnchors.size === 0) return
        // The rendered message can lead the durable host turn. Adoption can
        // temporarily reject or succeed with the prior turn's anchors.
        if (attempt >= ANCHOR_MAX_ATTEMPTS || (result.error !== null && !isTransientLoadError(result.error))) {
          missingAnchors.clear()
          return
        }
        anchorRetryTimer = setTimeout(function () {
          anchorRetryTimer = null
          return reconcileAnchors(attempt + 1)
        }, ANCHOR_RETRY_MS)
      }

      function isCurrentRun(runId) {
        return !disposed && state.running !== null && state.running.runId === runId
      }

      function stopPolling() {
        if (pollTimer !== null) clearInterval(pollTimer)
        pollTimer = null
        restoreLive = false
      }

      function watchStatus(runId) {
        if (pollTimer !== null) clearInterval(pollTimer)
        var switching = state.running.kind === 'rewrite' && !state.running.sessionId
        var polling = false
        var failures = 0
        function setDisconnected(disconnected) {
          if (!!state.running.disconnected === disconnected) return
          emit({ running: Object.assign({}, state.running, { disconnected: disconnected }) })
          clearInterval(pollTimer)
          pollTimer = setInterval(poll, disconnected ? 3000 : switching ? 100 : POLL_MS)
        }
        async function poll() {
          if (polling || !isCurrentRun(runId)) return
          polling = true
          try {
            var run, view
            try {
              var payload = await post(ROUTES.status, { conversationId: state.conversationId, runId: runId }, AbortSignal.timeout(5000))
              run = payload.run
              if (!run || !run.state) throw new Error('Missing run status')
            } catch (error) {
              if (!isCurrentRun(runId) || failures < 2) throw error
              // A lost status endpoint need not strand the page if the full view is reachable.
              view = await readView(true)
              run = view.runs.find(function (entry) { return entry.runId === runId })
              if (!run) throw error
            }
            if (!isCurrentRun(runId)) return
            var terminal = !run.settling && (run.state === 'READY' || run.state === 'FAILED' || run.state === 'CANCELLED' || run.state === 'RECOVERY_REQUIRED')
            if (!terminal) {
              failures = 0
              setDisconnected(false)
              if (run && run.sessionId && state.running.kind === 'rewrite' && (run.state === 'SUBMITTED' || run.state === 'RUNNING')) {
                if (switching) {
                  emit({ running: Object.assign({}, state.running, { sessionId: run.sessionId }) })
                  watchStatus(runId)
                }
                if (switching || restoreLive) openIfCurrent(run.sessionId)
              } else if (restoreLive && run && run.state === 'RUNNING') openIfCurrent(run.sessionId)
              return
            }
            if (!view) view = await readView(true)
            if (!isCurrentRun(runId) || liveRunOf(view) !== null) return
            stopPolling()
            if (run.state === 'READY') {
              var activated = run.branchId ? view.activeBranchId === run.branchId : run.sessionId && view.activeSessionId === run.sessionId
              emit({ running: null, notice: { tone: 'notice', text: t(activated ? 'notice.ready' : 'notice.saved') } })
              if (activated || run.sessionId === sessionId) openIfCurrent(view && view.activeSessionId)
            } else {
              emit({ running: null, notice: run.state === 'FAILED'
                ? { tone: 'failure', text: t('notice.failed', { message: run.error || '' }) }
                : { tone: 'notice', text: t('notice.cancelled') } })
              if (run.sessionId === sessionId) returnFromEdit(runId, view && view.activeSessionId)
            }
          } catch (error) {
            if (!isCurrentRun(runId)) return
            failures += 1
            if (failures === 3) {
              console.warn('[answer-variants] status unavailable:', messageOf(error))
              setDisconnected(true)
            }
          } finally { polling = false }
        }
        pollTimer = setInterval(poll, switching ? 100 : POLL_MS)
      }

      async function retry(turnId, guideText, preset, kind, options) {
        kind = kind === 'rewrite' ? 'rewrite' : 'retry'
        var view = state.view
        if (view === null) return { ok: false, text: t('action.notLoaded') }
        var turn = lastTurn()
        if (turn === null || turn.turnId !== turnId) {
          emit({ notice: { tone: 'failure', text: t('action.staleTurn') } })
          return { ok: false, text: t('action.staleTurn') }
        }
        if (state.running !== null) return { ok: false, busy: true }
        if (hasPendingAttachment() && !(options && options.confirmAttachments)) {
          return { ok: false, needsConfirm: true }
        }
        if (options && options.onStart) options.onStart()
        var operationId = newId('op')
        var runId = 'run-' + operationId
        var guide = typeof guideText === 'string' ? guideText.trim() : ''
        lastAttempt = { turnId: turnId, variantId: turn.selectedVariantId, kind: kind, guide: guide, preset: preset }
        remember(state.conversationId, guide, preset)
        emit({ running: { runId: runId, kind: kind, turnId: turnId }, notice: null })
        watchStatus(runId)
        try {
          var payload = await post(ROUTES[kind], {
            streamRewrite: kind === 'rewrite',
            conversationId: state.conversationId,
            sessionId: sessionId,
            turnId: turnId,
            operationId: operationId,
            payloadHash: hash([kind, turnId, guide, String(view.revision)].join('|')),
            guide: guide === '' ? null : { presetName: preset && preset.name || undefined, presetId: preset ? preset.id : null, presetVersion: preset ? preset.version : null, instruction: guide },
            expectedRevision: view.revision,
            expectedHeadRef: currentHead(),
          })
          if (!isCurrentRun(runId)) return { ok: false, stale: true }
          stopPolling()
          emit({ running: null, view: payload.view, phase: 'ready', conversationId: payload.view.conversationId })
          if (payload.state === 'READY') {
            emit({ notice: { tone: 'notice', text: t(payload.activated ? 'notice.ready' : 'notice.saved') } })
            if (payload.activated) openIfCurrent(payload.view.activeSessionId)
          } else if (payload.state === 'CANCELLED') {
            emit({ notice: { tone: 'notice', text: t('notice.cancelled') } })
          } else if (payload.state === 'FAILED') {
            emit({ notice: { tone: 'failure', text: t('notice.failed', { message: payload.error || '' }) } })
          }
          return { ok: true }
        } catch (error) {
          if (!isCurrentRun(runId)) return { ok: false, stale: true }
          stopPolling()
          var stale = error && (error.code === 'STALE_HEAD' || error.code === 'REVISION_MISMATCH')
          emit({ running: null, notice: { tone: 'failure', text: stale ? t('action.staleTurn') : t('notice.failed', { message: messageOf(error) }) } })
          return { ok: false, text: messageOf(error) }
        }
      }

      async function select(variantId) {
        if (state.running !== null && state.running !== undefined) {
          emit({ notice: { tone: 'notice', text: t('notice.generating') } })
          return { ok: false, busy: true }
        }
        var warnedAboutAttachment = hasPendingAttachment()
        if (warnedAboutAttachment && pendingAttachmentSwitch !== variantId) {
          // First click only warns; the user confirms by clicking the same version again.
          pendingAttachmentSwitch = variantId
          emit({ notice: { tone: 'notice', text: t('notice.attachment') } })
          return { ok: false, needsConfirm: true }
        }
        if (!warnedAboutAttachment) pendingAttachmentSwitch = null
        var view = state.view
        if (view === null) return { ok: false }
        try {
          var payload = await post(ROUTES.select, {
            conversationId: state.conversationId,
            variantId: variantId,
            expectedRevision: view.revision,
            expectedHeadRef: currentHead(),
            targetHasContinuation: false,
          })
          emit({
            view: payload.view,
            phase: 'ready',
            conversationId: payload.view.conversationId,
            notice: { tone: 'notice', text: t(warnedAboutAttachment ? 'notice.attachment' : 'notice.selected') },
          })
          openSession(payload.view.activeSessionId)
          return { ok: true }
        } catch (error) {
          var why = error && error.code === 'HAS_CONTINUATION' ? t('notice.hasContinuation') : messageOf(error)
          emit({ notice: { tone: 'failure', text: why } })
          return { ok: false }
        }
      }

      async function cancel() {
        var running = state.running
        if (running === null) return
        try {
          var payload = await post(ROUTES.cancel, { conversationId: state.conversationId, runId: running.runId })
          if (!isCurrentRun(running.runId)) return
          stopPolling()
          var view = payload.view
          emit({ running: null, view: view, notice: { tone: 'notice', text: t('notice.cancelled') } })
          if (running.sessionId === sessionId) returnFromEdit(running.runId, view && view.activeSessionId)
        } catch (error) {
          if (!isCurrentRun(running.runId)) return
          emit({ notice: { tone: 'failure', text: messageOf(error) } })
        }
      }

      return {
        snapshot: snapshot,
        subscribe: subscribe,
        load: load,
        attach: attach,
        detach: detach,
        refresh: refresh,
        retry: function (turnId, guide, preset, options) { return retry(turnId, guide, preset, 'retry', options) },
        rewrite: function (turnId, guide, preset, options) { return retry(turnId, guide, preset, 'rewrite', options) },
        select: select,
        cancel: cancel,
        dispose: dispose,
        lastTurn: lastTurn,
        recent: function () { return recentPrompts.get(state.conversationId) || [] },
        failedAttempt: function (turn) {
          return state.notice && state.notice.tone === 'failure' && lastAttempt && lastAttempt.kind === 'rewrite' &&
            lastAttempt.turnId === turn.turnId && lastAttempt.variantId === turn.selectedVariantId ? lastAttempt : null
        },
        turnForMessage: turnForMessage,
        ensureAnchor: ensureAnchor,
      }
    }

    function useSnapshot(controller) {
      var pair = React.useState(controller.snapshot())
      React.useEffect(function () { return controller.subscribe(pair[1]) }, [controller])
      return pair[0]
    }

    function GuidanceDialog(props) {
      var t = props.t
      var configPair = React.useState(null), config = configPair[0], setConfig = configPair[1]
      var modePair = React.useState('retry'), mode = modePair[0], setMode = modePair[1]
      var guidePair = React.useState(''), guide = guidePair[0], setGuide = guidePair[1]
      var selectedPair = React.useState('default'), selectedId = selectedPair[0], setSelectedId = selectedPair[1]
      var appliedPair = React.useState(null), appliedStyle = appliedPair[0], setAppliedStyle = appliedPair[1]
      var changedPair = React.useState(false), needsSelection = changedPair[0], setNeedsSelection = changedPair[1]
      var menuPair = React.useState(false), menuOpen = menuPair[0], setMenuOpen = menuPair[1]
      var errorPair = React.useState(''), error = errorPair[0], setError = errorPair[1]
      var busyPair = React.useState(false), busy = busyPair[0], setBusy = busyPair[1]
      var editingPair = React.useState(null), editingId = editingPair[0], setEditingId = editingPair[1]
      var namePair = React.useState(''), styleName = namePair[0], setStyleName = namePair[1]
      var textPair = React.useState(''), styleText = textPair[0], setStyleText = textPair[1]
      var confirmPair = React.useState(false), confirmDelete = confirmPair[0], setConfirmDelete = confirmPair[1]
      var attachmentPair = React.useState(false), confirmAttachments = attachmentPair[0], setConfirmAttachments = attachmentPair[1]
      var active = React.useRef(true), pending = React.useRef(false)
      var fieldId = React.useId()
      var rewrite = props.action === 'rewrite'
      var advancedPair = React.useState(false), advanced = advancedPair[0], setAdvanced = advancedPair[1]
      var showSettings = !rewrite || advanced || needsSelection
      var inputRef = React.useRef(null)
      React.useEffect(function () {
        if (rewrite && config && mode === 'retry' && inputRef.current) inputRef.current.focus()
      }, [rewrite, !!config, mode])
      var recent = props.controller.recent()

      React.useEffect(function () {
        active.current = true
        post(ROUTES.styles, {}).then(function (payload) {
          if (!active.current) return
          setConfig(payload.settings)
          var chosen = payload.settings.styles.find(function (style) { return style.id === payload.settings.defaultStyleId })
          if (chosen) applyStyle(chosen)
          if (props.draft !== undefined) setGuide(props.draft)
        }).catch(function (cause) { if (active.current) setError(messageOf(cause)) })
        return function () { active.current = false }
      }, [])

      function label(style) { return style.builtin ? t('preset.' + style.id) : style.name }
      var styles = config ? config.styles : []
      var chosen = appliedStyle

      function applyStyle(style) {
        setSelectedId(style.id)
        setAppliedStyle(Object.assign({}, style))
        setGuide(style.instruction)
        setNeedsSelection(false)
      }

      async function update(change) {
        if (config === null || pending.current) return null
        pending.current = true
        setBusy(true)
        setError('')
        try {
          var payload = await post(ROUTES.updateStyles, Object.assign({ expectedRevision: config.revision }, change))
          if (!active.current) return null
          setConfig(payload.settings)
          return payload.settings
        } catch (cause) {
          if (active.current) {
            setError(messageOf(cause))
            if (cause.code === 'REVISION_MISMATCH' || cause.code === 'CONFLICT') {
              setNeedsSelection(true)
              try { var fresh = await post(ROUTES.styles, {}); if (active.current) setConfig(fresh.settings) } catch {}
            }
          }
          return null
        } finally { pending.current = false; if (active.current) setBusy(false) }
      }

      function selectStyle(id) {
        setMenuOpen(false)
        var next = config
        if (next === null || !active.current) return
        var style = next.styles.find(function (entry) { return entry.id === id })
        if (style) { applyStyle(style); setError('') }
      }

      function editStyle(style) {
        setEditingId(style ? style.id : null)
        setStyleName(style ? style.name : '')
        setStyleText(style ? style.instruction : guide)
        setConfirmDelete(false)
        setError('')
        setMode('styles')
      }

      async function saveStyle() {
        var change = { action: 'save', name: styleName, instruction: styleText }
        if (editingId !== null) change.id = editingId
        var next = await update(change)
        if (next === null) return
        var style = next.styles.find(function (entry) { return editingId ? entry.id === editingId : entry.name === styleName.trim() })
        applyStyle(style)
        setMode('retry')
      }

      async function deleteStyle() {
        if (!confirmDelete) { setConfirmDelete(true); return }
        var next = await update({ action: 'delete', id: editingId })
        if (next === null) return
        var style = next.styles.find(function (entry) { return entry.id === next.defaultStyleId })
        applyStyle(style); setEditingId(null); setStyleName(''); setStyleText(''); setConfirmDelete(false)
      }

      function submit(text, style, confirmed) {
        if (props.running || busy || !config || needsSelection || pending.current) return
        var preset = style && style.instruction === text && text ? { id: style.id, version: style.version, name: label(style) } : null
        void props.controller[props.action](props.turnId, text, preset, {
          confirmAttachments: confirmed, onStart: props.onClose,
        }).then(function (result) {
          if (!active.current) return
          if (result.needsConfirm) setConfirmAttachments(true)
          else if (!result.ok && result.text) setError(result.text)
        })
      }

      var quick = styles.filter(function (style) { return style.id !== 'default' }).concat([
        { id: 'natural', name: t('styles.natural'), instruction: t('styles.naturalGuide'), version: 1 },
        { id: 'chat', name: t('styles.chat'), instruction: t('styles.chatGuide'), version: 1 },
      ]).sort(function (a, b) {
        function rank(id) { var i = recentStyles.indexOf(id); return i < 0 ? 99 : i }
        return rank(a.id) - rank(b.id)
      })

      function quickActions() {
        return h('div', { className: 'av-field' },
          h('span', { className: 'av-label' }, t('styles.quick')),
          h('div', { className: 'av-quick' }, quick.map(function (style) {
            return h(UI.Button, { key: style.id, variant: 'outline', size: 'sm', disabled: busy || !config || needsSelection || props.running,
              title: style.instruction, onClick: function () {
                applyStyle(style)
                submit(style.instruction, style, false)
              } }, h('span', { className: 'av-style-value' }, label(style)))
          })),
          recent.length > 0 && h('div', { className: 'av-history' },
            h('span', { className: 'av-help' }, t('styles.recent')),
            recent.map(function (text, index) {
              return h(UI.Button, { key: index, variant: 'ghost', size: 'sm', disabled: busy, onClick: function () { setGuide(text) } },
                h('span', { className: 'av-style-value' }, text))
            })))
      }

      function instructions() {
        return h('div', { className: 'av-field' },
          h('label', { htmlFor: fieldId + '-guide', className: 'av-label' }, t('styles.currentGuide')),
          h('textarea', { ref: inputRef, id: fieldId + '-guide', className: rewrite ? 'av-guide av-compact' : 'av-guide', rows: rewrite ? 2 : 4, maxLength: 8000,
            disabled: config === null || busy, value: guide, placeholder: t('guide.placeholder'),
            onChange: function (event) { setGuide(event.target.value) },
            onKeyDown: function (event) {
              if (!rewrite || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              if (!event.repeat && !confirmAttachments && guide.trim()) submit(guide, chosen, false)
            } }),
          rewrite && h('span', { className: 'av-help' }, t('styles.enter')))
      }

      var footer = mode === 'retry'
        ? h(React.Fragment, null,
            h(UI.Button, { variant: 'outline', onClick: props.onClose }, t('action.close')),
            h(UI.Button, { variant: 'primary', className: 'av-primary', disabled: props.running || busy || config === null || needsSelection, onClick: function () {
              submit(guide, chosen, confirmAttachments)
            } }, t(confirmAttachments ? 'action.confirmGenerate' : rewrite ? 'action.generate' : 'action.retry')))
        : h(React.Fragment, null,
            editingId ? h(UI.Button, { variant: 'ghost', className: 'av-delete', disabled: busy, onClick: deleteStyle }, t(confirmDelete ? 'styles.confirmDelete' : 'styles.delete')) : null,
            h(UI.Button, { variant: 'outline', disabled: busy, onClick: function () { setMode('retry'); setError('') } }, t('styles.back')),
            h(UI.Button, { variant: 'primary', className: 'av-save-style', disabled: busy || !styleName.trim() || !styleText.trim(), onClick: saveStyle }, t(busy ? 'styles.saving' : 'styles.save')))

      var content = mode === 'retry'
        ? h('div', { className: 'av-fields' },
            rewrite && instructions(),
            rewrite && !confirmAttachments && quickActions(),
            rewrite && !confirmAttachments && h('div', { className: 'av-form-actions' },
              h(UI.Button, { variant: 'ghost', size: 'sm', 'aria-expanded': showSettings, onClick: function () { setAdvanced(!advanced) } }, t('styles.edit'), h(UI.IconChevronDownOutlineRegular)),
              h(UI.Button, { variant: 'ghost', size: 'sm', disabled: busy || !config || !guide.trim(), onClick: function () { editStyle(null) } }, t('styles.saveAs'))),
            showSettings && h('div', { className: 'av-field' },
              h('span', { className: 'av-label' }, t('styles.label')),
              h('div', { className: 'av-style-line' },
                h('div', { className: 'av-style-menu' }, h(UI.Menu, {
                  open: menuOpen, onClose: function () { setMenuOpen(false) }, selectedId: selectedId, portal: true,
                  anchor: h(UI.Button, { variant: 'outline', className: 'av-style-picker', disabled: busy || config === null, 'aria-label': t('styles.label'), onClick: function () { setMenuOpen(!menuOpen) } }, h('span', { className: 'av-style-value' }, chosen ? label(chosen) : t('styles.loading')), h(UI.IconChevronDownOutlineRegular)),
                  items: styles.map(function (style) { return { id: style.id, label: label(style) } }), onSelect: selectStyle,
                })),
                chosen && styles.some(function (s) { return s.id === chosen.id }) && h(UI.Button, {
                  variant: 'ghost', size: 'sm', className: 'av-set-default', disabled: busy || needsSelection || selectedId === config.defaultStyleId,
                  onClick: function () { void update({ action: 'select', id: selectedId }) },
                }, t(selectedId === config.defaultStyleId ? 'styles.isDefault' : 'styles.setDefault')),
                h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-manage-styles', disabled: busy || config === null, onClick: function () { editStyle(chosen && !chosen.builtin && styles.some(function (s) { return s.id === chosen.id }) ? chosen : null) } }, t('styles.manage'))),
              h('p', { className: 'av-help' }, t('styles.persistence'))),
            !rewrite && instructions(),
            !rewrite && h('div', { className: 'av-form-actions' }, h(UI.Button, { variant: 'ghost', size: 'sm', disabled: busy || config === null, onClick: function () { editStyle(null) } }, t('styles.saveAs'))))
        : h('div', { className: 'av-fields' },
            h('div', { className: 'av-field' },
              h('span', { className: 'av-label' }, t('styles.saved')),
              h('div', { className: 'av-saved-styles' },
                styles.filter(function (style) { return !style.builtin }).map(function (style) {
                  return h(UI.Button, { key: style.id, variant: 'ghost', size: 'sm', disabled: busy, 'aria-pressed': editingId === style.id, title: style.name, onClick: function () { editStyle(style) } }, h('span', { className: 'av-style-value' }, style.name))
                }),
                h(UI.Button, { variant: 'outline', size: 'sm', disabled: busy, className: 'av-new-style', onClick: function () { editStyle(null) } }, t('styles.new'))),
              styles.filter(function (style) { return !style.builtin }).length === 0 ? h('p', { className: 'av-help' }, t('styles.empty')) : null),
            h('div', { className: 'av-field' },
              h('label', { htmlFor: fieldId + '-name', className: 'av-label' }, t('styles.name')),
              h(UI.Input, { id: fieldId + '-name', className: 'av-style-name', maxLength: 60, disabled: busy, value: styleName, placeholder: t('styles.namePlaceholder'), onChange: function (event) { setStyleName(event.target.value); setConfirmDelete(false) } })),
            h('div', { className: 'av-field' },
              h('label', { htmlFor: fieldId + '-text', className: 'av-label' }, t('styles.instruction')),
              h('textarea', { id: fieldId + '-text', className: 'av-guide av-style-instruction', rows: 4, maxLength: 8000, disabled: busy, value: styleText, onChange: function (event) { setStyleText(event.target.value); setConfirmDelete(false) } })))

      return h(UI.Modal, { open: true, onClose: props.onClose, title: t(mode === 'retry' ? (props.action === 'rewrite' ? 'action.rewrite' : 'action.retry') : 'styles.title'), closeLabel: t('action.close'), description: t(mode === 'styles' ? 'styles.description' : rewrite ? 'guide.rewriteHelp' : 'guide.retryHelp'), className: 'av-dialog', footer: footer },
        content, mode === 'retry' && confirmAttachments ? h('p', { className: 'av-error', role: 'alert' }, t('notice.generateAttachment')) : null,
        needsSelection ? h('p', { className: 'av-error', role: 'alert' }, t('styles.changed')) : error ? h('p', { className: 'av-error', role: 'alert' }, error) : null)
    }

    // Running hint replaces the button label: host-native size, no extra control.
    function RetrySpinner() {
      return h('span', { className: 'av-spinner', 'aria-hidden': 'true' },
        h('svg', { viewBox: '0 0 16 16', focusable: 'false' },
          h('circle', { className: 'av-spinner-track', cx: 8, cy: 8, r: 6.5 }),
          h('circle', { className: 'av-spinner-arc', cx: 8, cy: 8, r: 6.5 })))
    }

    // Native assistant actions exist only after turn/end, including on a first turn.
    // Mount stop/version controls in the session dock while DSH streams the answer.
    function RewriteDock(props) {
      if (!props.controller) return null
      return h(ActiveRewriteDock, props)
    }

    function ActiveRewriteDock(props) {
      var controller = props.controller
      var state = useSnapshot(controller)
      React.useEffect(function () {
        controller.attach()
        void controller.load()
        return controller.detach
      }, [controller])
      var run = state.running
      var here = run && run.kind === 'rewrite' && run.sessionId === props.sessionId
      React.useEffect(function () {
        if (!here) return
        var frame = requestAnimationFrame(function () {
          void post(ROUTES.visible, { conversationId: state.conversationId, sessionId: props.sessionId, runId: run.runId })
            .catch(function (error) { console.warn('[answer-variants] display:', messageOf(error)) })
        })
        return function () { cancelAnimationFrame(frame) }
      }, [here, run && run.runId, props.sessionId, state.conversationId])
      if (!here) return null
      var turn = state.view.turns.find(function (entry) { return entry.turnId === run.turnId })
      var count = turn ? turn.variants.length + (turn.variants.some(function (v) { return v.sessionId === props.sessionId }) ? 0 : 1) : null
      return h('div', { className: 'av-live-rewrite', role: 'status' },
        count && h('span', { className: 'av-live-count' }, count + '/' + count),
        !run.disconnected && h(RetrySpinner), props.t(run.disconnected ? 'notice.statusLost' : 'action.rewriting'),
        h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-cancel', onClick: function () { void controller.cancel() } }, props.t('action.cancel')))
    }

    function AnswerVariantsAction(props) {
      ensureStyle()
      var controller = props.controller
      var t = props.t
      var messageId = props.messageId
      var state = useSnapshot(controller)
      var draftPair = React.useState(undefined), draft = draftPair[0], setDraft = draftPair[1]
      var panelState = React.useState('closed')
      var panel = panelState[0]
      var setPanel = panelState[1]
      React.useEffect(function () {
        controller.attach()
        void controller.load()
        return controller.detach
      }, [controller])
      var anchorKnown = controller.turnForMessage(messageId) !== null
      var hasView = state.view !== null
      React.useEffect(function () {
        if (!anchorKnown && hasView) controller.ensureAnchor(messageId)
      }, [controller, anchorKnown, messageId, hasView])

      var turn = controller.turnForMessage(messageId)
      if (turn === null || turn === undefined) return null

      var variants = Array.isArray(turn.variants) ? turn.variants : []
      var selectedIndex = -1
      for (var index = 0; index < variants.length; index += 1) {
        if (variants[index].selected) selectedIndex = index
      }
      var total = variants.length
      var running = state.running !== null && state.running !== undefined
      var historical = controller.lastTurn() !== turn
      var runningHere = running && (!state.running.turnId || state.running.turnId === turn.turnId)
      var generating = runningHere && !state.running.disconnected
      var failed = !historical && !running && controller.failedAttempt && controller.failedAttempt(turn)
      function editFailed() { setDraft(failed.guide); setPanel('rewrite') }
      function retryFailed() {
        void controller.rewrite(turn.turnId, failed.guide, failed.preset).then(function (result) {
          if (result.needsConfirm) editFailed()
        })
      }

      function choose(target) {
        if (target < 0 || target >= total) return
        var variant = variants[target]
        if (variant.selected || variant.status !== 'ready') return
        Promise.resolve(controller.select(variant.variantId)).then(function (result) {
          if (result !== undefined && result !== null && (result.needsConfirm === true || result.busy === true)) return
          setPanel('closed')
        })
      }

      function renderVersions() {
        return h(UI.Modal, {
          open: panel === 'versions', onClose: function () { setPanel('closed') },
          title: t('action.versions'), closeLabel: t('action.close'), className: 'av-dialog',
          description: running ? t('notice.generating') : undefined,
        }, h('div', { className: 'av-version-list' }, variants.map(function (variant, variantIndex) {
          return h(UI.Button, {
            key: variant.variantId, variant: 'ghost', className: 'av-version',
            'data-selected': variant.selected ? 'true' : 'false', 'aria-pressed': variant.selected,
            disabled: variant.status !== 'ready', onClick: function () { choose(variantIndex) },
          }, h('span', { className: 'av-style-value' }, (variantIndex + 1) + '. ' +
            (variant.origin === 'original' ? t('version.original') : variant.origin === 'retry' ? t('action.retry') + (variant.label ? ' · ' + variant.label : '') : variant.label || t('action.rewrite'))),
          h('span', { className: 'av-version-meta' }, variant.hasFollowUp ? t('version.followUp') + ' · ' : '',
            variant.createdAt ? new Date(variant.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : ''))
        })), state.notice ? h('p', { className: 'av-help', role: 'status' }, state.notice.text) : null)
      }

      return h('div', { className: 'av-root', 'data-answer-variants': '' },
        h('div', { className: 'av-row' },
          total > 1 && h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-icon', 'aria-label': t('action.prev'), disabled: selectedIndex <= 0, onClick: function () { choose(selectedIndex - 1) } }, h(UI.IconChevronLeftOutlineRegular)),
          total > 1 && h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-count', 'aria-label': t('action.versions') + ' ' + (selectedIndex + 1) + '/' + total, 'aria-haspopup': 'dialog', onClick: function () { setPanel('versions') } }, (selectedIndex < 0 ? 0 : selectedIndex + 1) + '/' + total),
          total > 1 && h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-icon', 'aria-label': t('action.next'), disabled: selectedIndex < 0 || selectedIndex >= total - 1, onClick: function () { choose(selectedIndex + 1) } }, h(UI.IconChevronRightOutlineRegular)),
          h(UI.Button, {
            variant: 'ghost', size: 'sm', className: 'av-retry',
            'aria-haspopup': running ? undefined : 'dialog',
            'aria-busy': generating && state.running.kind !== 'rewrite' ? 'true' : undefined,
            'data-running': generating && state.running.kind !== 'rewrite' ? 'true' : 'false',
            disabled: running || historical, title: historical ? t('action.history') : undefined,
            onClick: function () { setPanel('retry') },
          }, generating && state.running.kind !== 'rewrite' ? h(RetrySpinner, { key: 'spinner' }) : null, t(generating && state.running.kind !== 'rewrite' ? 'action.running' : 'action.retry')),
          h(UI.Button, {
            variant: 'ghost', size: 'sm', className: 'av-rewrite',
            'aria-haspopup': running ? undefined : 'dialog',
            'aria-busy': generating && state.running.kind === 'rewrite' ? 'true' : undefined,
            'data-running': generating && state.running.kind === 'rewrite' ? 'true' : 'false',
            disabled: running || historical, title: historical ? t('action.history') : undefined,
            onClick: function () { setDraft(undefined); setPanel('rewrite') },
          }, generating && state.running.kind === 'rewrite' ? h(RetrySpinner, { key: 'spinner' }) : null, t(generating && state.running.kind === 'rewrite' ? 'action.rewriting' : 'action.rewrite')),
          runningHere ? h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-cancel', onClick: function () { void controller.cancel() } }, t('action.cancel')) : null
        ),
        panel === 'versions' ? renderVersions() : null,
        failed && h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-again', onClick: retryFailed }, t('action.again')),
        failed && h(UI.Button, { variant: 'ghost', size: 'sm', className: 'av-edit-guide', onClick: editFailed }, t('action.editGuide')),
        runningHere && state.running.disconnected ? h('span', { className: 'av-notice', role: 'status' }, t('notice.statusLost')) : null,
        panel === 'retry' || panel === 'rewrite' ? h(GuidanceDialog, { t: t, controller: controller, action: panel, draft: panel === 'rewrite' ? draft : undefined, turnId: turn.turnId, running: running, onClose: function () { setPanel('closed') } }) : null,
        state.notice !== null && state.notice !== undefined
          ? h('span', { className: 'av-notice av-' + state.notice.tone, role: 'status' }, state.notice.text)
          : null
      )
    }

    function apply(ctx) {
      ensureStyle()
      var locale = ctx.get('locale')
      var translate
      if (locale !== undefined && locale !== null) {
        ctx.effect(function () {
          var offZh = locale.register(NS, 'zh', DICT.zh)
          var offEn = locale.register(NS, 'en', DICT.en)
          try { translate = locale.bind(NS) } catch { translate = undefined }
          return function () { translate = undefined; offZh(); offEn() }
        }, 'answer-variants: dictionaries')
      }

      function t(key, params) {
        var text = translate === undefined ? undefined : translate(key)
        if (text === undefined || text === null || text === '' || text === key) text = DICT.zh[key] || key
        if (params !== undefined && params !== null) {
          for (var name in params) text = text.split('{' + name + '}').join(String(params[name]))
        }
        return text
      }

      var controllers = new Map()
      function controllerFor(sessionId) {
        var controller = controllers.get(sessionId)
        if (controller === undefined) {
          controller = createController(ctx, sessionId, t)
          controllers.set(sessionId, controller)
        }
        return controller
      }
      ctx.effect(function () {
        return function () {
          controllers.forEach(function (controller) { controller.dispose() })
          controllers.clear()
          recentPrompts.clear()
          recentStyles = []
        }
      }, 'answer-variants: controllers')

      ctx.slots.inject('conversation.input.dock', function () {
        return ctx.slots.register({
          name: 'conversation.input.dock', id: 'answer-variants-live', order: 5,
          inject: function (sessionId) {
            return { sessionId: sessionId, controller: sessionId.startsWith('answer-rewrite-') ? controllerFor(sessionId) : null, t: t }
          },
        }, RewriteDock)
      })

      ctx.slots.inject('conversation.chat.assistant-actions', function () {
        return ctx.slots.register(
          {
            name: 'conversation.chat.assistant-actions',
            id: ENTRY_ID,
            order: ENTRY_ORDER,
            inject: function (sessionId) {
              return { controller: controllerFor(sessionId), t: t }
            },
          },
          AnswerVariantsAction,
        )
      })
    }

    exports.apply = apply
    exports.inject = ['slots']
    exports.__test = { createController: createController, post: post, hash: hash, DICT: DICT }
    return module.exports
  },
})

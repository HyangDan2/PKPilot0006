/* ==========================================================================
   HD2Lab | DOS Player — one js-dos execution instance
   A runtime belongs to exactly one generation of a boot request. It is created
   by the SessionManager, started once and stopped once.

   “Running” is not “a canvas exists”:
     1. js-dos must hand over the CommandInterface   (onEvent 'ci-ready')
     2. the canvas must have real dimensions and have painted a frame
     3. the props object must still offer stop/setVolume
   Only then does the runtime report `running`. Anything slower than the boot
   budget fails with code 'boot-timeout' instead of hanging the UI.
   ========================================================================== */

import { CONFIG } from '../config.js';

export class RuntimeError extends Error {
  constructor(message, code = 'runtime', cause = null) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
    this.cause = cause;
  }
}

const defaultTimers = () => ({
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
});

export class DosRuntime {
  constructor({
    generation = 0,
    mount,
    Dos,
    options = {},
    bootTimeoutMs = CONFIG.bootTimeoutMs,
    frameTimeoutMs = CONFIG.frameTimeoutMs,
    pollMs = CONFIG.bootPollMs,
    timers = defaultTimers(),
    now = () => Date.now(),
    requestFrame = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16)),
  } = {}) {
    this.generation = generation;
    this.mount = mount;
    this.Dos = Dos;
    this.options = options;
    this.bootTimeoutMs = bootTimeoutMs;
    this.frameTimeoutMs = frameTimeoutMs;
    this.pollMs = pollMs;
    this.timers = timers;
    this.now = now;
    this.requestFrame = requestFrame;

    this.state = 'idle';
    this.props = null;
    this.ci = null;
    this.error = null;
    this.startedAt = null;
    this.readyAt = null;
    this.stoppedAt = null;
    this.events = [];
    this.timers_ = new Set();
    this.waiters = new Set();
    this.volume = 1;
    /** user pause (CommandInterface.pause/resume); reset by teardown */
    this.isPaused = false;
    /** js-dos mouse capture (DosProps.setMouseCapture); off unless the user arms it */
    this.mouseCapture = false;
    /** nodes this runtime saw inside the mount — the only ones it may remove */
    this.mountNodes = [];
    /** one teardown per runtime, shared by every caller */
    this.stopPromise = null;
    this.stopSettled = false;
  }

  get running() {
    return this.state === 'running';
  }

  get paused() {
    return this.state === 'running' && this.isPaused;
  }

  get durationMs() {
    if (!this.startedAt) return 0;
    return (this.stoppedAt || this.now()) - this.startedAt;
  }

  #log(type, detail = {}) {
    this.events.push({ at: this.now(), type, ...detail });
    if (this.events.length > 40) this.events.shift();
  }

  #setLater(fn, ms) {
    const handle = this.timers.setTimeout(() => {
      this.timers_.delete(handle);
      fn();
    }, ms);
    this.timers_.add(handle);
    return handle;
  }

  #clearTimers() {
    for (const handle of this.timers_) this.timers.clearTimeout(handle);
    this.timers_.clear();
  }

  /** Remember every node this generation put inside the stage.
   *  Teardown removes exactly these, never whatever a later generation mounted. */
  #captureMount() {
    if (!this.mount) return;
    if (this.mount.children) {
      for (const node of Array.from(this.mount.children)) {
        if (node && !this.mountNodes.includes(node)) this.mountNodes.push(node);
      }
    }
    // the picture itself, captured by identity: a canvas a later generation
    // draws is a different node and can never be removed by this snapshot
    const canvas = typeof this.mount.querySelector === 'function' ? this.mount.querySelector('canvas') : null;
    if (canvas && !this.mountNodes.includes(canvas)) this.mountNodes.push(canvas);
  }

  /* Late js-dos events from a stopped or superseded runtime land here and are
     dropped, so an old game can never paint into the new game's stage. */
  #onEvent = (event, ci) => {
    if (this.state === 'stopped' || this.state === 'failed') {
      this.#log('event-dropped', { event });
      return;
    }
    this.#log('event', { event });
    if (event === 'ci-ready' && ci) {
      this.ci = ci;
      this.#log('ci-ready');
    }
  };

  #onProgress = (progress) => {
    if (this.state !== 'booting') return;
    this.#log('progress', { progress });
    if (typeof this.onProgress === 'function') this.onProgress(progress);
  };

  /** Callback the UI can replace to show bundle download progress. */
  onProgress = null;

  async start({ url } = {}) {
    if (this.state !== 'idle') throw new RuntimeError(`이미 시작된 런타임입니다 (${this.state}).`, 'state');
    if (!this.Dos) throw new RuntimeError('js-dos가 준비되지 않았습니다.', 'engine-missing');
    if (!url) throw new RuntimeError('번들 URL이 없습니다.', 'no-url');

    this.state = 'booting';
    this.startedAt = this.now();
    this.#log('boot', { url, generation: this.generation });

    try {
      this.props = this.Dos(this.mount, {
        ...this.options,
        url,
        onEvent: this.#onEvent,
      });
    } catch (error) {
      this.#fail(new RuntimeError(
        error && error.message ? error.message : 'DOSBox를 시작하지 못했습니다.',
        'boot-failed',
        error,
      ));
      throw this.error;
    }

    if (!this.props || typeof this.props.stop !== 'function') {
      this.#fail(new RuntimeError('js-dos가 실행 인스턴스를 돌려주지 않았습니다.', 'no-instance'));
      throw this.error;
    }
    this.#captureMount();

    try {
      await this.#waitFor(() => !!this.ci, this.bootTimeoutMs, () => new RuntimeError(
        'DOSBox가 부팅을 마치지 않았습니다 (입력 준비 신호 없음).',
        'boot-timeout',
      ));
      await this.#waitForCanvas();
    } catch (error) {
      if (this.state === 'stopped') throw new RuntimeError('부팅이 취소되었습니다.', 'cancelled', error);
      this.#fail(error instanceof RuntimeError ? error : new RuntimeError(String(error && error.message), 'boot-failed', error));
      await this.stop('boot-failed');
      throw this.error;
    }

    this.readyAt = this.now();
    this.state = 'running';
    this.#captureMount();
    this.#log('running', { bootMs: this.readyAt - this.startedAt });
    try { this.props.setVolume(this.volume); } catch (_) { /* volume is cosmetic */ }
    return this;
  }

  #waitFor(predicate, timeoutMs, makeError) {
    if (predicate()) return Promise.resolve(true);
    return new Promise((resolve, reject) => {
      const started = this.now();
      const waiter = {
        reject: (error) => {
          this.waiters.delete(waiter);
          this.#clearTimers();
          reject(error);
        },
      };
      this.waiters.add(waiter);
      const tick = () => {
        if (this.state === 'stopped') {
          waiter.reject(new RuntimeError('부팅이 취소되었습니다.', 'cancelled'));
          return;
        }
        if (predicate()) {
          this.waiters.delete(waiter);
          resolve(true);
          return;
        }
        if (this.now() - started >= timeoutMs) {
          this.waiters.delete(waiter);
          reject(makeError());
          return;
        }
        this.#setLater(tick, this.pollMs);
      };
      this.#setLater(tick, 0);
    });
  }

  #canvas() {
    if (!this.mount || typeof this.mount.querySelector !== 'function') return null;
    const canvas = this.mount.querySelector('canvas');
    if (!canvas || !canvas.width || !canvas.height) return null;
    return canvas;
  }

  async #waitForCanvas() {
    await this.#waitFor(() => !!this.#canvas(), this.frameTimeoutMs, () => new RuntimeError(
      'DOS 화면(canvas)이 만들어지지 않았습니다.',
      'canvas-timeout',
    ));
    // one composition beat so the first frame is actually painted
    await new Promise((resolve) => this.requestFrame(() => resolve(true)));
    if (!this.#canvas()) {
      throw new RuntimeError('DOS 화면이 곧바로 사라졌습니다.', 'canvas-lost');
    }
  }

  #fail(error) {
    this.error = error;
    this.state = 'failed';
    this.#log('failed', { code: error.code, message: error.message });
    for (const waiter of Array.from(this.waiters)) waiter.reject(error);
    this.waiters.clear();
  }

  setVolume(value) {
    this.volume = value;
    if (this.state === 'running' && this.props) {
      try { this.props.setVolume(value); } catch (_) { /* ignore */ }
    }
    return this.volume;
  }

  /** Pause the running emulator.
   *  js-dos 8.5.4 keeps its own `paused` state (props.setPaused) and re-decides
   *  ci.pause()/ci.resume() whenever that state or document visibility changes.
   *  Calling ci.pause() directly leaves the state false, so a hidden→visible
   *  round trip makes js-dos call ci.resume() behind the pause overlay. The
   *  official prop goes first and keeps that state in sync; CommandInterface
   *  pause/resume stays as the fallback for builds without the prop. */
  pause() {
    if (this.state !== 'running') return false;
    if (this.isPaused) return true;
    const via = this.#syncPaused(true);
    if (!via) return false;
    this.isPaused = true;
    this.#log('pause', { via });
    return true;
  }

  /** Resume after pause(); the same official API in reverse. */
  resume() {
    if (this.state !== 'running') return false;
    if (!this.isPaused) return true;
    const via = this.#syncPaused(false);
    if (!via) return false;
    this.isPaused = false;
    this.#log('resume', { via });
    return true;
  }

  /** Set js-dos' own pause state first (props.setPaused), falling back to the
   *  CommandInterface only when this build has no state prop. */
  #syncPaused(paused) {
    const props = this.props;
    if (props && typeof props.setPaused === 'function') {
      try { props.setPaused(paused); return 'setPaused'; } catch (_) { /* fall through */ }
    }
    const ci = this.ci;
    const method = paused ? 'pause' : 'resume';
    if (ci && typeof ci[method] === 'function') {
      try { ci[method](); return 'ci'; } catch (_) { /* unsupported */ }
    }
    return null;
  }

  /** Enable/disable js-dos' own mouse capture (DosProps.setMouseCapture).
   *  Reports false when this js-dos build does not offer the prop. */
  setMouseCapture(enabled) {
    const value = !!enabled;
    const props = this.props;
    if (this.state !== 'running' || !props || typeof props.setMouseCapture !== 'function') return false;
    try { props.setMouseCapture(value); } catch (_) { return false; }
    this.mouseCapture = value;
    this.#log('mouse-capture', { enabled: value });
    return true;
  }

  /**
   * Ordered teardown:
   *   1. state -> stopped, so late js-dos events are dropped
   *   2. pending boot waiters are rejected (they would otherwise leak timers)
   *   3. every timer this runtime owns is cleared
   *   4. the js-dos instance is stopped (ci.exit + network shutdown inside)
   *   5. the mount is emptied (canvas, injected UI, blob-backed bundle)
   * The blob URL is owned by the session, not here, and is revoked after this
   * resolves — a running emulator must never pull a revoked URL.
   */
  async stop(reason = 'stop') {
    if (this.stopPromise) {
      // a stop while the teardown is still running shares it (never a second
      // props.stop()); one that arrives after it finished is a no-op
      const result = await this.stopPromise.catch(() => null);
      return this.stopSettled ? { already: true, reason } : (result || { already: true, reason });
    }
    if (this.state === 'stopped') return { already: true, reason };
    this.stopPromise = this.#teardown(reason);
    const settle = () => { this.stopSettled = true; };
    this.stopPromise.then(settle, settle);
    return this.stopPromise;
  }

  async #teardown(reason = 'stop') {
    const previous = this.state;
    const wasRunning = previous === 'running';
    this.state = 'stopped';
    this.#log('stop', { reason, from: previous });
    const errors = [];

    for (const waiter of Array.from(this.waiters)) {
      try { waiter.reject(new RuntimeError('부팅이 취소되었습니다.', 'cancelled')); } catch (_) { /* ignore */ }
    }
    this.waiters.clear();
    this.#clearTimers();

    const props = this.props;
    this.props = null;
    this.ci = null;
    this.isPaused = false;
    this.mouseCapture = false;

    if (props && typeof props.stop === 'function') {
      try {
        await props.stop();
        this.#log('stopped', { ok: true });
      } catch (error) {
        errors.push(error);
        this.#log('stop-error', { message: String(error && error.message) });
      }
    }

    if (this.mount && typeof this.mount.removeChild === 'function') {
      // only the nodes this generation mounted: a newer generation's canvas is
      // never touched, even if its teardown overlapped with ours
      for (const node of this.mountNodes) {
        try {
          if (node && node.parentNode === this.mount) this.mount.removeChild(node);
        } catch (error) { errors.push(error); }
      }
    }
    this.mountNodes = [];
    this.stoppedAt = this.now();
    // a boot that failed stays "failed" (terminal) rather than looking like a
    // clean stop: the UI and the session manager read that state
    if (previous === 'failed') this.state = 'failed';
    return { already: false, reason, wasRunning, errors, durationMs: this.durationMs };
  }
}

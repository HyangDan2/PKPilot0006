/* ==========================================================================
   HD2Lab | DOS Player — player view
   Owns the screen, the overlay (idle / booting / error), the control bar and
   the status chips. It never talks to js-dos: it only renders the state the
   session manager reports.
   ========================================================================== */

import { profileFor, profileMeta } from '../input/keymap.js';

/* Optional controls: B owns the markup; when an id is present the wiring is
   automatic, when it is absent the player still works. */
function optional(doc, id) {
  return doc && typeof doc.querySelector === 'function' ? doc.querySelector(`#${id}`) : null;
}

const PHASES = {
  idle: { chip: '대기', chipState: 'idle' },
  booting: { chip: '부팅 중', chipState: 'booting' },
  running: { chip: '실행 중', chipState: 'running' },
  error: { chip: '오류', chipState: 'error' },
  paused: { chip: '일시정지', chipState: 'paused' },
};


export class PlayerView {
  constructor(doc = document) {
    this.doc = doc;
    this.el = {
      screen: doc.getElementById('screenShell'),
      stage: doc.getElementById('dosStage'),
      overlay: doc.getElementById('screenOverlay'),
      title: doc.getElementById('overlayTitle'),
      sub: doc.getElementById('overlaySub'),
      hint: doc.getElementById('overlayHint'),
      play: doc.getElementById('playBtn'),
      playLabel: doc.getElementById('playLabel'),
      cancel: doc.getElementById('cancelBtn'),
      retry: doc.getElementById('retryBtn'),
      progress: doc.getElementById('overlayProgress'),
      progressText: doc.getElementById('progressText'),
      fsExit: doc.getElementById('fsExit'),
      captureFlag: doc.getElementById('captureFlag'),
      engineChip: doc.getElementById('engineChip'),
      engineChipText: doc.getElementById('engineChipText'),
      nowBadge: doc.getElementById('nowBadge'),
      nowTitle: doc.getElementById('nowTitle'),
      nowMeta: doc.getElementById('nowMeta'),
      stateChip: doc.getElementById('stateChip'),
      restart: doc.getElementById('restartBtn'),
      mute: doc.getElementById('muteBtn'),
      muteLabel: doc.getElementById('muteLabel'),
      muteIcon: doc.getElementById('muteIcon'),
      volume: doc.getElementById('volumeRange'),
      fs: doc.getElementById('fsBtn'),
      fsLabel: doc.getElementById('fsLabel'),
      keymap: doc.getElementById('keymapBtn'),
      pause: optional(doc, 'pauseBtn'),
      pauseLabel: optional(doc, 'pauseLabel'),
      stop: optional(doc, 'stopBtn'),
      mouseCapture: optional(doc, 'mouseCaptureBtn'),
      miniPause: optional(doc, 'miniPauseBtn'),
      miniStop: optional(doc, 'miniStopBtn'),
      padToggle: doc.getElementById('padToggleBtn'),
      padToggleLabel: doc.getElementById('padToggleLabel'),
      padHint: doc.getElementById('padHint'),
      toast: doc.getElementById('toast'),
    };
    this.phase = 'idle';
    this.target = null;
    this.toastTimer = 0;
    this.handlers = {};
    /** the audio state the slider has to agree with */
    this.audio = { volume: 1, muted: false };
    /** js-dos mouse capture: explicitly armed by the player, never automatic */
    this.mouseCapture = { armed: false, supported: true };
  }

  bind(handlers = {}) {
    this.handlers = handlers;
    const on = (el, event, fn) => {
      if (el && typeof fn === 'function') el.addEventListener(event, fn);
    };
    on(this.el.play, 'click', () => this.handlers.onPlay && this.handlers.onPlay());
    on(this.el.cancel, 'click', () => this.handlers.onCancel && this.handlers.onCancel());
    on(this.el.retry, 'click', () => this.handlers.onRetry && this.handlers.onRetry());
    on(this.el.restart, 'click', () => this.handlers.onRestart && this.handlers.onRestart());
    on(this.el.mute, 'click', () => this.handlers.onMute && this.handlers.onMute());
    on(this.el.fs, 'click', () => this.handlers.onFullscreen && this.handlers.onFullscreen());
    on(this.el.fsExit, 'click', () => this.handlers.onExitFullscreen && this.handlers.onExitFullscreen());
    on(this.el.pause, 'click', () => this.handlers.onPause && this.handlers.onPause());
    on(this.el.stop, 'click', () => this.handlers.onStop && this.handlers.onStop());
    on(this.el.mouseCapture, 'click', () => this.handlers.onMouseCapture && this.handlers.onMouseCapture());
    on(this.el.miniPause, 'click', () => this.handlers.onPause && this.handlers.onPause());
    on(this.el.miniStop, 'click', () => this.handlers.onStop && this.handlers.onStop());
    on(this.el.volume, 'input', () => {
      if (this.handlers.onVolume) this.handlers.onVolume(Number(this.el.volume.value));
    });
    return this;
  }

  describe(target) {
    if (!target) return '';
    if (target.local) return target.meta || '로컬 파일';
    const bits = [target.year, target.maker, target.genre].filter(Boolean);
    return bits.join(' · ');
  }

  setEngine(status = {}) {
    const chip = this.el.engineChip;
    const text = this.el.engineChipText;
    if (!chip || !text) return;
    const state = status.state || 'loading';
    let label = '엔진 준비 중';
    if (state === 'ready') label = '엔진 준비됨';
    else if (state === 'running') label = '실행 중';
    else if (state === 'failed') label = '엔진 오류';
    chip.dataset.state = state === 'running' ? 'running' : state;
    const version = `js-dos ${status.version || 'v8'}`;
    chip.title = status.error
      ? `${version} · ${status.error.message}`
      : `${version}${status.sourceLabel ? ` · ${status.sourceLabel}` : ''}`;
    text.textContent = label;
  }

  setTarget(target) {
    this.target = target || null;
    const t = this.target;
    if (this.el.nowBadge) this.el.nowBadge.textContent = t ? (t.badge || t.name.slice(0, 2).toUpperCase()) : '—';
    if (this.el.nowTitle) this.el.nowTitle.textContent = t ? t.name : '게임을 선택하세요';
    if (this.el.nowMeta) this.el.nowMeta.textContent = t ? this.describe(t) : '아래 라이브러리에서 고르세요';
    if (t && this.el.padHint) this.el.padHint.textContent = profileMeta(profileFor(t)).padHint;
    if (this.phase === 'idle' || this.phase === 'paused') this.setPhase(this.phase);
  }

  setPhase(phase, { message = '', detail = '', progress = null } = {}) {
    this.phase = PHASES[phase] ? phase : 'idle';
    const meta = PHASES[this.phase];
    const { screen, overlay, title, sub, hint, play, playLabel, cancel, retry, progress: progressEl } = this.el;
    if (!screen || !overlay) return;

    // single source of truth: every surface (html / body / screen / chip) is
    // written here in the same call, so CSS state rules never lag behind.
    screen.dataset.state = this.phase;
    screen.setAttribute('aria-busy', String(this.phase === 'booting'));
    overlay.dataset.phase = this.phase;
    document.body.dataset.playerState = this.phase;
    this.doc.documentElement.dataset.player = this.phase;
    const running = this.phase === 'running';
    overlay.hidden = running;
    if (this.el.stateChip) {
      this.el.stateChip.textContent = meta.chip;
      this.el.stateChip.dataset.state = meta.chipState;
    }

    const name = this.target ? this.target.name : '게임';
    if (title) {
      title.textContent = this.phase === 'error'
        ? `${name} 실행 실패`
        : running ? name
          : this.phase === 'booting' ? `${name} 부팅 중`
            : this.phase === 'paused' ? `${name} 일시정지`
              : `${name} 실행`;
    }
    if (sub) {
      if (this.phase === 'error') sub.textContent = message || '부팅하지 못했습니다.';
      else if (this.phase === 'booting') sub.textContent = message || 'DOSBox WebAssembly를 올리는 중입니다…';
      else if (this.phase === 'paused') sub.textContent = message || '계속하기를 누르면 이어서 플레이합니다.';
      else sub.textContent = this.target
        ? `${this.describe(this.target)}${this.target.size ? ' · ' + this.target.size : ''}`
        : '라이브러리에서 게임을 고르세요';
    }
    if (hint) {
      hint.hidden = running || this.phase === 'booting' || this.phase === 'paused';
      hint.textContent = this.phase === 'error'
        ? (detail || '잠시 뒤 다시 시도해 주세요.')
        : this.target ? '한 번 누르면 DOSBox가 부팅됩니다' : '아래 라이브러리에서 고르세요';
    }
    if (play) {
      play.hidden = this.phase === 'booting' || this.phase === 'error';
      if (playLabel) playLabel.textContent = this.phase === 'paused' ? '계속하기' : '실행';
    }
    if (cancel) {
      // error also offers a way out (back to idle) next to retry
      cancel.hidden = this.phase !== 'booting' && this.phase !== 'error';
      cancel.textContent = this.phase === 'error' ? '닫기' : '취소';
    }
    if (retry) retry.hidden = this.phase !== 'error';
    if (progressEl) progressEl.hidden = this.phase !== 'booting';

    const canControl = running || this.phase === 'paused';
    [this.el.restart, this.el.mute, this.el.volume, this.el.fs].forEach((node) => {
      if (node) node.disabled = !canControl;
    });
    if (this.el.keymap) this.el.keymap.disabled = false;
    this.#syncRunControls();
    this.setProgress(this.phase === 'booting' ? progress : null);
    if (this.phase === 'booting') this.revealScreen();
  }

  /** A game picked from the library (below the fold) must bring the screen back
   *  into view so the boot happens where the player can see it. */
  revealScreen() {
    const screen = this.el.screen;
    if (!screen || typeof screen.getBoundingClientRect !== 'function') return;
    if (this.doc.documentElement.dataset.landscape === 'on') return;
    const view = this.doc.defaultView;
    const vh = view ? view.innerHeight : 0;
    if (!vh) return;
    const rect = screen.getBoundingClientRect();
    if (rect.top >= 0 && rect.bottom <= vh + 1) return;
    // jump at once: a smooth animation would leave the overlay controls moving
    // (and unclickable) while the boot is already running
    try {
      screen.scrollIntoView({ block: 'start', behavior: 'instant' });
    } catch (_) {
      try { screen.scrollIntoView(); } catch (__) { /* ignore */ }
    }
  }

  /** Pause / stop / mouse-capture controls stay in step with the phase. */
  #syncRunControls() {
    const canControl = this.phase === 'running' || this.phase === 'paused';
    const paused = this.phase === 'paused';
    if (this.el.pause) {
      this.el.pause.disabled = !canControl;
      this.el.pause.setAttribute('aria-pressed', String(paused));
      this.el.pause.setAttribute('aria-label', paused ? '계속하기' : '일시정지');
      this.el.pause.title = paused ? '계속하기' : '일시정지';
    }
    if (this.el.pauseLabel) this.el.pauseLabel.textContent = paused ? '계속' : '일시정지';
    if (this.el.stop) this.el.stop.disabled = !canControl;
    if (this.el.miniPause) {
      this.el.miniPause.disabled = !canControl;
      this.el.miniPause.setAttribute('aria-pressed', String(paused));
      // B's mini bar draws SVG icons; swap the <use> target instead of
      // replacing the button's text content (which would wipe the icon)
      const icon = this.el.miniPause.querySelector('use');
      if (icon) icon.setAttribute('href', paused ? '#i-play' : '#i-pause');
      else this.el.miniPause.textContent = paused ? '▶' : '❚❚';
      this.el.miniPause.setAttribute('aria-label', paused ? '계속하기' : '일시정지');
      this.el.miniPause.title = paused ? '계속하기' : '일시정지';
    }
    if (this.el.miniStop) this.el.miniStop.disabled = !canControl;
    if (this.el.mouseCapture) {
      const { armed, supported } = this.mouseCapture;
      const usable = supported && this.phase === 'running';
      this.el.mouseCapture.disabled = !usable;
      this.el.mouseCapture.setAttribute('aria-pressed', String(armed && supported));
      this.el.mouseCapture.dataset.supported = String(supported);
      this.el.mouseCapture.setAttribute('aria-label', '마우스 캡처');
      this.el.mouseCapture.title = !supported
        ? '터치 기기에서는 마우스 캡처를 쓸 수 없습니다'
        : armed ? '마우스 캡처 끄기 (Esc로도 해제)' : '마우스 캡처 켜기 — 화면을 클릭하면 잠깁니다';
    }
  }

  /** Reflect the mouse-capture state (armed by an explicit user action). */
  setMouseCapture({ armed, supported } = {}) {
    if (armed !== undefined) this.mouseCapture.armed = !!armed;
    if (supported !== undefined) this.mouseCapture.supported = !!supported;
    this.#syncRunControls();
  }

  setProgress(progress) {
    const { progress: box, progressText } = this.el;
    if (!box) return;
    const bar = box.querySelector('i');
    if (progress === null || progress === undefined) {
      box.dataset.mode = 'indeterminate';
      if (bar) bar.style.width = '';
      if (progressText) progressText.textContent = 'DOSBox를 올리는 중…';
      return;
    }
    box.dataset.mode = 'determinate';
    const value = Math.max(0, Math.min(100, Math.round(Number(progress) * 100)));
    if (bar) bar.style.width = `${value}%`;
    if (progressText) progressText.textContent = value > 0 ? `번들 받는 중 · ${value}%` : 'DOSBox를 올리는 중…';
  }

  setAudio({ volume, muted } = {}) {
    const level = Math.max(0, Math.min(1, Number(volume)));
    const silent = !!muted;
    this.audio = { volume: Number.isFinite(level) ? level : 1, muted: silent };
    const percent = silent ? 0 : Math.round(this.audio.volume * 100);
    if (this.el.volume) {
      this.el.volume.value = String(percent);
      // the slider shows what the emulator actually plays: 0 while muted
      this.el.volume.setAttribute('aria-valuetext', silent ? '무음' : `${percent}%`);
    }
    if (this.el.mute) {
      this.el.mute.setAttribute('aria-pressed', String(silent));
      this.el.mute.setAttribute('aria-label', silent ? '소리 켜기' : '소리 끄기');
      this.el.mute.title = silent ? '소리 켜기' : '소리 끄기';
    }
    if (this.el.muteLabel) this.el.muteLabel.textContent = silent ? '무음' : '소리';
    if (this.el.muteIcon) this.el.muteIcon.setAttribute('href', silent ? '#i-mute' : '#i-volume');
    const mini = this.doc.getElementById('miniMuteBtn');
    if (mini) {
      mini.setAttribute('aria-pressed', String(silent));
      mini.setAttribute('aria-label', silent ? '소리 켜기' : '소리 끄기');
      mini.title = silent ? '소리 켜기' : '소리 끄기';
      const icon = mini.querySelector('use');
      if (icon) icon.setAttribute('href', silent ? '#i-mute' : '#i-volume');
      else mini.textContent = silent ? '🔇' : '🔊';
    }
  }

  /** Keep the volume slider and the audio state in step in one place. */
  setVolume(value) {
    this.setAudio({ volume: Number(value) / 100, muted: this.audio.muted });
  }

  /** The stage is the application focus target while a game runs. */
  focusStage({ force = false } = {}) {
    const stage = this.el.stage;
    if (!stage || typeof stage.focus !== 'function') return false;
    const active = this.doc.activeElement;
    const keep = !force && active && active.closest
      ? active.closest('.control-bar, .mini-bar, .keydialog, dialog, input, textarea, select')
      : null;
    if (keep) return false; // never steal focus from a control the player is using
    try { stage.focus({ preventScroll: true }); } catch (_) { try { stage.focus(); } catch (__) { return false; } }
    return this.doc.activeElement === stage || !this.doc.activeElement;
  }

  setFullscreen(on) {
    if (this.el.fs) {
      this.el.fs.setAttribute('aria-pressed', String(on));
      this.el.fs.setAttribute('aria-label', on ? '전체화면 나가기' : '전체화면');
    }
    if (this.el.fsLabel) this.el.fsLabel.textContent = on ? '나가기' : '전체화면';
    if (this.el.fsExit) this.el.fsExit.hidden = !on;
  }

  setCaptureFlag(blocked) {
    if (this.el.captureFlag) this.el.captureFlag.hidden = !blocked;
  }

  setPadHidden(hidden) {
    if (this.el.padToggle) {
      this.el.padToggle.setAttribute('aria-pressed', String(!hidden));
      const label = hidden ? '가상 게임패드 표시' : '가상 게임패드 숨기기';
      this.el.padToggle.setAttribute('aria-label', label);
      this.el.padToggle.title = label;
    }
    if (this.el.padToggleLabel) this.el.padToggleLabel.textContent = hidden ? '패드 꺼짐' : '패드';
  }

  /** True while the idle / booting / error / paused card covers the screen. */
  overlayVisible() {
    return !!(this.el.overlay && !this.el.overlay.hidden);
  }

  toast(message, tone = 'info', duration = 2600) {
    const el = this.el.toast;
    if (!el) return;
    el.textContent = message;
    el.dataset.tone = tone;
    el.classList.add('is-on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('is-on'), duration);
  }

  focusPrimary() {
    const target = this.phase === 'error' ? this.el.retry : this.el.play;
    if (target && !target.hidden) target.focus();
  }
}

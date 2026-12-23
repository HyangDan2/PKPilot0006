/* ==========================================================================
   HD2Lab | DOS Player — touch gamepad + virtual (OS) keyboard
   Both are *input sources*: they never call the emulator directly, they hold
   and release keys on the InputManager with their own source id. That is what
   keeps a finger and a physical key on the same DOS key from fighting, and two
   fingers (a direction + an action) from cutting each other off.

   Touch gamepad rules
   * every finger is tracked by its pointerId — down, move, up, cancel and a
     lost capture all release exactly the keys that finger held
   * a finger may slide: across the d-pad the direction follows the finger
     (geometry, so the gaps between the arrow buttons do not drop the hold),
     and sliding onto another key hands the hold over to that key
   * leaving the pad region keeps the last direction until the finger lifts, so
     a thumb drifting off the edge never stops the movement mid-stride
   * background (`visibilitychange` hidden), window blur, pagehide and the
     capture gate (pause / settings) release every finger and every tap
   * keyboard activation of a pad button taps for 90 ms with a tracked timer
   ========================================================================== */

import { codesForText } from './keymap.js';

const DPAD_KEYS = new Set(['up', 'down', 'left', 'right']);

function isDpadButton(button) {
  const key = button && button.dataset ? button.dataset.padKey : '';
  return DPAD_KEYS.has(key);
}

function classListOf(button) {
  return button && button.classList ? button.classList : null;
}

export class TouchPad {
  constructor({
    root,
    manager,
    getCodes = () => [],
    isReady = () => true,
    onNotReady = () => {},
    onActivity = () => {},
    doc = typeof document !== 'undefined' ? document : null,
    win = typeof window !== 'undefined' ? window : null,
    timers = {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (handle) => globalThis.clearTimeout(handle),
    },
  } = {}) {
    this.root = root;
    this.manager = manager;
    this.getCodes = getCodes;
    this.isReady = isReady;
    this.onNotReady = onNotReady;
    this.onActivity = onActivity;
    this.doc = doc;
    this.win = win;
    this.timers = timers;
    this.buttons = [];
    this.entries = [];
    this.bound = [];
    /** pointerId -> { id, entry, codes } */
    this.pointers = new Map();
    /** button index -> pointerId currently holding it */
    this.owner = new Map();
    /** keyboard-activated taps: timerId -> { button, sourceId, codes } */
    this.tapTimers = new Map();
    this.pressSeq = 0;
    this.attached = false;
  }

  get activePointers() {
    return this.pointers.size;
  }

  get buttons_() {
    return this.buttons;
  }

  #entriesFor(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const button = target.closest('[data-pad-key]');
    if (!button) return null;
    return this.entries.find((entry) => entry.button === button) || null;
  }

  /** The pad button under a screen point (geometry, independent of capture). */
  #keyAtPoint(x, y) {
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    if (this.doc && typeof this.doc.elementFromPoint === 'function') {
      const hit = this.#entriesFor(this.doc.elementFromPoint(x, y));
      if (hit) return hit;
    }
    for (const entry of this.entries) {
      const rect = typeof entry.button.getBoundingClientRect === 'function'
        ? entry.button.getBoundingClientRect()
        : null;
      if (!rect || !rect.width || !rect.height) continue;
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return entry;
    }
    return null;
  }

  /** Which direction the finger is pointing at, when it is inside the d-pad box. */
  #dpadEntryFor(x, y) {
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    const dpadButton = this.entries.find((entry) => isDpadButton(entry.button));
    const box = this.dpadEl
      || (dpadButton && dpadButton.button && dpadButton.button.parentNode)
      || null;
    if (!box || typeof box.getBoundingClientRect !== 'function') return null;
    const rect = box.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    const dx = x - (rect.left + rect.width / 2);
    const dy = y - (rect.top + rect.height / 2);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;
    const dir = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
    return this.entries.find((entry) => entry.button.dataset && entry.button.dataset.padKey === dir) || null;
  }

  #targetFor(x, y) {
    return this.#keyAtPoint(x, y) || this.#dpadEntryFor(x, y);
  }

  #pressEntry(pointer, entry) {
    if (!entry) return;
    const holder = this.owner.get(entry.index);
    if (holder !== undefined && holder !== pointer.id) return;
    const codes = this.getCodes(entry.button);
    pointer.entry = entry;
    pointer.codes = codes;
    this.owner.set(entry.index, pointer.id);
    const classes = classListOf(entry.button);
    if (classes) classes.add('is-down');
    entry.button.setAttribute('aria-pressed', 'true');
    codes.forEach((code) => this.manager.press(code, entry.sourceId));
    this.onActivity(codes, true);
  }

  #releaseEntry(pointer) {
    const entry = pointer.entry;
    if (!entry) return;
    const codes = pointer.codes || [];
    if (this.owner.get(entry.index) === pointer.id) this.owner.delete(entry.index);
    pointer.entry = null;
    pointer.codes = [];
    const classes = classListOf(entry.button);
    if (classes) classes.remove('is-down');
    entry.button.setAttribute('aria-pressed', 'false');
    this.manager.releaseSource(entry.sourceId);
    this.onActivity(codes, false);
  }

  #movePointer(pointer, x, y) {
    const target = this.#targetFor(x, y);
    if (!target || target === pointer.entry) return;
    const previous = pointer.entry;
    this.#releaseEntry(pointer);
    const holder = this.owner.get(target.index);
    if (holder !== undefined && holder !== pointer.id) {
      // another finger already owns that key: keep the one we had
      this.#pressEntry(pointer, previous);
      return;
    }
    this.#pressEntry(pointer, target);
  }

  attach() {
    if (this.attached || !this.root) return this;
    const nodes = Array.from(this.root.querySelectorAll('[data-pad-key]'));
    this.buttons = nodes;
    if (typeof this.root.querySelector === 'function') this.dpadEl = this.root.querySelector('.dpad');

    nodes.forEach((button, index) => {
      const entry = { button, index, sourceId: `pad:${index}` };
      this.entries.push(entry);

      const down = (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (event.cancelable !== false && typeof event.preventDefault === 'function') event.preventDefault();
        if (this.manager.captureBlocked) return;
        const pointerId = event.pointerId ?? `pad:${++this.pressSeq}`;
        if (this.pointers.has(pointerId)) return;
        const holder = this.owner.get(index);
        if (holder !== undefined) return;
        if (!this.isReady()) { this.onNotReady(button); return; }
        if (button.setPointerCapture && event.pointerId !== undefined) {
          // capture keeps the finger's events coming while it slides off the key
          try { button.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
        }
        const pointer = { id: pointerId, entry: null, codes: [] };
        this.pointers.set(pointerId, pointer);
        this.#pressEntry(pointer, entry);
      };

      const onContext = (event) => event.preventDefault();
      const onKeyDown = (event) => {
        if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
      };
      const onClick = (event) => {
        // keyboard activation (detail 0) never fires pointerdown
        if (event.detail !== 0) return;
        if (this.manager.captureBlocked) return;
        if (this.owner.has(index)) return;
        if (!this.isReady()) { this.onNotReady(button); return; }
        const codes = this.getCodes(button);
        const sourceId = `padkey:${index}`;
        codes.forEach((code) => this.manager.press(code, sourceId));
        const classes = classListOf(button);
        if (classes) classes.add('is-down');
        button.setAttribute('aria-pressed', 'true');
        this.onActivity(codes, true);
        const timer = this.timers.setTimeout(() => {
          this.tapTimers.delete(timer);
          if (classes) classes.remove('is-down');
          button.setAttribute('aria-pressed', 'false');
          this.manager.releaseSource(sourceId);
          this.onActivity(codes, false);
        }, 90);
        this.tapTimers.set(timer, { button, sourceId, codes });
      };

      button.addEventListener('pointerdown', down);
      button.addEventListener('contextmenu', onContext);
      button.addEventListener('keydown', onKeyDown);
      button.addEventListener('click', onClick);
      this.bound.push({ entry, down, onContext, onKeyDown, onClick });
    });

    // one handler for the whole pad: a captured pointer still bubbles here
    this.onMove = (event) => {
      const pointer = this.pointers.get(event.pointerId);
      if (!pointer) return;
      if (event.cancelable !== false && typeof event.preventDefault === 'function') event.preventDefault();
      this.#movePointer(pointer, event.clientX, event.clientY);
    };
    this.onUp = (event) => {
      if (event.pointerId === undefined) return;
      const pointer = this.pointers.get(event.pointerId);
      if (!pointer) return;
      if (event.cancelable !== false && typeof event.preventDefault === 'function') event.preventDefault();
      this.pointers.delete(event.pointerId);
      this.#releaseEntry(pointer);
    };
    this.root.addEventListener('pointermove', this.onMove);
    this.root.addEventListener('pointerup', this.onUp);
    this.root.addEventListener('pointercancel', this.onUp);
    this.root.addEventListener('lostpointercapture', this.onUp);

    // leaving the tab, the window or the page must not leave a direction pressed
    this.onVisibility = () => {
      if (this.doc && this.doc.hidden) this.releaseAll();
    };
    this.onBlur = () => this.releaseAll();
    this.onPageHide = () => this.releaseAll();
    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('visibilitychange', this.onVisibility);
    }
    if (this.win && typeof this.win.addEventListener === 'function') {
      this.win.addEventListener('blur', this.onBlur);
      this.win.addEventListener('pagehide', this.onPageHide);
    }

    this.attached = true;
    return this;
  }

  /** Release every finger, tap and visual state (a hard reset for this source). */
  releaseAll() {
    for (const pointer of Array.from(this.pointers.values())) {
      this.pointers.delete(pointer.id);
      this.#releaseEntry(pointer);
    }
    this.pointers.clear();
    this.owner.clear();
    for (const [timer, tap] of Array.from(this.tapTimers.entries())) {
      this.timers.clearTimeout(timer);
      this.tapTimers.delete(timer);
      const classes = classListOf(tap.button);
      if (classes) classes.remove('is-down');
      tap.button.setAttribute('aria-pressed', 'false');
      this.manager.releaseSource(tap.sourceId);
      this.onActivity(tap.codes, false);
    }
    for (const entry of this.entries) {
      const classes = classListOf(entry.button);
      if (classes) classes.remove('is-down');
      entry.button.setAttribute('aria-pressed', 'false');
      this.manager.releaseSource(entry.sourceId);
    }
  }

  detach() {
    if (!this.attached) return this;
    this.releaseAll();
    for (const item of this.bound) {
      const { entry, down, onContext, onKeyDown, onClick } = item;
      entry.button.removeEventListener('pointerdown', down);
      entry.button.removeEventListener('contextmenu', onContext);
      entry.button.removeEventListener('keydown', onKeyDown);
      entry.button.removeEventListener('click', onClick);
    }
    if (this.root) {
      this.root.removeEventListener('pointermove', this.onMove);
      this.root.removeEventListener('pointerup', this.onUp);
      this.root.removeEventListener('pointercancel', this.onUp);
      this.root.removeEventListener('lostpointercapture', this.onUp);
    }
    if (this.doc && this.onVisibility) this.doc.removeEventListener('visibilitychange', this.onVisibility);
    if (this.win && this.onBlur) this.win.removeEventListener('blur', this.onBlur);
    if (this.win && this.onPageHide) this.win.removeEventListener('pagehide', this.onPageHide);
    this.bound = [];
    this.entries = [];
    this.buttons = [];
    this.pointers.clear();
    this.owner.clear();
    this.attached = false;
    return this;
  }
}

/* A 1px text field summons the phone keyboard; its characters become DOS keys
   through the same sequential queue. Android IMEs only report the character in
   `input` (keydown gives keyCode 229), so that event is the real source. */
export class SoftKeyboard {
  constructor({ input, manager, isReady = () => true, onNotReady = () => {} } = {}) {
    this.input = input;
    this.manager = manager;
    this.isReady = isReady;
    this.onNotReady = onNotReady;
    this.attached = false;
  }

  open() {
    if (!this.input) return false;
    if (!this.isReady()) { this.onNotReady(); return false; }
    this.input.value = '';
    try { this.input.focus({ preventScroll: true }); } catch (_) { this.input.focus(); }
    return true;
  }

  typeText(text) {
    const codes = codesForText(text);
    if (!codes.length) return 0;
    return this.manager.typeCodes(codes);
  }

  attach() {
    if (this.attached || !this.input) return this;
    this.onKeyDown = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (this.isReady()) this.manager.tap('Enter');
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        if (this.isReady()) this.manager.tap('Backspace');
      }
    };
    this.onBeforeInput = (event) => {
      if (event.inputType === 'deleteContentBackward') {
        event.preventDefault();
        if (this.isReady()) this.manager.tap('Backspace');
      } else if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') {
        event.preventDefault();
        if (this.isReady()) this.manager.tap('Enter');
      }
    };
    this.onInput = () => {
      const typed = this.input.value;
      this.input.value = '';
      this.typeText(typed);
    };
    this.onBlur = () => { this.input.value = ''; };
    this.input.addEventListener('keydown', this.onKeyDown);
    this.input.addEventListener('beforeinput', this.onBeforeInput);
    this.input.addEventListener('input', this.onInput);
    this.input.addEventListener('blur', this.onBlur);
    this.attached = true;
    return this;
  }

  detach() {
    if (!this.attached || !this.input) return this;
    this.input.removeEventListener('keydown', this.onKeyDown);
    this.input.removeEventListener('beforeinput', this.onBeforeInput);
    this.input.removeEventListener('input', this.onInput);
    this.input.removeEventListener('blur', this.onBlur);
    this.attached = false;
    return this;
  }
}

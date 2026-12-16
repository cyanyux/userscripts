import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./gemini-thinking-high.user.js', import.meta.url), 'utf8');

// Exercise the real userscript against a small accessible-menu DOM and fake clock.
function harness({
  initialMedium = false, initialLevel = initialMedium ? 'Medium' : 'Low',
  thinkingReady = true, mediumReady = true, path = '/app',
  localValues = new Map(), tabValues = new Map(), storageBlocked = false, hasNavigation = false,
} = {}) {
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  const listeners = new Map();
  const observers = new Set();
  function notify(target, record) {
    for (const observer of observers) observer.notify(target, record);
  }
  const stats = { layoutReads: 0, modelLayoutReads: 0, pickerQueries: 0, menuQueries: 0, pickerClicks: 0, thinkingClicks: 0, modelClicks: 0, warnings: [], styles: new Set(), mutedOpens: 0, mediumClicks: [], markedOpens: 0, arrowMutedOpens: 0 };
  const state = { model: 'Hydrogen', thinkingReady, mediumReady, cleanupThrows: false };
  const location = {
    href: 'https://gemini.google.com' + path,
    get pathname() { return new URL(this.href).pathname; },
  };
  const document = {
    hidden: false,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    getElementById(id) { return [root, submenu, dialog].find(menu => menu.isConnected && menu.attrs.id === String(id)) || null; },
    querySelector() { stats.pickerQueries++; return state.pickerMissing ? null : picker; },
    querySelectorAll(selector) {
      return [root, submenu, dialog].filter(element =>
        selector.includes('[role="' + element.getAttribute('role') + '"]')
        || (selector.includes('[aria-modal="true"]') && element.getAttribute('aria-modal') === 'true')
        || (selector.includes('dialog[open]') && element.tagName === 'DIALOG' && element.getAttribute('open') !== null));
    },
    createElement() {
      return { remove() { stats.styles.delete(this); } };
    },
    documentElement: { append(style) { stats.styles.add(style); } },
  };
  function emit(type, target = document.body, isTrusted = true) {
    for (const listener of listeners.get(type) || []) listener({ type, isTrusted, target });
  }
  class Element {
    constructor(attrs = {}, parent = null) {
      this.attrs = attrs;
      this.parent = parent;
      this.isConnected = true;
      this.shown = true;
      this.children = [];
      if (parent) parent.children.push(this);
    }
    getAttribute(name) { return this.attrs[name] ?? null; }
    setAttribute(name, value) {
      const oldValue = this.getAttribute(name);
      this.attrs[name] = String(value);
      notify(this, { type: 'attributes', attributeName: name, oldValue });
    }
    removeAttribute(name) {
      if (!(name in this.attrs)) return;
      const oldValue = this.getAttribute(name);
      delete this.attrs[name];
      notify(this, { type: 'attributes', attributeName: name, oldValue });
    }
    checkVisibility() {
      stats.layoutReads++;
      if (this === model) stats.modelLayoutReads++;
      return this.shown && (!this.parent || this.parent.checkVisibility());
    }
    matches() { return this.attrs.disabled || this.attrs['aria-disabled'] === 'true'; }
    get classList() {
      return { contains: name => (this.attrs.class || '').split(' ').includes(name) };
    }
    get parentElement() { return this.parent; }
    closest(selector) {
      const role = /^\[role="([^"]+)"\]$/.exec(selector)?.[1];
      const matches = role ? this.attrs.role === role
        : selector.split(',').some(part => (this.attrs.class || '').split(' ').includes(part.trim().slice(1)));
      return matches ? this : this.parent?.closest(selector) || null;
    }
    contains(element) {
      return element === this || this.children.some(child => child.contains(element));
    }
    querySelector(selector) {
      return this.children.find(child => (child.attrs.class || '').split(' ').includes(selector.slice(1))) || null;
    }
    querySelectorAll(selector) {
      stats.menuQueries++;
      const descendants = [];
      function walk(element) {
        for (const child of element.children) {
          descendants.push(child);
          walk(child);
        }
      }
      walk(this);
      return descendants.filter(child => selector === '[role="menu"]'
        ? child.attrs.role === 'menu' : child.attrs.role?.startsWith('menuitem'));
    }
    focus() { document.activeElement = this; }
    blur() { if (document.activeElement === this) document.activeElement = document.body; }
  }
  const body = new Element();
  document.body = body;
  document.activeElement = body;
  const shell = new Element({ class: 'popover-menu' });
  const root = new Element({ role: 'menu', id: 'mode-menu' }, shell);
  const submenu = new Element({ role: 'menu', id: 'thinking-menu' }, root);
  const dialog = new Element({ role: 'dialog' });
  shell.shown = root.shown = submenu.shown = dialog.shown = false;
  let picker = new Element({ 'aria-controls': 'mode-menu', 'aria-expanded': 'false' });
  const model = new Element({ role: 'menuitemradio' }, root);
  model.textContent = 'Everyday help 4 Hydrogen';
  model.click = () => { stats.modelClicks++; };
  const thinking = new Element({ role: 'menuitem', 'aria-controls': 'thinking-menu' }, root);
  thinking.textContent = ' Thinking level ';
  const medium = new Element({ role: 'menuitemradio' }, submenu);
  medium.textContent = ' Medium Balanced depth ';
  const high = new Element({ role: 'menuitemradio' }, submenu);
  high.textContent = 'High Extra thorough';
  const highLabel = new Element({}, high);
  const low = new Element({ role: 'menuitemradio' }, submenu);
  low.textContent = 'Low Fast and efficient';
  const originalVisible = thinking.checkVisibility.bind(thinking);
  thinking.checkVisibility = () => state.thinkingReady && originalVisible();
  const originalMediumVisible = medium.checkVisibility.bind(medium);
  medium.checkVisibility = () => state.mediumReady && originalMediumVisible();
  function close() {
    root.shown = submenu.shown = false;
    if (state.delayedPressedClear) addTimer(() => picker.removeAttribute('class'), 120);
    else picker.removeAttribute('class');
    if (state.delayedShellClose) addTimer(() => { shell.shown = false; }, 180);
    else shell.shown = false;
    if (state.detachMenuOnClose) root.isConnected = false;
    picker.setAttribute('aria-expanded', 'false');
  }
  function setLabel(isMedium, otherLevel = '') {
    const level = isMedium ? 'Medium' : otherLevel;
    picker.setAttribute('aria-label', 'Open mode picker, currently ' + state.model + (level ? ' ' + level : ''));
    medium.setAttribute('aria-checked', String(isMedium));
    high.setAttribute('aria-checked', String(level === 'High'));
    low.setAttribute('aria-checked', String(!level || level === 'Low'));
  }
  function wirePicker() {
    picker.click = () => {
      stats.pickerClicks++;
      if (now < state.pickerReadyAt) return;
      if (state.ignoredPickerClicks > 0) {
        state.ignoredPickerClicks--;
        return;
      }
      if (root.shown) {
        if (state.cleanupThrows) throw new Error('Simulated cleanup exception');
        close();
      } else {
        if ([...stats.styles].some(style => style.textContent?.includes('.dropdown-icon'))) stats.arrowMutedOpens++;
        if (state.lateControls) picker.setAttribute('aria-controls', 'mode-menu');
        if ([...stats.styles].some(style => style.textContent.includes('clip-path:'))) stats.mutedOpens++;
        if (picker.getAttribute('data-gemini-high-auto-switch') !== null) stats.markedOpens++;
        state.openedFor = location.href;
        shell.shown = root.shown = true;
        picker.setAttribute('class', 'pressed');
        picker.setAttribute('aria-expanded', 'true');
        document.activeElement = thinking;
      }
    };
  }
  thinking.click = () => { stats.thinkingClicks++; submenu.shown = true; document.activeElement = medium; };
  medium.click = () => {
    stats.mediumClicks.push({ openedFor: state.openedFor, url: location.href });
    setLabel(true);
    medium.setAttribute('aria-checked', 'true');
    close();
    if (state.resetMediumOnce) {
      state.resetMediumOnce = false;
      addTimer(() => setLabel(false), 50);
    }
  };
  high.click = () => { setLabel(false, 'High'); close(); };
  low.click = () => { setLabel(false); close(); };
  wirePicker();
  setLabel(initialLevel === 'Medium', initialLevel === 'Low' ? '' : initialLevel);
  function addTimer(callback, delay, repeat = 0) {
    const id = ++sequence;
    timers.set(id, { callback, at: now + delay, repeat });
    return id;
  }
  function storage(values) {
    return {
      getItem(key) {
        if (storageBlocked) throw new Error('Storage blocked');
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        if (storageBlocked) throw new Error('Storage blocked');
        values.set(key, value);
      },
    };
  }
  const window = { localStorage: storage(localValues), sessionStorage: storage(tabValues) };
  if (hasNavigation) {
    const navigation = new EventTarget();
    location.navigate = path => {
      location.href = 'https://gemini.google.com' + path;
      navigation.dispatchEvent(new Event('currententrychange'));
    };
    window.navigation = navigation;
  }
  const context = vm.createContext({
    window, document, location,
    queueMicrotask,
    getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none' }),
    CSS: { escape: value => value }, // Fixture IDs are already valid CSS identifiers.
    Date: { now: () => now },
    console: { warn: (...args) => stats.warnings.push(args) },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.targets = new Map();
        this.records = [];
        this.pending = false;
        observers.add(this);
      }
      observe(target, options) { this.targets.set(target, options); }
      disconnect() { this.targets.clear(); this.records.length = 0; }
      notify(target, record) {
        const interested = [...this.targets].some(([element, options]) =>
          (element === target || (options.subtree && element.contains?.(target)))
          && options[record.type === 'attributes' ? 'attributes' : 'childList']
          && (record.type !== 'attributes' || !options.attributeFilter
            || options.attributeFilter.includes(record.attributeName)));
        if (!interested) return;
        this.records.push({ target, ...record });
        if (this.pending) return;
        this.pending = true;
        queueMicrotask(() => {
          this.pending = false;
          const records = this.records.splice(0);
          if (records.length) this.callback(records, this);
        });
      }
    },
    setTimeout: (callback, delay) => addTimer(callback, delay),
    clearTimeout: id => timers.delete(id),
    setInterval: (callback, delay) => addTimer(callback, delay, delay),
    clearInterval: id => timers.delete(id),
  });
  async function advance(ms) {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    const end = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, timer] = next;
      now = timer.at;
      if (timer.repeat) timer.at += timer.repeat;
      else timers.delete(id);
      timer.callback();
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    }
    now = end;
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  }
  const start = () => vm.runInContext(source, context);
  start();
  return {
    stats, state, location, document, root, shell, submenu, thinking, medium, highLabel, low, model, dialog, timers,
    advance, start, emit, close, setLabel, observers,
    mutate(element) {
      notify(element, { type: 'childList' });
    },
    isMedium: () => / Medium$/.test(picker.attrs['aria-label']),
    isHigh: () => / High$/.test(picker.attrs['aria-label']),
    marker: () => picker.getAttribute('data-gemini-high-auto-switch'),
    picker: () => picker,
    control: () => new Element(),
    autoStyleCount: () => [...stats.styles].filter(style => style.textContent.includes('clip-path:')).length,
    pointerMarked: () => [picker, root, submenu].filter(element =>
      element.getAttribute('data-gemini-high-pointer-focus') !== null),
    version: () => window.__geminiAlwaysHighThinking.version,
    stop: () => window.__geminiAlwaysHighThinking.stop(),
    replacePicker() {
      picker.isConnected = false;
      picker = new Element({ 'aria-controls': 'mode-menu', 'aria-expanded': 'false' });
      wirePicker();
      close();
      setLabel(false);
    },
  };
}

test('selects Medium without clicking a model option', async () => {
  const h = harness();
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.modelClicks, 0);
  assert.equal(h.stats.modelLayoutReads, 0);
  assert.equal(h.root.shown, false);
  assert.equal(h.stats.mutedOpens, 1);
  assert.equal(h.stats.markedOpens, 1);
  assert.equal(h.marker(), null);
  assert.equal(h.version(), '1.6.3');
  assert.equal(h.autoStyleCount(), 0);
});

test('already-Medium idle path performs no layout reads or repeated picker queries', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(60_000);
  assert.equal(h.stats.layoutReads, 0);
  assert.equal(h.stats.pickerQueries, 1);
});

test('saved chats with the Navigation API stay idle and rearm draft polling only on navigation', async () => {
  const h = harness({ initialLevel: 'High', path: '/app/saved-chat', hasNavigation: true });
  await h.advance(60_000);
  assert.equal(h.timers.size, 0);
  assert.equal(h.stats.pickerQueries, 0);
  assert.equal(h.stats.layoutReads, 0);

  h.location.navigate('/app');
  await h.advance(0);
  assert.equal(h.timers.size, 1);
  assert.equal(h.stats.pickerQueries, 1);
  assert.equal(h.stats.pickerClicks, 0);
  assert.equal(h.isHigh(), true);

  h.location.navigate('/app/another-saved-chat');
  await h.advance(0);
  assert.equal(h.timers.size, 0);

  h.document.hidden = true;
  h.emit('visibilitychange');
  h.location.navigate('/app');
  await h.advance(0);
  assert.equal(h.timers.size, 0);
  h.document.hidden = false;
  h.emit('visibilitychange');
  await h.advance(0);
  assert.equal(h.timers.size, 1);
});

test('recovers from same-URL resets and draft picker replacement', async () => {
  const h = harness();
  await h.advance(2500);
  h.setLabel(false);
  await h.advance(2500);
  assert.equal(h.isMedium(), true);
  h.state.model = 'Argon';
  h.location.href += '?draft=next';
  h.replacePicker();
  await h.advance(2500);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.modelClicks, 0);
});

test('respects a manual High selection after inactivity and tab visibility changes', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(0);
  h.picker().click();
  h.thinking.click();
  h.emit('click', h.highLabel);
  h.setLabel(false, 'High');
  h.close();
  await h.advance(60_000);
  assert.equal(h.isHigh(), true);
  h.document.hidden = true;
  h.emit('visibilitychange');
  h.document.hidden = false;
  h.emit('visibilitychange');
  h.replacePicker();
  await h.advance(60_000);
  assert.equal(h.isHigh(), true);
  assert.equal(h.stats.mediumClicks.length, 0);
});

test('manually selecting Medium resumes the default after subsequent Gemini resets', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(0);
  h.picker().click();
  h.thinking.click();
  h.emit('click', h.highLabel);
  h.setLabel(false, 'High');
  h.close();
  await h.advance(3000);
  assert.equal(h.isHigh(), true);
  h.picker().click();
  h.thinking.click();
  h.emit('click', h.medium);
  h.setLabel(true);
  h.close();
  h.setLabel(false);
  await h.advance(3000);
  assert.equal(h.isMedium(), true);
});

test('model clicks and untrusted thinking clicks do not override Medium', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(0);
  h.picker().click();
  h.emit('click', h.model);
  h.thinking.click();
  h.emit('click', h.highLabel, false);
  h.state.model = 'Neon';
  h.setLabel(false);
  h.close();
  await h.advance(3000);
  assert.equal(h.isMedium(), true);
  assert.match(h.picker().getAttribute('aria-label'), /Neon Medium$/);
});

test('a trusted thinking click takes over a pending automatic switch', async () => {
  const h = harness({ mediumReady: false });
  await h.advance(0);
  assert.equal(h.submenu.shown, true);
  h.emit('click', h.highLabel);
  h.setLabel(false, 'High');
  h.close();
  h.state.mediumReady = true;
  await h.advance(60_000);
  assert.equal(h.isHigh(), true);
  assert.equal(h.stats.mediumClicks.length, 0);
  assert.equal(h.autoStyleCount(), 0);
});

test('retries a transiently missing Thinking level control at the short retry deadline', async () => {
  const h = harness({ thinkingReady: false });
  await h.advance(3000);
  assert.equal(h.root.shown, false);
  h.state.thinkingReady = true;
  await h.advance(400);
  assert.equal(h.isMedium(), true);
});

test('limits unsupported controls to three attempts', async () => {
  const h = harness({ thinkingReady: false });
  await h.advance(40_000);
  const reads = h.stats.layoutReads;
  assert.equal(h.stats.mutedOpens, 3);
  await h.advance(40_000);
  assert.equal(h.stats.layoutReads, reads);
  assert.equal(h.isMedium(), false);
  assert.equal(h.autoStyleCount(), 0);
});

test('cancels stale draft work without clicking or cleaning up in an existing chat', async () => {
  const h = harness({ mediumReady: false });
  await h.advance(1500);
  assert.equal(h.submenu.shown, true);
  h.location.href += '/another-chat';
  h.state.mediumReady = true;
  await h.advance(100);
  assert.equal(h.isMedium(), false);
  assert.equal(h.stats.mediumClicks.length, 0);
  assert.equal(h.stats.pickerClicks, 1);
  assert.equal(h.autoStyleCount(), 0);
});

test('saved chats keep their own settings even when the global and tab preferences differ', async () => {
  const localValues = new Map();
  const blank = harness({ localValues });
  await blank.advance(0);
  blank.picker().click();
  blank.thinking.click();
  blank.emit('click', blank.low);
  blank.setLabel(false);
  blank.close();
  const high = harness({ path: '/app/saved-high', initialLevel: 'High', localValues });
  const medium = harness({ path: '/u/1/app/saved-medium', initialMedium: true, localValues });
  await high.advance(30_000);
  await medium.advance(30_000);
  assert.equal(high.isHigh(), true);
  assert.equal(medium.isMedium(), true);
  for (const chat of [high, medium]) {
    assert.equal(chat.stats.pickerQueries, 0);
    assert.equal(chat.stats.pickerClicks, 0);
  }
});

test('drafts restore their own choices and a fresh tab uses the most recent manual choice', async () => {
  const localValues = new Map();
  const firstValues = new Map();
  const secondValues = new Map();
  const first = harness({ localValues, tabValues: firstValues });
  const second = harness({ localValues, tabValues: secondValues });
  await first.advance(0);
  await second.advance(0);
  for (const [tab, choice, isMedium] of [[first, first.highLabel, false], [second, second.medium, true]]) {
    tab.picker().click();
    tab.thinking.click();
    tab.emit('click', choice);
    tab.setLabel(isMedium, isMedium ? '' : 'High');
    tab.close();
  }
  await first.advance(3000);
  assert.equal(first.isHigh(), true);
  const firstRestored = harness({ localValues, tabValues: firstValues });
  const secondRestored = harness({ localValues, tabValues: secondValues });
  const newTab = harness({ localValues });
  await firstRestored.advance(0);
  await secondRestored.advance(0);
  await newTab.advance(0);
  assert.equal(firstRestored.isHigh(), true);
  assert.equal(secondRestored.isMedium(), true);
  assert.equal(newTab.isMedium(), true);
});

test('an in-tab New chat carries its native level into the next reload', async () => {
  const tabValues = new Map();
  const chat = harness({ path: '/app/ready-chat', initialLevel: 'High', tabValues });
  await chat.advance(0);
  chat.location.href = 'https://gemini.google.com/app';
  await chat.advance(1000);
  assert.equal(chat.stats.pickerClicks, 0);
  const restored = harness({ tabValues });
  await restored.advance(0);
  assert.equal(restored.isHigh(), true);
});

test('Low can be remembered and restored without opening a picker already at Low', async () => {
  const localValues = new Map();
  const chat = harness({ path: '/app/ready-chat', initialLevel: 'High', localValues });
  chat.picker().click();
  chat.thinking.click();
  chat.emit('click', chat.low);
  chat.setLabel(false);
  chat.close();
  const alreadyLow = harness({ localValues });
  const initiallyHigh = harness({ localValues, initialLevel: 'High' });
  await alreadyLow.advance(0);
  await initiallyHigh.advance(0);
  assert.equal(alreadyLow.stats.pickerClicks, 0);
  assert.match(initiallyHigh.picker().getAttribute('aria-label'), /Hydrogen$/);
  assert.equal(initiallyHigh.stats.thinkingClicks, 1);
});

test('blocked storage keeps a manual choice working on the current draft', async () => {
  const tab = harness({ storageBlocked: true });
  await tab.advance(0);
  assert.equal(tab.isMedium(), true);
  tab.picker().click();
  tab.thinking.click();
  tab.emit('click', tab.highLabel);
  tab.setLabel(false, 'High');
  tab.close();
  await tab.advance(3000);
  assert.equal(tab.isHigh(), true);
});

test('leaves user menus and dialogs alone; defers while typing', async () => {
  const h = harness();
  h.dialog.shown = true;
  await h.advance(5000);
  assert.equal(h.root.shown, false);
  h.dialog.shown = false;
  h.root.shown = true;
  await h.advance(2500);
  assert.equal(h.submenu.shown, false);
  h.close();
  h.emit('keydown');
  await h.advance(1200);
  assert.equal(h.root.shown, false);
  await h.advance(2000);
  assert.equal(h.isMedium(), true);
});

test('resumes at the end of the typing pause without waiting for a polling tick', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(200);
  h.emit('keydown');
  h.setLabel(false);
  await h.advance(1499);
  assert.equal(h.stats.pickerClicks, 0);
  await h.advance(1);
  assert.equal(h.isMedium(), true);
});

test('cancels a scheduled retry when the tab becomes hidden', async () => {
  const h = harness({ thinkingReady: false });
  await h.advance(3000);
  h.document.hidden = true;
  h.emit('visibilitychange');
  assert.equal(h.timers.size, 0);
  const clicks = h.stats.pickerClicks;
  h.state.thinkingReady = true;
  await h.advance(5000);
  assert.equal(h.stats.pickerClicks, clicks);
  h.document.hidden = false;
  h.emit('visibilitychange');
  await h.advance(0);
  assert.equal(h.isMedium(), true);
});

test('user takeover cancels automation without closing their menu', async () => {
  const h = harness({ thinkingReady: false });
  await h.advance(1200);
  assert.equal(h.root.shown, true);
  h.emit('pointerdown', h.thinking);
  assert.equal(h.autoStyleCount(), 0);
  assert.equal(h.marker(), null);
  h.state.thinkingReady = true;
  await h.advance(2500);
  assert.equal(h.root.shown, true);
  assert.equal(h.submenu.shown, false);
  h.close();
  await h.advance(2500);
  assert.equal(h.isMedium(), true);
  assert.equal(h.autoStyleCount(), 0);
});

test('detects the initial picker in the same turn without a polling delay', async () => {
  const h = harness();
  h.state.pickerMissing = true;
  await h.advance(0);
  assert.equal(h.isMedium(), false);
  h.state.pickerMissing = false;
  h.mutate(h.document);
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.ok([...h.observers].every(observer => !observer.targets.has(h.document)));
});

test('startup discovery stops on pages without a picker', async () => {
  const h = harness();
  h.state.pickerMissing = true;
  await h.advance(11_000);
  assert.ok([...h.observers].every(observer => !observer.targets.has(h.document)));
  h.state.pickerMissing = false;
  await h.advance(1000);
  assert.equal(h.isMedium(), true);
});

test('menu mutations wake a pending switch without waiting for its fallback timer', async () => {
  const h = harness({ mediumReady: false });
  await h.advance(0);
  assert.equal(h.isMedium(), false);
  assert.equal(h.autoStyleCount(), 1);
  h.state.mediumReady = true;
  h.mutate(h.submenu);
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.equal(h.autoStyleCount(), 0);
});

test('stopping in the middle of a switch immediately removes styles and wait timers', async () => {
  const h = harness({ mediumReady: false });
  await h.advance(0);
  assert.equal(h.autoStyleCount(), 1);
  h.stop();
  assert.equal(h.stats.styles.size, 0);
  assert.equal(h.marker(), null);
  assert.equal(h.timers.size, 0);
  await h.advance(0);
  assert.equal(h.root.shown, false);
  assert.equal(h.isMedium(), false);
});

test('hidden tabs stop their interval and resume when shown', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(2500);
  h.document.hidden = true;
  h.emit('visibilitychange');
  assert.equal(h.timers.size, 0);
  h.setLabel(false);
  await h.advance(60_000);
  assert.equal(h.timers.size, 0);
  h.document.hidden = false;
  h.emit('visibilitychange');
  await h.advance(2500);
  assert.equal(h.isMedium(), true);
});

test('cleanup exceptions release the running guard', async () => {
  const h = harness({ thinkingReady: false });
  h.state.cleanupThrows = true;
  await h.advance(4500);
  assert.ok(h.stats.warnings.length);
  h.state.cleanupThrows = false;
  h.state.thinkingReady = true;
  h.close();
  await h.advance(7000);
  assert.equal(h.isMedium(), true);
});

test('reinjection disposes the previous instance; stop clears all observers and timers', async () => {
  const h = harness({ initialMedium: true });
  await h.advance(2500);
  h.start();
  await h.advance(2500);
  assert.equal(h.timers.size, 1);
  h.stop();
  assert.equal(h.timers.size, 0);
  h.setLabel(false);
  h.emit('visibilitychange');
  await h.advance(5000);
  assert.equal(h.timers.size, 0);
  assert.equal(h.isMedium(), false);
});

test('startup does not leave focus on the picker or hidden menu items', async () => {
  const h = harness();
  await h.advance(0);
  assert.equal(h.document.activeElement, h.document.body);
});

test('restores the previously focused control without focusing another control', async () => {
  const h = harness();
  const editor = h.control();
  editor.focus();
  await h.advance(0);
  assert.equal(h.document.activeElement, editor);
  assert.equal(editor.getAttribute('data-gemini-high-pointer-focus'), null);
});

test('pointer focus suppression is scoped and keyboard input immediately restores rings', async () => {
  const h = harness();
  await h.advance(0);
  assert.ok(h.pointerMarked().includes(h.picker()));
  assert.ok(h.pointerMarked().includes(h.root));
  h.emit('keydown');
  assert.equal(h.pointerMarked().length, 0);
  assert.equal(h.stats.styles.size, 0);
  h.setLabel(false);
  await h.advance(2500);
  assert.equal(h.isMedium(), true);
  assert.equal(h.pointerMarked().length, 0);
  h.emit('pointerdown', h.picker());
  assert.ok(h.pointerMarked().includes(h.picker()));
  h.stop();
  assert.equal(h.pointerMarked().length, 0);
  assert.equal(h.stats.styles.size, 0);
});

test('hidden picker mutations do not scan menus or reapply focus styling', async () => {
  const h = harness();
  await h.advance(0);
  h.document.hidden = true;
  h.emit('visibilitychange');
  const queries = h.stats.menuQueries;
  h.picker().setAttribute('aria-expanded', 'true');
  await h.advance(0);
  assert.equal(h.stats.menuQueries, queries);
  h.stop();
  assert.equal(h.stats.styles.size, 0);
});

test('picker visuals are muted even when menu IDs are assigned only on open', async () => {
  const h = harness();
  h.state.lateControls = true;
  h.dialog.setAttribute('id', 'null'); // Native getElementById(null) coerces to this ID.
  h.picker().removeAttribute('aria-controls');
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.arrowMutedOpens, 1);
  assert.equal(h.marker(), null);
  assert.equal(h.dialog.getAttribute('data-gemini-high-pointer-focus'), null);
});

test('reinjection during a pending switch cancels queued observers and the old run', async () => {
  const h = harness({ mediumReady: false });
  await h.advance(0);
  h.picker().setAttribute('aria-disabled', 'false'); // Queued observer delivery.
  h.start();
  await h.advance(0);
  h.state.mediumReady = true;
  h.mutate(h.submenu);
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.mediumClicks.length, 1);
  assert.equal(h.autoStyleCount(), 0);
  h.stop();
  await h.advance(0);
  assert.equal(h.stats.styles.size, 0);
  assert.equal(h.timers.size, 0);
});

// Queue a component update after a successful probe but before its await resumes.
function afterProbe(element, mutate) {
  const check = element.checkVisibility.bind(element);
  let queued = false;
  element.checkVisibility = () => {
    const result = check();
    if (result && !queued) {
      queued = true;
      queueMicrotask(mutate);
    }
    return result;
  };
}

for (const stage of ['thinking', 'medium']) {
  for (const change of ['detach', 'disable', 'move', 'relabel', 'role']) {
    test(`does not click a stale ${stage} option after ${change} between probe and continuation`, async () => {
      const h = harness();
      const option = h[stage];
      afterProbe(option, () => {
        if (change === 'detach') option.isConnected = false;
        if (change === 'disable') option.setAttribute('aria-disabled', 'true');
        if (change === 'relabel') option.textContent = 'Unrelated option';
        if (change === 'role') option.setAttribute('role', 'button');
        if (change === 'move') {
          option.parent.children = option.parent.children.filter(child => child !== option);
          option.parent = h.control();
          option.parent.setAttribute('role', 'menu');
          option.parent.children.push(option);
        }
      });
      await h.advance(0);
      assert.equal(stage === 'medium' ? h.stats.mediumClicks.length : h.stats.thinkingClicks, 0);
      assert.equal(h.isMedium(), false);
      assert.equal(h.autoStyleCount(), 0);
      h.stop();
    });
  }
}

for (const popup of ['dialog', 'alertdialog', 'native-dialog', 'menu']) {
  test(`cancels a pending switch when an unrelated ${popup} appears without stealing focus`, async () => {
    const h = harness({ mediumReady: false });
    await h.advance(0);
    const clicks = h.stats.pickerClicks;
    if (popup === 'native-dialog') {
      h.dialog.removeAttribute('role');
      h.dialog.tagName = 'DIALOG';
      h.dialog.setAttribute('open', '');
    } else h.dialog.setAttribute('role', popup);
    h.dialog.shown = true;
    h.dialog.focus();
    h.state.mediumReady = true;
    h.mutate(h.submenu);
    await h.advance(0);
    assert.equal(h.stats.mediumClicks.length, 0);
    assert.equal(h.stats.pickerClicks, clicks); // Cleanup must not click behind the popup either.
    assert.equal(h.document.activeElement, h.dialog);
    assert.equal(h.dialog.shown, true);
    assert.equal(h.marker(), null);
    assert.equal(h.stats.styles.size, 0);
    await h.advance(6000);
    assert.equal(h.stats.pickerClicks, clicks);
    h.stop();
  });
}

test('recovers promptly when two picker clicks are ignored during startup', async () => {
  const h = harness();
  h.state.ignoredPickerClicks = 2;
  await h.advance(0);
  assert.equal(h.stats.pickerClicks, 1);
  assert.equal(h.isMedium(), false);
  await h.advance(1200);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.pickerClicks, 3);
  assert.equal(h.stats.mediumClicks.length, 1);
  assert.equal(h.autoStyleCount(), 0);
});

test('cold start recovers when a visible picker accepts clicks only after eight seconds', async () => {
  const h = harness();
  h.state.pickerReadyAt = 8000;
  await h.advance(15_000);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.mediumClicks.length, 1);
  assert.equal(h.autoStyleCount(), 0);
});

test('late cold start retries do not follow navigation into a saved chat', async () => {
  const h = harness({ hasNavigation: true });
  h.state.pickerReadyAt = 8000;
  await h.advance(2000);
  assert.equal(h.stats.pickerClicks, 3);
  h.location.navigate('/app/saved-chat');
  await h.advance(15_000);
  assert.equal(h.stats.pickerClicks, 3);
  assert.equal(h.autoStyleCount(), 0);
});

test('a permanently unresponsive picker stops retrying and releases all masks', async () => {
  const h = harness();
  h.state.pickerReadyAt = Infinity;
  await h.advance(30_000);
  assert.equal(h.stats.pickerClicks, 7);
  assert.equal(h.autoStyleCount(), 0);
  await h.advance(60_000);
  assert.equal(h.stats.pickerClicks, 7);
});

test('retries promptly if initialization resets Medium during menu cleanup', async () => {
  const h = harness();
  h.state.delayedShellClose = true;
  h.state.resetMediumOnce = true;
  await h.advance(500);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.mediumClicks.length, 2);
  assert.equal(h.autoStyleCount(), 0);
});

test('re-enabling the picker grants another attempt after the retry budget is spent', async () => {
  const h = harness({ thinkingReady: false });
  await h.advance(40_000);
  assert.equal(h.stats.mutedOpens, 3);
  h.picker().setAttribute('aria-disabled', 'true');
  await h.advance(0);
  assert.equal(h.stats.mutedOpens, 3);
  h.state.thinkingReady = true;
  h.picker().removeAttribute('aria-disabled');
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.mutedOpens, 4);
});

for (const stage of ['thinking', 'medium']) {
  test(`does not click ${stage} if a modal appears after the probe succeeds`, async () => {
    const h = harness();
    afterProbe(h[stage], () => {
      h.dialog.shown = true;
      h.dialog.focus();
    });
    await h.advance(0);
    assert.equal(stage === 'medium' ? h.stats.mediumClicks.length : h.stats.thinkingClicks, 0);
    assert.equal(h.document.activeElement, h.dialog);
    assert.equal(h.stats.pickerClicks, 1);
    assert.equal(h.stats.styles.size, 0);
    h.stop();
  });
}

for (const trigger of ['picker', 'thinking']) {
  test(`rejects Medium if the ${trigger} no longer controls the probed menu`, async () => {
    const h = harness();
    afterProbe(h.medium, () => (trigger === 'picker' ? h.picker() : h.thinking).removeAttribute('aria-controls'));
    await h.advance(0);
    assert.equal(h.stats.mediumClicks.length, 0);
    assert.equal(h.autoStyleCount(), 0);
    h.stop();
  });
}

test('retries safely after a stale option becomes available again', async () => {
  const h = harness();
  afterProbe(h.medium, () => { h.medium.isConnected = false; });
  await h.advance(0);
  assert.equal(h.stats.mediumClicks.length, 0);
  h.medium.isConnected = true;
  await h.advance(6000);
  assert.equal(h.isMedium(), true);
  assert.equal(h.stats.mediumClicks.length, 1);
  assert.equal(h.stats.modelClicks, 0);
});

test('cleanup after trusted cancellation leaves a newly opened modal alone', async () => {
  const h = harness({ mediumReady: false });
  await h.advance(0);
  const clicks = h.stats.pickerClicks;
  h.dialog.shown = true;
  h.dialog.focus();
  h.emit('keydown', h.dialog);
  await h.advance(0);
  assert.equal(h.stats.pickerClicks, clicks);
  assert.equal(h.stats.mediumClicks.length, 0);
  assert.equal(h.document.activeElement, h.dialog);
  assert.equal(h.stats.styles.size, 0);
  h.stop();
});

for (const detached of [false, true]) {
  test(`keeps a closing shell masked after its menu is ${detached ? 'detached' : 'hidden'}`, async () => {
    const h = harness();
    h.state.delayedShellClose = true;
    h.state.detachMenuOnClose = detached;
    await h.advance(0);
    assert.equal(h.isMedium(), true);
    assert.equal(h.shell.shown, true);
    assert.equal(h.autoStyleCount(), 1);
    assert.equal(h.shell.getAttribute('data-gemini-high-menu-mask'), '');
    await h.advance(250);
    assert.equal(h.autoStyleCount(), 0);
    assert.equal(h.shell.getAttribute('data-gemini-high-menu-mask'), null);
    h.stop();
  });
}

test('stop restores pre-existing shell markers during delayed closing', async () => {
  const h = harness();
  h.state.delayedShellClose = true;
  h.shell.setAttribute('data-gemini-high-menu-mask', 'existing');
  await h.advance(0);
  assert.equal(h.shell.getAttribute('data-gemini-high-menu-mask'), '');
  h.stop();
  await h.advance(0);
  assert.equal(h.shell.getAttribute('data-gemini-high-menu-mask'), 'existing');
  assert.equal(h.stats.styles.size, 0);
});

test('a popup during closing cancels cleanup without moving its focus', async () => {
  const h = harness();
  h.state.delayedShellClose = true;
  await h.advance(0);
  const clicks = h.stats.pickerClicks;
  h.dialog.shown = true;
  h.dialog.focus();
  await h.advance(100);
  assert.equal(h.stats.pickerClicks, clicks);
  assert.equal(h.document.activeElement, h.dialog);
  assert.equal(h.autoStyleCount(), 0);
  assert.equal(h.shell.getAttribute('data-gemini-high-menu-mask'), null);
  h.stop();
});

test('keeps the picker masked until the delayed pressed state ends', async () => {
  const h = harness();
  h.state.delayedPressedClear = true;
  await h.advance(0);
  assert.equal(h.isMedium(), true);
  assert.equal(h.root.shown, false);
  assert.equal(h.picker().classList.contains('pressed'), true);
  assert.equal(h.marker(), '');
  await h.advance(200);
  assert.equal(h.marker(), null);
  assert.equal(h.autoStyleCount(), 0);
});

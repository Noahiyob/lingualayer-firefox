import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers";
import vm from "node:vm";

const coreSource = await readFile("src/netflix/core.js", "utf8");
const providersSource = await readFile("src/netflix/providers.js", "utf8");
const storageSource = await readFile("src/netflix/storage.js", "utf8");
const uiSource = await readFile("src/minimal/ui.js", "utf8");
const contentSource = await readFile("src/netflix/content.js", "utf8");

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, callback, options = {}) {
    const values = this.listeners.get(type) || [];
    values.push({ callback, capture: options === true || Boolean(options?.capture) });
    this.listeners.set(type, values);
  }

  removeEventListener(type, callback) {
    const values = this.listeners.get(type) || [];
    this.listeners.set(type, values.filter((entry) => entry.callback !== callback));
  }

  emit(type, event = {}) {
    event.type ||= type;
    event.target ||= this;
    event.currentTarget = this;
    for (const { callback } of [...(this.listeners.get(type) || [])]) {
      callback(event);
      if (event.immediatePropagationStopped) {
        break;
      }
    }
    return !event.defaultPrevented;
  }
}

class FakeClassList {
  constructor(element) {
    this.element = element;
    this.values = new Set();
  }

  add(...names) {
    names.filter(Boolean).forEach((name) => this.values.add(name));
  }

  remove(...names) {
    names.forEach((name) => this.values.delete(name));
  }

  contains(name) {
    return this.values.has(name);
  }

  toggle(name, force) {
    const enabled = force === undefined ? !this.values.has(name) : Boolean(force);
    if (enabled) {
      this.values.add(name);
    } else {
      this.values.delete(name);
    }
    return enabled;
  }

  toString() {
    return [...this.values].join(" ");
  }
}

class FakeStyle {
  constructor() {
    this.values = new Map();
  }

  setProperty(name, value) {
    this.values.set(name, String(value));
  }

  removeProperty(name) {
    this.values.delete(name);
  }
}

function selectorTail(selector) {
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const character = selector[index];
    if (quote) {
      if (character === quote) {
        quote = "";
      }
      continue;
    }
    if (character === "\"" || character === "'") {
      quote = character;
    } else if (character === "[") {
      depth += 1;
    } else if (character === "]") {
      depth -= 1;
    } else if (!depth && (character === ">" || /\s/.test(character))) {
      while (index + 1 < selector.length && /\s/.test(selector[index + 1])) {
        index += 1;
      }
      start = index + 1;
    }
  }
  return selector.slice(start).trim();
}

function dataProperty(name) {
  return name.slice(5).replace(/-([a-z])/g, (_match, letter) =>
    letter.toUpperCase());
}

class FakeNode extends FakeEventTarget {
  constructor(tagName, ownerDocument) {
    super();
    this.tagName = tagName === "#text" || tagName === "#fragment" ? "" :
      tagName.toUpperCase();
    this.nodeType = tagName === "#text" ? 3 : tagName === "#fragment" ? 11 : 1;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this.classList = new FakeClassList(this);
    this.dataset = {};
    this.style = new FakeStyle();
    this.attributes = new Map();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.id = "";
    this.type = "";
    this.title = "";
    this.scrollTop = 0;
    this.clientHeight = 500;
    this.offsetHeight = 40;
    this.offsetTop = 0;
    this._text = "";
    this._rect = null;
  }

  get className() {
    return this.classList.toString();
  }

  set className(value) {
    this.classList.values = new Set(String(value || "").split(/\s+/).filter(Boolean));
  }

  get children() {
    return this.childNodes.filter((node) => node.nodeType === 1);
  }

  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }

  get isConnected() {
    let current = this;
    while (current) {
      if (current === this.ownerDocument?.documentElement) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  }

  get textContent() {
    return this._text + this.childNodes.map((node) => node.textContent).join("");
  }

  set textContent(value) {
    this._text = String(value ?? "");
    this.childNodes = [];
  }

  append(...nodes) {
    for (const value of nodes) {
      const node = typeof value === "string" ?
        this.ownerDocument.createTextNode(value) : value;
      if (!node) {
        continue;
      }
      if (node.nodeType === 11) {
        const children = [...node.childNodes];
        node.childNodes = [];
        this.append(...children);
        continue;
      }
      node.remove?.();
      node.parentNode = this;
      node.ownerDocument ||= this.ownerDocument;
      node.offsetTop = this.children.length * 48;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) {
      child.parentNode = null;
    }
    this.childNodes = [];
    this._text = "";
    this.append(...nodes);
  }

  after(...nodes) {
    const parent = this.parentNode;
    if (!parent) {
      return;
    }
    let index = parent.childNodes.indexOf(this) + 1;
    for (const node of nodes) {
      node.remove?.();
      node.parentNode = parent;
      parent.childNodes.splice(index, 0, node);
      index += 1;
    }
  }

  remove() {
    if (!this.parentNode?.childNodes) {
      this.parentNode = null;
      return;
    }
    const index = this.parentNode.childNodes.indexOf(this);
    if (index >= 0) {
      this.parentNode.childNodes.splice(index, 1);
    }
    this.parentNode = null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "id") {
      this.id = String(value);
    } else if (name === "class") {
      this.className = value;
    } else if (name.startsWith("data-")) {
      this.dataset[dataProperty(name)] = String(value);
    }
  }

  getAttribute(name) {
    if (name === "id") {
      return this.id || null;
    }
    if (name === "class") {
      return this.className || null;
    }
    if (name.startsWith("data-")) {
      return this.dataset[dataProperty(name)] ?? null;
    }
    return this.attributes.get(name) ?? null;
  }

  matches(selector) {
    return String(selector).split(",").some((entry) => {
      let part = selectorTail(entry.trim());
      const firstChild = part.includes(":first-child");
      part = part.replace(/:first-child/g, "");
      if (firstChild && this.parentElement?.children[0] !== this) {
        return false;
      }
      const tag = part.match(/^[a-z][\w-]*/i)?.[0];
      if (tag && this.tagName.toLocaleLowerCase() !== tag.toLocaleLowerCase()) {
        return false;
      }
      for (const id of part.matchAll(/#([\w-]+)/g)) {
        if (this.id !== id[1]) {
          return false;
        }
      }
      for (const className of part.matchAll(/\.([\w-]+)/g)) {
        if (!this.classList.contains(className[1])) {
          return false;
        }
      }
      const attributePattern = /\[([^\]\s=*]+)\s*(\*=|=)?\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))?\s*\]/g;
      for (const match of part.matchAll(attributePattern)) {
        const actual = this.getAttribute(match[1]);
        const expected = match[3] ?? match[4] ?? match[5];
        if (!match[2] && actual === null) {
          return false;
        }
        if (match[2] === "=" && actual !== expected) {
          return false;
        }
        if (match[2] === "*=" && !String(actual || "").includes(expected)) {
          return false;
        }
      }
      return true;
    });
  }

  querySelectorAll(selector) {
    const result = [];
    const seen = new Set();
    function visit(node) {
      for (const child of node.childNodes) {
        if (child.nodeType === 1 && child.matches(selector) && !seen.has(child)) {
          seen.add(child);
          result.push(child);
        }
        visit(child);
      }
    }
    visit(this);
    return result;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector) {
    let current = this;
    while (current?.nodeType === 1) {
      if (current.matches(selector)) {
        return current;
      }
      current = current.parentNode;
    }
    return null;
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  }

  getBoundingClientRect() {
    if (this._rect) {
      return { ...this._rect };
    }
    if (this.classList.contains("llm-panel")) {
      return { top: 0, right: 1280, bottom: 720, left: 900,
        width: 380, height: 720 };
    }
    return { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }
}

class FakeDocument extends FakeEventTarget {
  constructor() {
    super();
    this.title = "Episode - Netflix";
    this.fullscreenElement = null;
    this.activeElement = null;
    this.documentElement = new FakeNode("html", this);
    this.documentElement.clientWidth = 1280;
  }

  createElement(tagName) {
    return new FakeNode(tagName, this);
  }

  createDocumentFragment() {
    return new FakeNode("#fragment", this);
  }

  createTextNode(value) {
    const node = new FakeNode("#text", this);
    node._text = String(value);
    return node;
  }

  querySelector(selector) {
    if (this.documentElement.matches(selector)) {
      return this.documentElement;
    }
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector) {
    const result = this.documentElement.querySelectorAll(selector);
    return this.documentElement.matches(selector) ?
      [this.documentElement, ...result] : result;
  }

  getElementById(id) {
    return this.querySelector(`#${id}`);
  }
}

function contentHarness(options = {}) {
  const documentRef = new FakeDocument();
  const playerView = documentRef.createElement("div");
  playerView.className = "watch-video--player-view";
  playerView._rect = {
    top: 0, right: 1280, bottom: 720, left: 0, width: 1280, height: 720
  };
  const video = documentRef.createElement("video");
  video._rect = { ...playerView._rect };
  const nativeCaption = documentRef.createElement("div");
  nativeCaption.className = "player-timedtext";
  playerView.append(video, nativeCaption);
  documentRef.documentElement.append(playerView);

  const listeners = new Map();
  const timeouts = new Map();
  const intervals = new Map();
  const frames = new Map();
  const posted = [];
  const assigned = [];
  const clipboardWrites = [];
  const sessionValues = options.sessionValues || new Map();
  const stored = {
    lingualayerNetflixPhrases: options.savedPhrases || [],
    ...(options.settings ? { lingualayerNetflixSettings: options.settings } : {})
  };
  let nextId = 1;
  let now = 100;
  let randomId = 1;
  let uiCallbacks = null;
  const locationRef = {
    pathname: options.pathname || "/watch/100",
    href: `https://www.netflix.com${options.pathname || "/watch/100"}`,
    assign(url) {
      assigned.push(String(url));
      const parsed = new URL(url);
      this.pathname = parsed.pathname;
      this.href = parsed.href;
    }
  };

  function addWindowListener(type, callback, listenerOptions = {}) {
    const values = listeners.get(type) || [];
    values.push({
      callback,
      capture: listenerOptions === true || Boolean(listenerOptions?.capture)
    });
    listeners.set(type, values);
  }

  function removeWindowListener(type, callback) {
    const values = listeners.get(type) || [];
    listeners.set(type, values.filter((entry) => entry.callback !== callback));
  }

  const sandbox = {
    AbortController,
    document: documentRef,
    location: locationRef,
    navigator: {
      clipboard: {
        async writeText(value) {
          clipboardWrites.push(value);
        }
      }
    },
    browser: {
      storage: {
        local: {
          async get(key) {
            return { [key]: structuredClone(stored[key]) };
          },
          async set(value) {
            Object.assign(stored, structuredClone(value));
          }
        }
      }
    },
    sessionStorage: {
      getItem(key) { return sessionValues.get(key) || null; },
      setItem(key, value) { sessionValues.set(key, String(value)); },
      removeItem(key) { sessionValues.delete(key); }
    },
    performance: { now: () => now },
    crypto: { randomUUID: () => `content-${randomId++}` },
    innerWidth: 1280,
    addEventListener: addWindowListener,
    removeEventListener: removeWindowListener,
    dispatchEvent(event) {
      for (const { callback } of [...(listeners.get(event.type) || [])]) {
        callback(event);
      }
      return true;
    },
    postMessage(message) {
      posted.push(structuredClone(message));
    },
    setTimeout(callback, delay = 0) {
      const id = nextId++;
      timeouts.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval(callback, delay = 0) {
      const id = nextId++;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
    requestAnimationFrame(callback) {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    open() { return null; },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    Blob,
    URL
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(coreSource, context);
  vm.runInContext(providersSource, context);
  if (options.translationProvider) {
    context.LLNetflixProviders.registry.register(
      options.translationProvider.id || "test-translation",
      options.translationProvider.provider
    );
  }
  vm.runInContext(storageSource, context);
  vm.runInContext(uiSource, context);
  const originalCreate = context.LLMinimalUI.create;
  context.LLMinimalUI.create = (documentValue, callbacks) => {
    uiCallbacks = callbacks;
    return originalCreate(documentValue, callbacks);
  };
  vm.runInContext(contentSource, context);
  const windowProxy = vm.runInContext("window", context);

  function event(type, target = null, values = {}) {
    return {
      type,
      target,
      defaultPrevented: false,
      immediatePropagationStopped: false,
      composedPath: () => target ? [target] : [],
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() { this.immediatePropagationStopped = true; },
      ...values
    };
  }

  function dispatchWindow(type, values = {}) {
    const current = event(type, null, values);
    for (const { callback } of [...(listeners.get(type) || [])]) {
      callback(current);
      if (current.immediatePropagationStopped) {
        break;
      }
    }
    return current;
  }

  function dispatchMessage(data) {
    dispatchWindow("message", { source: windowProxy, data });
  }

  function dispatchDocument(type, target, values = {}) {
    const current = event(type, target, values);
    documentRef.emit(type, current);
    return current;
  }

  async function settle() {
    for (let index = 0; index < 6; index += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function flushTimers(maxDelay = 100) {
    for (let pass = 0; pass < 20; pass += 1) {
      const ready = [...timeouts].filter(([, timer]) => timer.delay <= maxDelay);
      if (!ready.length) {
        break;
      }
      for (const [id, timer] of ready) {
        if (timeouts.delete(id)) {
          timer.callback();
        }
      }
      await settle();
    }
  }

  function runFrame(time = now + 16) {
    now = time;
    const current = [...frames];
    frames.clear();
    for (const [, callback] of current) {
      callback(time);
    }
  }

  async function runRoutePoll() {
    for (const timer of intervals.values()) {
      if (timer.delay === 500) {
        timer.callback();
      }
    }
    await flushTimers();
  }

  function ready(channelId = "page-channel") {
    dispatchMessage({
      type: "lingualayer-netflix-ready",
      protocol: "lingualayer-netflix-v1",
      channelId
    });
  }

  function state(overrides = {}) {
    const sourceId = overrides.selectedTrackId || "text-de";
    const audioId = overrides.selectedAudioTrackId || "audio-de";
    const targetId = Object.hasOwn(overrides, "targetTrackId") ?
      overrides.targetTrackId : "text-en";
    const tracks = [
      { id: "text-de", language: "de", label: "Deutsch",
        kind: "subtitles", rawTrackType: "subtitles", hydrated: true },
      { id: "text-en", language: "en", label: "English",
        kind: "subtitles", rawTrackType: "subtitles", hydrated: true },
      { id: "text-fr", language: "fr", label: "Français",
        kind: "subtitles", rawTrackType: "subtitles", hydrated: true },
      { id: "text-fr-cc", language: "fr", label: "Français CC",
        kind: "closedcaptions", rawTrackType: "closedcaptions",
        isClosedCaptions: true, hydrated: true }
    ];
    const audioTracks = [
      { id: "audio-de", language: "de", label: "Deutsch", kind: "primary" },
      { id: "audio-en", language: "en", label: "English", kind: "primary" }
    ];
    dispatchMessage({
      type: "lingualayer-netflix-state",
      protocol: "lingualayer-netflix-v1",
      channelId: "page-channel",
      sequence: overrides.sequence || 1,
      videoId: overrides.videoId ?? "100",
      generation: overrides.generation || 1,
      playerReady: overrides.playerReady ?? true,
      playbackState: overrides.playbackState || "main-ready",
      sourceStatus: overrides.sourceStatus || "ready",
      targetStatus: Object.hasOwn(overrides, "targetStatus") ?
        overrides.targetStatus : "ready",
      errorCode: overrides.errorCode || "",
      targetMode: overrides.targetMode || "human",
      tracks,
      audioTracks,
      selectedTrackId: sourceId,
      selectedAudioTrackId: audioId,
      sourceTrack: tracks.find((track) => track.id === sourceId),
      targetTrack: tracks.find((track) => track.id === targetId),
      audioTrack: audioTracks.find((track) => track.id === audioId),
      sourceCues: overrides.sourceCues || [
        { startMs: 1000, endMs: 3000, text: "Quelle" }
      ],
      targetCues: Object.hasOwn(overrides, "targetCues") ? overrides.targetCues : [
        { startMs: 1000, endMs: 3000, text: "Target" }
      ],
      metadata: { videoTitle: "Episode", packageId: "package-100" },
      currentTimeMs: overrides.currentTimeMs ?? 1500,
      durationMs: 60_000,
      paused: false,
      playing: true,
      playbackRate: 1,
      ccEnabled: true
    });
  }

  return {
    assigned,
    clipboardWrites,
    context,
    dispatchDocument,
    dispatchKey(key, modifiers = {}) {
      return dispatchWindow("keydown", {
        key,
        repeat: false,
        altKey: false,
        ctrlKey: Boolean(modifiers.ctrlKey),
        metaKey: Boolean(modifiers.metaKey),
        shiftKey: false
      });
    },
    document: documentRef,
    flushTimers,
    get location() { return locationRef; },
    get posted() { return posted; },
    ready,
    runFrame,
    runRoutePoll,
    sessionValues,
    settle,
    state,
    stored,
    get uiCallbacks() { return uiCallbacks; }
  };
}

test("Netflix content mounts the real panel and synchronizes its overlay", async () => {
  const harness = contentHarness();
  await harness.settle();
  await harness.flushTimers();
  harness.ready();
  harness.state();
  harness.runFrame();
  await harness.flushTimers();

  const root = harness.document.getElementById("lingualayer-minimal-root");
  const panel = root.querySelector(".llm-panel");
  const overlay = harness.document.querySelector(".llm-overlay");
  assert.ok(root.classList.contains("llm-netflix-root"));
  assert.equal(panel.hidden, false);
  assert.ok(overlay);
  assert.ok(overlay.parentElement.classList.contains("watch-video--player-view"));
  assert.equal(overlay.classList.contains("visible"), true);
  assert.equal(harness.document.documentElement.classList.contains(
    "llm-native-captions-hidden"
  ), true);

  harness.document.fullscreenElement = overlay.parentElement;
  harness.document.emit("fullscreenchange", { type: "fullscreenchange" });
  await harness.flushTimers();
  assert.equal(panel.hidden, true);
  assert.equal(root.classList.contains("llm-fullscreen"), true);
  assert.equal(overlay.classList.contains("visible"), true);

  harness.document.fullscreenElement = null;
  harness.document.emit("fullscreenchange", { type: "fullscreenchange" });
  await harness.flushTimers();
  assert.equal(panel.hidden, false);
});

test("Netflix settings expose exact human variants and disabled machine targets", async () => {
  const harness = contentHarness();
  await harness.settle();
  harness.ready();
  harness.state();

  const root = harness.document.getElementById("lingualayer-minimal-root");
  const audio = root.querySelector("select[aria-label=\"Netflix-Audiospur\"]");
  const source = root.querySelector("select[aria-label=\"Originalspur\"]");
  const translation = root.querySelector(
    "select[aria-label=\"Netflix-Übersetzungssprache\"]"
  );
  assert.ok(audio);
  assert.ok(source);
  assert.ok(translation);
  const options = translation.querySelectorAll("option");
  assert.equal(options.some((option) => option.value === "human:text-fr"), true);
  assert.equal(options.some((option) => option.value === "human:text-fr-cc"), true);
  assert.match(options.find((option) =>
    option.value === "human:text-fr").textContent, /Menschlich.*Nicht-CC/);
  assert.match(options.find((option) =>
    option.value === "human:text-fr-cc").textContent, /Menschlich.*CC/);
  const machine = options.filter((option) =>
    option.value.startsWith("machine:"));
  assert.ok(machine.length >= 35);
  assert.equal(machine.every((option) => option.disabled), true);
  assert.match(root.querySelector(".llm-netflix-provider-hint").textContent,
    /nicht verfügbar.*kein Provider/i);

  translation.value = "human:text-fr-cc";
  translation.emit("change");
  assert.equal(harness.posted.at(-1).action, "setTargetTrack");
  assert.equal(harness.posted.at(-1).trackId, "text-fr-cc");
  assert.equal(root.querySelector(".llm-cue-target").textContent, "");
  harness.state({ sequence: 2, generation: 2,
    targetTrackId: "text-fr-cc", targetCues: [
      { startMs: 1000, endMs: 3000, text: "Cible CC" }
    ] });
  assert.equal(root.querySelector(".llm-cue-target").textContent, "Cible CC");
});

test("Netflix machine translation uses the provider and discards stale languages", async () => {
  const calls = [];
  const pending = [];
  const harness = contentHarness({
    translationProvider: {
      id: "local-provider",
      provider: {
        translateCues(request) {
          calls.push(request);
          return new Promise((resolve) => pending.push({ request, resolve }));
        }
      }
    }
  });
  await harness.settle();
  harness.ready();
  harness.state();
  harness.runFrame();
  const translation = harness.document.querySelector(
    "select[aria-label=\"Netflix-Übersetzungssprache\"]"
  );

  translation.value = "machine:es";
  translation.emit("change");
  await harness.settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].platform, "netflix");
  assert.equal(calls[0].sourceLanguage, "de");
  assert.equal(calls[0].targetLanguage, "es");
  assert.equal(calls[0].cues[0].text, "Quelle");
  assert.equal(harness.posted.some((message) =>
    message.action === "setMachineTarget" && message.language === "es"), true);

  translation.value = "machine:fr";
  translation.emit("change");
  await harness.settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal.aborted, true);
  pending[0].resolve([{ index: 0, text: "ALT" }]);
  pending[1].resolve([{ index: 0, text: "Nouveau" }]);
  await harness.settle();
  assert.equal(harness.document.querySelector(".llm-cue-target").textContent,
    "Nouveau");

  translation.value = "machine:es";
  translation.emit("change");
  await harness.settle();
  assert.equal(calls.length, 3);
  pending[2].resolve([{ index: 0, text: "Nuevo" }]);
  await harness.settle();
  translation.value = "machine:fr";
  translation.emit("change");
  await harness.settle();
  assert.equal(calls.length, 3, "the completed French cues should come from cache");
  assert.equal(harness.document.querySelector(".llm-cue-target").textContent,
    "Nouveau");
});

test("Netflix ads abort provider work and stabilization does not restart it", async () => {
  const calls = [];
  const harness = contentHarness({
    translationProvider: {
      id: "local-provider",
      provider: {
        translateCues(request) {
          calls.push(request);
          return new Promise(() => {});
        }
      }
    }
  });
  await harness.settle();
  harness.ready();
  harness.state();
  harness.runFrame();
  const translation = harness.document.querySelector(
    "select[aria-label=\"Netflix-Übersetzungssprache\"]"
  );
  translation.value = "machine:es";
  translation.emit("change");
  await harness.settle();
  assert.equal(calls.length, 1);

  harness.state({ sequence: 2, playbackState: "ad-blocked",
    targetTrackId: null, targetStatus: "idle", targetCues: [] });
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(harness.document.querySelector(".llm-overlay")
    .classList.contains("visible"), false);
  harness.state({ sequence: 3, playbackState: "main-stabilizing",
    targetTrackId: null, targetStatus: "idle", targetCues: [] });
  await harness.settle();
  assert.equal(calls.length, 1);
  harness.state({ sequence: 4, playbackState: "main-ready",
    targetTrackId: null, targetStatus: "idle", targetCues: [] });
  await harness.settle();
  assert.equal(calls.length, 2);
});

test("Netflix content shortcuts and route lifecycle use the page protocol", async () => {
  const harness = contentHarness();
  await harness.settle();
  harness.ready();
  harness.state();
  harness.runFrame();

  harness.dispatchKey(" ");
  harness.dispatchKey("d");
  harness.dispatchKey("r");
  await harness.settle();
  assert.equal(harness.posted.some((message) =>
    message.type === "lingualayer-netflix-command" &&
    message.action === "pause"), true);
  assert.equal(harness.posted.some((message) =>
    message.type === "lingualayer-netflix-command" &&
    message.action === "seek"), true);
  assert.equal(harness.stored.lingualayerNetflixPhrases.length, 1);

  harness.location.pathname = "/browse";
  await harness.runRoutePoll();
  assert.equal(harness.document.getElementById("lingualayer-minimal-root"), null);
  assert.equal(harness.document.documentElement.classList.contains(
    "llm-native-captions-hidden"
  ), false);
  assert.equal(harness.posted.some((message) =>
    message.type === "lingualayer-netflix-command" &&
    message.action === "disconnect"), true);

  harness.location.pathname = "/watch/200";
  await harness.runRoutePoll();
  assert.ok(harness.document.getElementById("lingualayer-minimal-root"));
});

test("opening a saved Netflix phrase restores every track before seeking", async () => {
  const harness = contentHarness();
  await harness.settle();
  harness.ready();
  harness.state();
  harness.runFrame();
  const saved = {
    videoId: "100",
    sourceTrackId: "text-en",
    targetTrackId: "text-fr-cc",
    targetLanguage: "fr",
    audioTrackId: "audio-en",
    startMs: 1200
  };

  harness.uiCallbacks.onSavedCueClick(saved);
  assert.equal(harness.posted.at(-1).action, "setSourceTrack");
  assert.equal(harness.posted.at(-1).trackId, "text-en");

  harness.state({ sequence: 2, generation: 2, selectedTrackId: "text-en",
    targetTrackId: "text-fr" });
  assert.equal(harness.posted.at(-1).action, "setAudioTrack");
  assert.equal(harness.posted.at(-1).trackId, "audio-en");

  harness.state({ sequence: 3, generation: 3, selectedTrackId: "text-en",
    selectedAudioTrackId: "audio-en", targetTrackId: "text-fr" });
  assert.equal(harness.posted.at(-1).action, "setTargetTrack");
  assert.equal(harness.posted.at(-1).trackId, "text-fr-cc");

  harness.state({ sequence: 4, generation: 4, selectedTrackId: "text-en",
    selectedAudioTrackId: "audio-en", targetTrackId: "text-fr-cc" });
  const tail = harness.posted.slice(-2);
  assert.deepEqual(tail.map((message) => message.action), ["seek", "play"]);
  assert.equal(tail[0].timeMs, 1000);
});

test("cross-episode saved navigation persists the pending track reference", async () => {
  const saved = {
    videoId: "200",
    sourceTrackId: "text-en",
    targetTrackId: "text-fr-cc",
    targetLanguage: "fr",
    audioTrackId: "audio-en",
    startMs: 1200,
    endMs: 2000,
    sourceText: "Saved",
    targetText: "Gespeichert",
    watchUrl: "https://www.netflix.com/watch/200?t=1"
  };
  const harness = contentHarness({ savedPhrases: [saved] });
  await harness.settle();
  harness.ready();
  harness.state();
  const savedButton = harness.document.querySelector("[data-saved-id]");

  const click = harness.dispatchDocument("click", savedButton);
  assert.equal(click.defaultPrevented, true);
  assert.equal(harness.assigned[0], saved.watchUrl);
  const pending = JSON.parse(harness.sessionValues.get(
    "lingualayerNetflixPendingSavedPhrase"
  ));
  assert.equal(pending.videoId, "200");
  assert.equal(pending.sourceTrackId, "text-en");
  assert.equal(pending.targetTrackId, "text-fr-cc");
  assert.equal(pending.audioTrackId, "audio-en");

  const resumed = contentHarness({
    pathname: "/watch/200",
    sessionValues: harness.sessionValues
  });
  await resumed.settle();
  resumed.ready();
  resumed.state({ videoId: "200" });
  assert.equal(resumed.posted.at(-1).action, "setSourceTrack");
  assert.equal(resumed.posted.at(-1).trackId, "text-en");
});

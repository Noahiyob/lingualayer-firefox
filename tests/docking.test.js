import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/docking.js", "utf8"), context);
const docking = context.LLDocking;

function fakeStyle() {
  const properties = new Map();
  return {
    setProperty: (key, value) => properties.set(key, value),
    removeProperty: (key) => properties.delete(key),
    getPropertyValue: (key) => properties.get(key) || "",
    entries: () => [...properties.entries()]
  };
}

function fakeRoot() {
  const classes = new Set();
  return {
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value)
    },
    style: fakeStyle()
  };
}

function fakeNode(name, rect = { left: 0, top: 0, width: 0, height: 0 }) {
  const attributes = new Set();
  const selectors = new Map();
  return {
    name,
    style: fakeStyle(),
    setAttribute: (key) => attributes.add(key),
    removeAttribute: (key) => attributes.delete(key),
    hasAttribute: (key) => attributes.has(key),
    querySelector: (selector) => selectors.get(selector) || null,
    getBoundingClientRect: () => ({
      ...rect,
      bottom: rect.top + rect.height
    }),
    selectors
  };
}

function fakeWatchDom({ width = 1424, theater = false } = {}) {
  const nodes = {
    watch: fakeNode("watch", { left: 0, top: 56, width, height: 900 }),
    columns: fakeNode("columns"),
    primary: fakeNode("primary"),
    secondary: fakeNode("secondary"),
    player: fakeNode("movie-player", {
      left: 0,
      top: 56,
      width: Math.min(width, 1000),
      height: Math.round(Math.min(width, 1000) * 9 / 16)
    }),
    header: fakeNode("header", { left: 0, top: 0, width, height: 56 })
  };
  if (theater) {
    nodes.watch.setAttribute("theater");
  }
  nodes.watch.selectors.set("#columns", nodes.columns);
  nodes.watch.selectors.set("#primary", nodes.primary);
  nodes.watch.selectors.set("#secondary", nodes.secondary);
  nodes.watch.selectors.set("#movie_player", nodes.player);
  const all = Object.values(nodes);
  const document = {
    querySelector(selector) {
      if (selector === "ytd-watch-flexy") {
        return nodes.watch;
      }
      if (selector === "#movie_player") {
        return nodes.player;
      }
      if (selector === "ytd-masthead, #masthead-container") {
        return nodes.header;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-lingualayer-layout]") {
        return all.filter((node) => node.hasAttribute?.("data-lingualayer-layout"));
      }
      return [];
    }
  };
  const events = [];
  const window = {
    innerWidth: width,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    dispatchEvent: (event) => events.push(event.type)
  };
  return { document, window, nodes, events };
}

test("docking starts at measured 700px and narrower pages use an overlay", () => {
  const narrow = docking.layoutState({
    open: true,
    watch: true,
    fullscreen: false,
    viewportWidth: 1200,
    measuredWatchWidth: 699
  });
  assert.equal(narrow.mode, "overlay");
  assert.equal(narrow.active, false);
  assert.equal(narrow.playerWidth, 699);

  const threshold = docking.layoutState({
    open: true,
    watch: true,
    fullscreen: false,
    viewportWidth: 1200,
    measuredWatchWidth: 700
  });
  assert.equal(threshold.mode, "docked");
  assert.equal(threshold.panelWidth, 320);
  assert.equal(threshold.playerWidth, 380);
});

test("observed 1218px and 1370px widths reserve a bounded panel and all remaining space", () => {
  for (const width of [1218, 1370]) {
    const result = docking.layoutState({
      open: true,
      watch: true,
      fullscreen: false,
      measuredWatchWidth: width
    });
    assert.ok(result.panelWidth >= 320 && result.panelWidth <= 430);
    assert.equal(result.playerWidth + result.panelWidth, width);
    assert.equal(result.playerHeight, Math.round(result.playerWidth * 9 / 16));
  }
});

test("large viewports cap the panel at 430px", () => {
  const result = docking.layoutState({
    open: true,
    watch: true,
    fullscreen: false,
    measuredWatchWidth: 2200
  });
  assert.equal(result.panelWidth, 430);
  assert.equal(result.playerWidth, 1770);
});

test("one root class and width variable are exactly reversible", () => {
  const root = fakeRoot();
  docking.apply(root, {
    open: true,
    watch: true,
    fullscreen: false,
    measuredWatchWidth: 1424
  });
  assert.equal(root.classList.contains(docking.CLASS_NAME), true);
  assert.equal(root.style.getPropertyValue(docking.WIDTH_PROPERTY), "427px");
  docking.apply(root, {
    open: false,
    watch: true,
    fullscreen: false,
    measuredWatchWidth: 1424
  });
  assert.equal(root.classList.contains(docking.CLASS_NAME), false);
  assert.equal(root.style.getPropertyValue(docking.WIDTH_PROPERTY), "");
});

test("repeated open and close does not accumulate root or player inline styles", () => {
  const root = fakeRoot();
  const dom = fakeWatchDom();
  for (let index = 0; index < 8; index += 1) {
    docking.apply(root, {
      open: true,
      watch: true,
      fullscreen: false,
      measuredWatchWidth: 1424
    });
    docking.applyYouTubeLayout(dom.document, dom.window, {
      open: true,
      watch: true,
      fullscreen: false,
      measuredWatchWidth: 1424
    });
    docking.apply(root, {
      open: false,
      watch: true,
      fullscreen: false,
      measuredWatchWidth: 1424
    });
  }
  assert.equal(root.classList.contains(docking.CLASS_NAME), false);
  assert.equal(root.style.entries().length, 0);
  assert.equal(dom.nodes.player.style.entries().length, 0);
  assert.equal(dom.nodes.primary.style.entries().length, 0);
});

test("normal and theater measurement use actual watch/player/header geometry", () => {
  for (const theater of [false, true]) {
    const dom = fakeWatchDom({ width: 1370, theater });
    const result = docking.applyYouTubeLayout(dom.document, dom.window, {
      open: true,
      watch: true,
      fullscreen: false,
      measuredWatchWidth: 1370
    });
    assert.equal(result.theater, theater);
    assert.equal(result.measuredWatchWidth, 1370);
    assert.equal(result.measuredPlayerWidth, 1000);
    assert.equal(result.measuredPlayerHeight, 563);
    assert.equal(result.headerHeight, 56);
    assert.equal(result.playerWidth, 959);
    assert.equal(result.playerHeight, 539);
    assert.deepEqual(dom.events, ["resize"]);
  }
});

test("fullscreen and SPA-away reserve no panel space", () => {
  for (const state of [
    { open: true, watch: true, fullscreen: true },
    { open: true, watch: false, fullscreen: false }
  ]) {
    const result = docking.layoutState({
      ...state,
      measuredWatchWidth: 1424
    });
    assert.equal(result.active, false);
    assert.equal(result.panelWidth, 0);
    assert.equal(result.playerWidth, 1424);
  }
});

test("player rectangle and panel follow use local geometry and local scrolling", () => {
  const dom = fakeWatchDom({ width: 1218 });
  assert.deepEqual(JSON.parse(JSON.stringify(docking.playerRect(dom.document))), {
    left: 0,
    top: 56,
    width: 1000,
    height: 563
  });
  const page = { scrollY: 640 };
  const panel = { scrollTop: 0, clientHeight: 300 };
  docking.keepVisible(panel, { offsetTop: 500, offsetHeight: 50 });
  assert.equal(panel.scrollTop, 250);
  assert.equal(page.scrollY, 640);
});

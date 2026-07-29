import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/docking.js", "utf8"), context);
const docking = context.LLDocking;

function fakeRoot() {
  const classes = new Set();
  const properties = new Map();
  return {
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value)
    },
    style: {
      setProperty: (key, value) => properties.set(key, value),
      removeProperty: (key) => properties.delete(key),
      getPropertyValue: (key) => properties.get(key) || ""
    }
  };
}

function fakeStyle() {
  const properties = new Map();
  return {
    setProperty: (key, value) => properties.set(key, value),
    removeProperty: (key) => properties.delete(key),
    getPropertyValue: (key) => properties.get(key) || ""
  };
}

function fakeNode(name) {
  const attributes = new Map();
  const selectors = new Map();
  return {
    name,
    style: fakeStyle(),
    selectors,
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: (key) => attributes.delete(key),
    hasAttribute: (key) => attributes.has(key),
    querySelector: (selector) => selectors.get(selector) || null
  };
}

function fakeWatchDom({ theater = false } = {}) {
  const nodes = {
    watch: fakeNode("watch"),
    columns: fakeNode("columns"),
    primary: fakeNode("primary"),
    secondary: fakeNode("secondary"),
    playerRoot: fakeNode("player-root"),
    normalContainer: fakeNode("normal-container"),
    theaterContainer: fakeNode("theater-container"),
    inner: fakeNode("inner"),
    ytdPlayer: fakeNode("ytd-player"),
    api: fakeNode("api"),
    player: fakeNode("movie-player")
  };
  if (theater) {
    nodes.watch.setAttribute("theater", "");
  }
  nodes.player.getBoundingClientRect = () => ({
    left: 0, top: 48, width: 994, height: 559
  });
  const watchSelectors = new Map([
    ["#columns", nodes.columns],
    ["#primary", nodes.primary],
    ["#secondary", nodes.secondary],
    ["#player", nodes.playerRoot],
    ["#player-container", nodes.normalContainer],
    ["#player-theater-container", nodes.theaterContainer],
    ["#player-container-inner", nodes.inner],
    ["ytd-player", nodes.ytdPlayer],
    ["#player-api", nodes.api],
    ["#movie_player", nodes.player]
  ]);
  nodes.watch.querySelector = (selector) => watchSelectors.get(selector) || null;
  const all = Object.values(nodes);
  const document = {
    querySelector(selector) {
      if (selector === "ytd-watch-flexy") {
        return nodes.watch;
      }
      if (selector === "#movie_player") {
        return nodes.player;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-lingualayer-layout]") {
        return all.filter((node) => node.hasAttribute("data-lingualayer-layout"));
      }
      return [];
    }
  };
  const events = [];
  const window = {
    innerWidth: 1424,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    dispatchEvent: (event) => events.push(event.type)
  };
  return { document, window, nodes, events };
}

test("open reserves width and close exactly restores native root state", () => {
  const root = fakeRoot();
  docking.apply(root, {
    open: true, watch: true, fullscreen: false, theater: false,
    viewportWidth: 1424,
    width: docking.PANEL_WIDTH
  });
  assert.equal(root.classList.contains(docking.CLASS_NAME), true);
  assert.equal(root.style.getPropertyValue(docking.WIDTH_PROPERTY),
    "clamp(360px, 30vw, 430px)");
  docking.apply(root, {
    open: false, watch: true, fullscreen: false, viewportWidth: 1424, width: ""
  });
  assert.equal(root.classList.contains(docking.CLASS_NAME), false);
  assert.equal(root.style.getPropertyValue(docking.WIDTH_PROPERTY), "");
});

test("repeated open/close never accumulates layout state", () => {
  const root = fakeRoot();
  for (let index = 0; index < 8; index += 1) {
    docking.apply(root, {
      open: true, watch: true, fullscreen: false, theater: index % 2 === 0,
      viewportWidth: 1424,
      width: docking.PANEL_WIDTH
    });
    docking.apply(root, {
      open: false, watch: true, fullscreen: false, viewportWidth: 1424, width: ""
    });
  }
  assert.equal(root.classList.contains(docking.CLASS_NAME), false);
  assert.equal(root.style.getPropertyValue(docking.WIDTH_PROPERTY), "");
});

test("theater remains docked, fullscreen and SPA-away remove reservation", () => {
  const root = fakeRoot();
  assert.equal(docking.apply(root, {
    open: true, watch: true, fullscreen: false, theater: true,
    viewportWidth: 1424, width: "430px"
  }), true);
  assert.equal(docking.apply(root, {
    open: true, watch: true, fullscreen: true, theater: true,
    viewportWidth: 1424, width: "430px"
  }), false);
  assert.equal(docking.apply(root, {
    open: true, watch: false, fullscreen: false, theater: false,
    viewportWidth: 1424, width: "430px"
  }), false);
  assert.equal(docking.apply(root, {
    open: true, watch: true, fullscreen: false, theater: false,
    viewportWidth: 1424, width: "430px"
  }), true);
});

test("panel width is clamped and player uses remaining width with 16:9 height", () => {
  const dom = fakeWatchDom();
  const result = docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: false, viewportWidth: 1424
  });
  assert.equal(result.panelWidth, 427);
  assert.equal(result.playerWidth, 997);
  assert.equal(result.playerHeight, 561);
  assert.equal(dom.nodes.columns.style.getPropertyValue("width"), "997px");
  assert.equal(dom.nodes.player.style.getPropertyValue("height"), "561px");
  assert.equal(dom.nodes.playerRoot.style.getPropertyValue("height"), "561px");
  assert.equal(dom.nodes.playerRoot.style.getPropertyValue("transform"), "none");
  assert.deepEqual(dom.events, ["resize"]);
});

test("large viewports never give the panel more than 430px", () => {
  const dom = fakeWatchDom();
  dom.window.innerWidth = 2200;
  const result = docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: false, viewportWidth: 2200
  });
  assert.equal(result.panelWidth, 430);
  assert.equal(result.playerWidth, 1770);
  assert.equal(dom.nodes.player.style.getPropertyValue("height"), "996px");
});

test("small viewport keeps native player layout for bottom-sheet panel", () => {
  const dom = fakeWatchDom();
  dom.window.innerWidth = 860;
  const result = docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: false, viewportWidth: 860
  });
  assert.equal(result.active, false);
  assert.equal(result.small, true);
  assert.equal(dom.nodes.player.style.getPropertyValue("width"), "");
});

test("closing and fullscreen remove every managed player style", () => {
  const dom = fakeWatchDom();
  docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: false, viewportWidth: 1424
  });
  assert.equal(dom.nodes.player.style.getPropertyValue("width"), "997px");
  docking.applyYouTubeLayout(dom.document, dom.window, {
    open: false, watch: true, fullscreen: false, viewportWidth: 1424
  });
  assert.equal(dom.nodes.player.style.getPropertyValue("width"), "");
  assert.equal(dom.nodes.player.style.getPropertyValue("height"), "");
  docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: false, viewportWidth: 1424
  });
  docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: true, viewportWidth: 1424
  });
  assert.equal(dom.nodes.player.style.getPropertyValue("width"), "");
});

test("repeated open and close keeps the same dimensions without accumulation", () => {
  const dom = fakeWatchDom();
  for (let index = 0; index < 5; index += 1) {
    const result = docking.applyYouTubeLayout(dom.document, dom.window, {
      open: true, watch: true, fullscreen: false, viewportWidth: 1424
    });
    assert.equal(result.playerWidth, 997);
    assert.equal(dom.nodes.player.style.getPropertyValue("height"), "561px");
    docking.applyYouTubeLayout(dom.document, dom.window, {
      open: false, watch: true, fullscreen: false, viewportWidth: 1424
    });
    assert.equal(dom.nodes.player.style.getPropertyValue("height"), "");
  }
});

test("theater mode sizes the theater player container, not a stale outer height", () => {
  const dom = fakeWatchDom({ theater: true });
  const result = docking.applyYouTubeLayout(dom.document, dom.window, {
    open: true, watch: true, fullscreen: false, viewportWidth: 1424
  });
  assert.equal(result.theater, true);
  assert.equal(dom.nodes.theaterContainer.style.getPropertyValue("width"), "997px");
  assert.equal(dom.nodes.theaterContainer.style.getPropertyValue("height"), "561px");
  assert.equal(dom.nodes.player.style.getPropertyValue("height"), "561px");
});

test("overlay positioning reads the active player rectangle", () => {
  const dom = fakeWatchDom();
  assert.deepEqual(JSON.parse(JSON.stringify(docking.playerRect(dom.document))), {
    left: 0, top: 48, width: 994, height: 559
  });
});

test("panel follow changes only panel scroll, never page scroll", () => {
  const page = { scrollTop: 640 };
  const panel = { scrollTop: 0, clientHeight: 300 };
  docking.keepVisible(panel, { offsetTop: 500, offsetHeight: 50 });
  assert.equal(panel.scrollTop, 250);
  assert.equal(page.scrollTop, 640);
});

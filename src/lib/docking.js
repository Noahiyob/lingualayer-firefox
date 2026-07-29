(function (scope) {
  "use strict";

  const CLASS_NAME = "lingualayer-panel-open";
  const WIDTH_PROPERTY = "--lingualayer-panel-width";
  const PANEL_WIDTH = "clamp(360px, 30vw, 430px)";
  const SMALL_VIEWPORT = 900;
  const MANAGED_ATTRIBUTE = "data-lingualayer-layout";
  const MANAGED_PROPERTIES = [
    "width",
    "max-width",
    "min-width",
    "height",
    "min-height",
    "max-height",
    "margin-right",
    "padding-right",
    "transform",
    "--ytd-watch-flexy-width-ratio"
  ];

  function clamp(min, value, max) {
    return Math.max(min, Math.min(value, max));
  }

  function panelPixels(viewportWidth) {
    return Math.round(clamp(360, viewportWidth * 0.3, 430));
  }

  function isSmallViewport(viewportWidth) {
    return viewportWidth <= SMALL_VIEWPORT ||
      viewportWidth - panelPixels(viewportWidth) < 640;
  }

  function activeState(state) {
    const viewportWidth = Number(state.viewportWidth) || 0;
    return Boolean(state.open && state.watch && !state.fullscreen &&
      !isSmallViewport(viewportWidth));
  }

  function setManaged(node, property, value) {
    if (!node?.style) {
      return;
    }
    node.setAttribute(MANAGED_ATTRIBUTE, "true");
    node.style.setProperty(property, value, "important");
  }

  function cleanupLayout(documentRef) {
    documentRef?.querySelectorAll?.(`[${MANAGED_ATTRIBUTE}]`).forEach((node) => {
      for (const property of MANAGED_PROPERTIES) {
        node.style.removeProperty(property);
      }
      node.removeAttribute(MANAGED_ATTRIBUTE);
    });
  }

  function dispatchResize(windowRef) {
    if (!windowRef?.dispatchEvent || !windowRef.Event) {
      return;
    }
    windowRef.dispatchEvent(new windowRef.Event("resize"));
  }

  function apply(root, state) {
    const active = activeState(state);
    if (active) {
      root.classList.add(CLASS_NAME);
      root.style.setProperty(WIDTH_PROPERTY, state.width || PANEL_WIDTH);
    } else {
      root.classList.remove(CLASS_NAME);
      root.style.removeProperty(WIDTH_PROPERTY);
    }
    return active;
  }

  function playerHeight(width) {
    return Math.round((Math.max(0, width) * 9) / 16);
  }

  function findWatchParts(documentRef) {
    const watch = documentRef?.querySelector?.("ytd-watch-flexy") || null;
    const theater = Boolean(watch?.hasAttribute?.("theater"));
    const columns = watch?.querySelector?.("#columns") ||
      documentRef?.querySelector?.("ytd-watch-flexy #columns") || null;
    const primary = watch?.querySelector?.("#primary") ||
      documentRef?.querySelector?.("ytd-watch-flexy #primary") || null;
    const secondary = watch?.querySelector?.("#secondary") ||
      documentRef?.querySelector?.("ytd-watch-flexy #secondary") || null;
    const player = watch?.querySelector?.("#movie_player") ||
      documentRef?.querySelector?.("#movie_player") || null;
    const playerRoot = watch?.querySelector?.("#player") ||
      documentRef?.querySelector?.("ytd-watch-flexy #player") || null;
    const theaterContainer = watch?.querySelector?.("#player-theater-container") ||
      documentRef?.querySelector?.("ytd-watch-flexy #player-theater-container") || null;
    const normalContainer = watch?.querySelector?.("#player-container") ||
      documentRef?.querySelector?.("ytd-watch-flexy #player-container") || null;
    const inner = watch?.querySelector?.("#player-container-inner") ||
      documentRef?.querySelector?.("ytd-watch-flexy #player-container-inner") || null;
    const ytdPlayer = watch?.querySelector?.("ytd-player") ||
      documentRef?.querySelector?.("ytd-watch-flexy ytd-player") || null;
    const api = watch?.querySelector?.("#player-api") ||
      documentRef?.querySelector?.("ytd-watch-flexy #player-api") || null;
    return {
      watch,
      theater,
      columns,
      primary,
      secondary,
      player,
      playerRoot,
      playerContainer: theater ? theaterContainer : normalContainer,
      normalContainer,
      theaterContainer,
      inner,
      ytdPlayer,
      api
    };
  }

  function applyYouTubeLayout(documentRef, windowRef, state) {
    cleanupLayout(documentRef);
    const viewportWidth = Number(state.viewportWidth || windowRef?.innerWidth) || 0;
    const active = activeState({ ...state, viewportWidth });
    if (!active) {
      dispatchResize(windowRef);
      return {
        active: false,
        panelWidth: 0,
        playerWidth: viewportWidth,
        playerHeight: playerHeight(viewportWidth),
        small: isSmallViewport(viewportWidth)
      };
    }
    const parts = findWatchParts(documentRef);
    if (!parts.watch) {
      dispatchResize(windowRef);
      return {
        active: false,
        panelWidth: 0,
        playerWidth: viewportWidth,
        playerHeight: playerHeight(viewportWidth),
        small: false
      };
    }
    const panelWidth = panelPixels(viewportWidth);
    const availableWidth = Math.max(0, viewportWidth - panelWidth);
    const height = playerHeight(availableWidth);
    setManaged(parts.watch, "--ytd-watch-flexy-width-ratio", "1");
    setManaged(parts.watch, "padding-right", `${panelWidth}px`);
    if (parts.columns) {
      setManaged(parts.columns, "width", `${availableWidth}px`);
      setManaged(parts.columns, "max-width", `${availableWidth}px`);
    }
    if (parts.primary) {
      setManaged(parts.primary, "width", `${availableWidth}px`);
      setManaged(parts.primary, "max-width", `${availableWidth}px`);
    }
    if (parts.secondary) {
      setManaged(parts.secondary, "width", "0px");
      setManaged(parts.secondary, "max-width", "0px");
    }
    for (const node of [
      parts.playerRoot,
      parts.playerContainer,
      parts.normalContainer,
      parts.theaterContainer,
      parts.inner,
      parts.ytdPlayer,
      parts.api,
      parts.player
    ]) {
      if (!node) {
        continue;
      }
      setManaged(node, "width", `${availableWidth}px`);
      setManaged(node, "max-width", `${availableWidth}px`);
      setManaged(node, "height", `${height}px`);
      setManaged(node, "min-height", `${height}px`);
      setManaged(node, "max-height", `${height}px`);
      setManaged(node, "transform", "none");
    }
    dispatchResize(windowRef);
    return {
      active: true,
      panelWidth,
      playerWidth: availableWidth,
      playerHeight: height,
      small: false,
      theater: parts.theater
    };
  }

  function playerRect(documentRef) {
    const player = documentRef?.querySelector?.("#movie_player");
    if (!player?.getBoundingClientRect) {
      return null;
    }
    const rect = player.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return null;
    }
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
  }

  function keepVisible(container, item) {
    if (!container || !item) {
      return;
    }
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < container.scrollTop) {
      container.scrollTop = top;
    } else if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight;
    }
  }

  scope.LLDocking = {
    CLASS_NAME,
    WIDTH_PROPERTY,
    PANEL_WIDTH,
    SMALL_VIEWPORT,
    apply,
    activeState,
    panelPixels,
    playerHeight,
    applyYouTubeLayout,
    cleanupLayout,
    playerRect,
    keepVisible
  };
})(typeof globalThis === "object" ? globalThis : window);

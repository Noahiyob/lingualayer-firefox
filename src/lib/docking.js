(function (scope) {
  "use strict";

  const CLASS_NAME = "lingualayer-panel-open";
  const WIDTH_PROPERTY = "--lingualayer-panel-width";
  const PANEL_WIDTH = "380px";
  const MIN_DOCK_WIDTH = 700;
  const MANAGED_ATTRIBUTE = "data-lingualayer-layout";
  const LEGACY_PROPERTIES = [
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

  function panelPixels(availableWidth, preference = 0) {
    const width = Number(availableWidth) || 0;
    const requested = Number(preference) || width * 0.3;
    return Math.round(clamp(320, requested, 430));
  }

  function playerHeight(width) {
    return Math.round((Math.max(0, width) * 9) / 16);
  }

  function layoutState(state) {
    const measuredWatchWidth = Math.max(
      0,
      Number(state.measuredWatchWidth || state.viewportWidth) || 0
    );
    if (!state.open || !state.watch) {
      return {
        mode: "closed",
        active: false,
        panelWidth: 0,
        playerWidth: measuredWatchWidth,
        playerHeight: playerHeight(measuredWatchWidth)
      };
    }
    if (state.fullscreen) {
      return {
        mode: "fullscreen",
        active: false,
        panelWidth: 0,
        playerWidth: measuredWatchWidth,
        playerHeight: playerHeight(measuredWatchWidth)
      };
    }
    if (measuredWatchWidth < MIN_DOCK_WIDTH) {
      return {
        mode: "overlay",
        active: false,
        panelWidth: measuredWatchWidth,
        playerWidth: measuredWatchWidth,
        playerHeight: playerHeight(measuredWatchWidth)
      };
    }
    const panelWidth = panelPixels(measuredWatchWidth, state.panelPreference);
    const playerWidth = Math.max(0, measuredWatchWidth - panelWidth);
    return {
      mode: "docked",
      active: true,
      panelWidth,
      playerWidth,
      playerHeight: playerHeight(playerWidth)
    };
  }

  function activeState(state) {
    return layoutState(state).active;
  }

  function apply(root, state) {
    const layout = layoutState(state);
    if (layout.active) {
      root.classList.add(CLASS_NAME);
      root.style.setProperty(WIDTH_PROPERTY, `${layout.panelWidth}px`);
    } else {
      root.classList.remove(CLASS_NAME);
      root.style.removeProperty(WIDTH_PROPERTY);
    }
    return layout.active;
  }

  function cleanupLayout(documentRef) {
    documentRef?.querySelectorAll?.(`[${MANAGED_ATTRIBUTE}]`).forEach((node) => {
      for (const property of LEGACY_PROPERTIES) {
        node.style?.removeProperty?.(property);
      }
      node.removeAttribute?.(MANAGED_ATTRIBUTE);
    });
  }

  function dispatchResize(windowRef) {
    if (!windowRef?.dispatchEvent || !windowRef.Event) {
      return;
    }
    windowRef.dispatchEvent(new windowRef.Event("resize"));
  }

  function findWatchParts(documentRef) {
    const watch = documentRef?.querySelector?.("ytd-watch-flexy") || null;
    const player = watch?.querySelector?.("#movie_player") ||
      documentRef?.querySelector?.("#movie_player") || null;
    const columns = watch?.querySelector?.("#columns") || null;
    const primary = watch?.querySelector?.("#primary") || null;
    const secondary = watch?.querySelector?.("#secondary") || null;
    const theater = Boolean(watch?.hasAttribute?.("theater"));
    return { watch, player, columns, primary, secondary, theater };
  }

  function safeRect(node) {
    if (!node?.getBoundingClientRect) {
      return null;
    }
    const rect = node.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) {
      return null;
    }
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(Math.max(0, rect.width)),
      height: Math.round(Math.max(0, rect.height)),
      bottom: Math.round(rect.bottom ?? rect.top + rect.height)
    };
  }

  function measureYouTube(documentRef, windowRef) {
    const parts = findWatchParts(documentRef);
    const watchRect = safeRect(parts.watch);
    const player = safeRect(parts.player);
    const header = safeRect(
      documentRef?.querySelector?.("ytd-masthead, #masthead-container")
    );
    const viewportWidth = Number(windowRef?.innerWidth) || 0;
    return {
      parts,
      viewportWidth,
      watchWidth: watchRect?.width || viewportWidth,
      playerWidth: player?.width || 0,
      playerHeight: player?.height || 0,
      headerHeight: Math.max(0, header?.bottom || header?.height || 56),
      theater: parts.theater
    };
  }

  function applyYouTubeLayout(documentRef, windowRef, state) {
    cleanupLayout(documentRef);
    const measured = measureYouTube(documentRef, windowRef);
    const layout = layoutState({
      ...state,
      viewportWidth: measured.viewportWidth,
      measuredWatchWidth: state.measuredWatchWidth || measured.watchWidth
    });
    dispatchResize(windowRef);
    return {
      ...layout,
      measuredWatchWidth: measured.watchWidth,
      measuredPlayerWidth: measured.playerWidth,
      measuredPlayerHeight: measured.playerHeight,
      headerHeight: measured.headerHeight,
      theater: measured.theater,
      small: layout.mode === "overlay"
    };
  }

  function playerRect(documentRef) {
    const rect = safeRect(documentRef?.querySelector?.("#movie_player"));
    if (!rect || !rect.width || !rect.height) {
      return null;
    }
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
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
    MIN_DOCK_WIDTH,
    apply,
    activeState,
    layoutState,
    panelPixels,
    playerHeight,
    applyYouTubeLayout,
    cleanupLayout,
    findWatchParts,
    measureYouTube,
    playerRect,
    keepVisible
  };
})(typeof globalThis === "object" ? globalThis : window);

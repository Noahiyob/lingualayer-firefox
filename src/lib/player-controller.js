(function (scope) {
  "use strict";

  function nearestCueIndex(cues, timeMs) {
    if (!Array.isArray(cues) || cues.length === 0) {
      return -1;
    }
    const active = cues.findIndex((cue) => timeMs >= cue.startMs && timeMs < cue.endMs);
    if (active >= 0) {
      return active;
    }
    let nearest = 0;
    let distance = Math.abs(cues[0].startMs - timeMs);
    for (let index = 1; index < cues.length; index += 1) {
      const nextDistance = Math.abs(cues[index].startMs - timeMs);
      if (nextDistance < distance) {
        nearest = index;
        distance = nextDistance;
      }
    }
    return nearest;
  }

  function cueIndexForAction(cues, activeIndex, timeMs, action) {
    if (!Array.isArray(cues) || cues.length === 0) {
      return -1;
    }
    const base = activeIndex >= 0 && activeIndex < cues.length ?
      activeIndex : nearestCueIndex(cues, timeMs);
    const offset = action === "previous-cue" ? -1 :
      action === "next-cue" ? 1 : 0;
    return Math.max(0, Math.min(cues.length - 1, base + offset));
  }

  function executeSeek(player, video, seconds) {
    const target = Number(seconds);
    if (!Number.isFinite(target) || target < 0) {
      return { ok: false, method: "", errorCode: "SEEK_INVALID_TARGET" };
    }
    try {
      if (typeof player?.seekTo === "function") {
        player.seekTo(target, true);
        return { ok: true, method: "player-api", errorCode: "" };
      }
    } catch {
      // The HTMLVideoElement fallback remains valid when the page API rejects.
    }
    try {
      if (video && "currentTime" in video) {
        video.currentTime = target;
        return { ok: true, method: "html-video", errorCode: "" };
      }
    } catch {
      return { ok: false, method: "html-video", errorCode: "SEEK_FAILED" };
    }
    return { ok: false, method: "", errorCode: "SEEK_PLAYER_UNAVAILABLE" };
  }

  function handleSeekRequest(message, player, video) {
    const requestId = String(message?.requestId || message?.seekRequestId || "");
    const seekRequestId = String(message?.seekRequestId || requestId);
    const seconds = Number(message?.seconds);
    const result = executeSeek(player, video, seconds);
    return {
      requestId,
      seekRequestId,
      ok: result.ok,
      status: result.ok ? "success" : "failed",
      method: result.method,
      errorCode: result.errorCode,
      targetMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0
    };
  }

  function relativeMediaRect(anchor, media) {
    const anchorRect = anchor?.getBoundingClientRect?.();
    const mediaRect = media?.getBoundingClientRect?.();
    if (!anchorRect || !mediaRect || !mediaRect.width || !mediaRect.height) {
      return null;
    }
    return {
      left: Math.round(mediaRect.left - anchorRect.left),
      top: Math.round(mediaRect.top - anchorRect.top),
      width: Math.round(mediaRect.width),
      height: Math.round(mediaRect.height)
    };
  }

  class PlayerOverlayController {
    constructor(className = "lingualayer-player-anchor") {
      this.className = className;
      this.anchor = null;
      this.host = null;
    }

    mount(anchor, host) {
      if (!anchor || !host) {
        this.unmount();
        return false;
      }
      if (this.anchor !== anchor) {
        this.anchor?.classList?.remove(this.className);
        this.anchor = anchor;
        this.anchor.classList?.add(this.className);
      }
      if (host.parentNode !== anchor) {
        anchor.append(host);
      }
      this.host = host;
      return true;
    }

    unmount() {
      this.anchor?.classList?.remove(this.className);
      this.host?.remove?.();
      this.anchor = null;
      this.host = null;
    }
  }

  class PlayerController {
    constructor(sendSeek) {
      this.sendSeek = sendSeek;
      this.lastRequestId = "";
      this.lastTargetMs = 0;
    }

    async seekToCue(cue, requestId) {
      if (!cue) {
        return { ok: false, errorCode: "NO_CUES" };
      }
      this.lastRequestId = requestId;
      this.lastTargetMs = cue.startMs;
      return this.sendSeek(cue.startMs / 1000, requestId);
    }
  }

  scope.LLPlayerController = {
    PlayerController,
    PlayerOverlayController,
    nearestCueIndex,
    cueIndexForAction,
    executeSeek,
    handleSeekRequest,
    relativeMediaRect
  };
})(typeof globalThis === "object" ? globalThis : window);

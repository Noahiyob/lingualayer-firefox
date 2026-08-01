(function (scope) {
  "use strict";

  const capabilityMethods = Object.freeze({
    translation: "translateCues",
    nlp: "analyzeCues",
    asr: "transcribeAudio",
    dictionary: "lookup",
    tts: "synthesizeSpeech"
  });
  function providerError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function createRegistry() {
    const providers = new Map();

    function register(id, provider) {
      const providerId = String(id || "").trim();
      if (!/^[a-z][a-z0-9._-]{1,63}$/i.test(providerId)) {
        throw providerError("INVALID_PROVIDER_ID", "Ungültige Provider-ID");
      }
      if (!provider || typeof provider !== "object") {
        throw providerError("INVALID_PROVIDER", "Provider fehlt");
      }
      const supported = Object.entries(capabilityMethods)
        .filter(([, method]) => typeof provider[method] === "function")
        .map(([capability]) => capability);
      if (!supported.length) {
        throw providerError(
          "INVALID_PROVIDER",
          "Provider implementiert keine unterstützte Fähigkeit"
        );
      }
      providers.set(providerId, Object.freeze({ provider, supported }));
      return Object.freeze({ id: providerId, capabilities: [...supported] });
    }

    function unregister(id) {
      return providers.delete(String(id || ""));
    }

    function describe() {
      return [...providers].map(([id, entry]) => Object.freeze({
        id,
        capabilities: [...entry.supported]
      }));
    }

    function providerFor(capability, preferredId = "") {
      const method = capabilityMethods[capability];
      if (!method) {
        throw providerError(
          "UNKNOWN_CAPABILITY",
          `Unbekannte Provider-Fähigkeit: ${capability}`
        );
      }
      if (preferredId) {
        const preferred = providers.get(String(preferredId));
        return preferred?.supported.includes(capability) ?
          [String(preferredId), preferred] : null;
      }
      return [...providers].find(([, entry]) =>
        entry.supported.includes(capability)) || null;
    }

    function available(capability, preferredId = "") {
      return Boolean(providerFor(capability, preferredId));
    }

    async function invoke(capability, request, preferredId = "") {
      if (request?.signal?.aborted) {
        throw providerError("PROVIDER_ABORTED", "Provider-Aufruf abgebrochen");
      }
      const selected = providerFor(capability, preferredId);
      if (!selected) {
        throw providerError(
          "PROVIDER_UNAVAILABLE",
          `Kein Provider für ${capability} registriert`
        );
      }
      const [id, entry] = selected;
      const method = capabilityMethods[capability];
      const result = await entry.provider[method](request);
      if (request?.signal?.aborted) {
        throw providerError("PROVIDER_ABORTED", "Provider-Aufruf abgebrochen");
      }
      if (result === undefined) {
        throw providerError(
          "EMPTY_PROVIDER_RESULT",
          `Provider ${id} lieferte kein Ergebnis`
        );
      }
      return { providerId: id, result };
    }

    return Object.freeze({
      available,
      describe,
      invoke,
      register,
      unregister
    });
  }

  const registry = createRegistry();
  const runtimeStatus = {};
  Object.defineProperties(runtimeStatus, {
    configured: {
      enumerable: true,
      get() {
        return registry.describe().length > 0;
      }
    },
    code: {
      enumerable: true,
      get() {
        return registry.describe().length ?
          "PROVIDERS_CONFIGURED" : "PROVIDERS_NOT_CONFIGURED";
      }
    },
    capabilities: {
      enumerable: true,
      get() {
        return Object.freeze([...new Set(registry.describe().flatMap(
          (provider) => provider.capabilities
        ))]);
      }
    }
  });
  Object.freeze(runtimeStatus);
  scope.LLNetflixProviders = Object.freeze({
    capabilityMethods,
    createRegistry,
    registry,
    runtimeStatus
  });
})(typeof globalThis === "object" ? globalThis : window);

(() => {
  "use strict";
  let items = [];
  let filter = "all";

  function download(name, type, content) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function filteredItems() {
    const now = Date.now();
    if (filter === "due") return items.filter((item) => Number(item.review?.dueAt || 0) <= now);
    if (filter === "word" || filter === "phrase") return items.filter((item) => item.type === filter);
    return items;
  }

  function render() {
    document.getElementById("summary").textContent = `${items.length} gespeicherte Elemente`;
    const root = document.getElementById("items");
    root.replaceChildren();

    for (const item of filteredItems().sort((a, b) => b.updatedAt - a.updatedAt)) {
      const article = document.createElement("article");
      article.className = "item";
      const title = document.createElement("h2");
      title.textContent = item.content;
      const translation = document.createElement("div");
      translation.textContent = item.translation || "";
      const context = document.createElement("p");
      context.className = "context";
      context.textContent = item.context || "";
      const meta = document.createElement("p");
      meta.className = "meta";
      meta.textContent = `${item.type} · ${item.language} · ${item.stage} · ${new Date(item.createdAt).toLocaleString()}`;
      const actions = document.createElement("div");
      actions.className = "actions";

      for (const [label, action, grade] of [
        ["Nochmal", "review", 1],
        ["Bekannt", "review", 5],
        ["Anki", "anki", null],
        ["Löschen", "delete", null]
      ]) {
        const button = document.createElement("button");
        button.textContent = label;
        button.addEventListener("click", () => act(action, item, grade));
        actions.append(button);
      }

      article.append(title, translation, context, meta, actions);
      root.append(article);
    }
  }

  async function load() {
    const result = await browser.runtime.sendMessage({ type: "listItems" });
    items = result?.ok ? result.items : [];
    render();
  }

  async function act(action, item, grade) {
    if (action === "review") {
      await browser.runtime.sendMessage({ type: "reviewItem", id: item.id, grade });
    }
    if (action === "delete") {
      await browser.runtime.sendMessage({ type: "deleteItem", id: item.id });
    }
    if (action === "anki") {
      const settings = await browser.runtime.sendMessage({ type: "getSettings" });
      let response = await browser.runtime.sendMessage({
        type: "ankiAdd",
        item,
        deckName: settings.ankiDeck
      });
      if (response?.error === "anki-permission-required") {
        const granted = await browser.permissions.request({
          origins: ["http://127.0.0.1:8765/*"]
        });
        if (granted) {
          response = await browser.runtime.sendMessage({
            type: "ankiAdd",
            item,
            deckName: settings.ankiDeck
          });
        }
      }
      if (!response?.ok) alert(response?.error || "Anki error");
    }
    await load();
  }

  document.querySelectorAll("[data-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      filter = button.dataset.filter;
      document.querySelectorAll("[data-filter]").forEach((candidate) =>
        candidate.classList.toggle("active", candidate === button)
      );
      render();
    });
  });

  document.getElementById("exportJson").addEventListener("click", async () => {
    const result = await browser.runtime.sendMessage({ type: "exportLibrary" });
    if (result?.ok) {
      download("lingualayer-backup.json", "application/json", JSON.stringify(result.backup, null, 2));
    }
  });

  document.getElementById("exportCsv").addEventListener("click", () => {
    const table = [
      ["type", "content", "translation", "context", "language", "created_at"],
      ...items.map((item) => [
        item.type,
        item.content,
        item.translation,
        item.context,
        item.language,
        new Date(item.createdAt).toISOString()
      ])
    ];
    const csv = table.map((row) => row.map(LinguaLayerCore.safeCsvCell).join(",")).join("\r\n");
    download("lingualayer-library.csv", "text/csv", csv);
  });

  document.getElementById("importJson").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || file.size > 10 * 1024 * 1024) return;
    let backup;
    try {
      backup = JSON.parse(await file.text());
    } catch {
      alert("Ungültiges JSON");
      return;
    }
    const result = await browser.runtime.sendMessage({ type: "importLibrary", backup });
    if (!result?.ok) alert(result?.error || "Import fehlgeschlagen");
    await load();
  });

  load();
})();

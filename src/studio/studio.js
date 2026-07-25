let settings = { ...LINGUALAYER_DEFAULTS };
let vocabulary = [];
let phrases = [];
let sessions = [];
let reviewQueue = [];
let reviewIndex = 0;
let textSentences = [];
let textIndex = 0;
let currentTextTranslation = "";
let chatHistory = [];

init().catch(console.error);

async function init() {
  const saved = await browser.storage.local.get(["settings", "vocabulary", "phrases", "sessions", "pendingText", "aiChatHistory"]);
  settings = { ...LINGUALAYER_DEFAULTS, ...(saved.settings || {}) };
  vocabulary = normalizeItems(saved.vocabulary || [], "word");
  phrases = normalizeItems(saved.phrases || [], "phrase");
  sessions = Array.isArray(saved.sessions) ? saved.sessions : [];
  chatHistory = Array.isArray(saved.aiChatHistory) ? saved.aiChatHistory : [];
  wireNavigation();
  wireActions();
  buildReviewQueue();
  renderEverything();
  if (saved.pendingText) {
    document.getElementById("textInput").value = saved.pendingText;
    await browser.storage.local.remove("pendingText");
    loadText();
    switchView("text");
  } else if (location.hash === "#text") switchView("text");
}

function normalizeItems(items, kind) {
  return items.map((item) => ({
    ...item,
    kind,
    stage: Number(item.stage || 0),
    review: item.review || { dueAt: item.savedAt || new Date().toISOString(), intervalDays: 0, ease: 2.5, reps: 0, lapses: 0 }
  }));
}

function wireNavigation() {
  document.querySelectorAll("#mainNav [data-view]").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
  document.getElementById("openOptions").addEventListener("click", () => browser.runtime.openOptionsPage());
}

function switchView(view) {
  document.querySelectorAll("#mainNav [data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  document.querySelectorAll("[data-view-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.viewPanel === view));
  location.hash = view;
}

function wireActions() {
  document.getElementById("revealAnswer").addEventListener("click", revealReviewAnswer);
  document.getElementById("speakReview").addEventListener("click", () => speak(reviewQueue[reviewIndex]?.front || "", reviewQueue[reviewIndex]?.sourceLang));
  document.querySelectorAll("[data-grade]").forEach((button) => button.addEventListener("click", () => gradeReview(button.dataset.grade)));
  document.getElementById("wordSearch").addEventListener("input", renderVocabulary);
  document.getElementById("stageFilter").addEventListener("change", renderVocabulary);
  document.getElementById("phraseSearch").addEventListener("input", renderPhrases);
  document.getElementById("exportVocabularyCsv").addEventListener("click", () => exportItems(vocabulary, "vocabulary", "csv"));
  document.getElementById("exportVocabularyJson").addEventListener("click", () => exportItems(vocabulary, "vocabulary", "json"));
  document.getElementById("exportPhrasesCsv").addEventListener("click", () => exportItems(phrases, "phrases", "csv"));
  document.getElementById("exportPhrasesJson").addEventListener("click", () => exportItems(phrases, "phrases", "json"));
  document.getElementById("ankiAllWords").addEventListener("click", sendAllWordsToAnki);
  document.getElementById("importVocabulary").addEventListener("change", importVocabulary);
  document.getElementById("loadText").addEventListener("click", loadText);
  document.getElementById("clearText").addEventListener("click", clearText);
  document.getElementById("previousSentence").addEventListener("click", () => moveText(-1));
  document.getElementById("nextSentence").addEventListener("click", () => moveText(1));
  document.getElementById("speakSentence").addEventListener("click", () => speak(textSentences[textIndex] || "", settings.targetLanguage));
  document.getElementById("saveTextPhrase").addEventListener("click", saveTextPhrase);
  document.getElementById("aiSentence").addEventListener("click", explainTextSentence);
  document.getElementById("readerSentence").addEventListener("click", onReaderWordClick);
  document.getElementById("chatForm").addEventListener("submit", sendChatMessage);
  document.getElementById("clearChat").addEventListener("click", clearChat);
}

function renderEverything() {
  renderReview(); renderVocabulary(); renderPhrases(); renderChat(); renderAnalytics(); updateDueBadge();
}

function buildReviewQueue() {
  const now = Date.now();
  reviewQueue = [...vocabulary.map(toReviewCard), ...phrases.map(toReviewCard)]
    .filter((card) => new Date(card.item.review?.dueAt || 0).getTime() <= now)
    .sort((a, b) => new Date(a.item.review.dueAt) - new Date(b.item.review.dueAt));
  reviewIndex = 0;
}

function toReviewCard(item) {
  return item.kind === "phrase"
    ? { item, kind: "Satz", front: item.phrase, back: item.translation, context: item.videoTitle || "", sentenceTranslation: "", sourceLang: item.sourceLang }
    : { item, kind: "Wort", front: item.word, back: item.translation, context: item.sentence || "", sentenceTranslation: item.sentenceTranslation || "", sourceLang: item.sourceLang };
}

function renderReview() {
  const card = reviewQueue[reviewIndex];
  document.getElementById("reviewEmpty").hidden = Boolean(card);
  document.getElementById("reviewContent").hidden = !card;
  document.getElementById("reviewProgress").textContent = card ? `${reviewIndex + 1} / ${reviewQueue.length}` : "0 fällig";
  if (!card) return;
  document.getElementById("reviewKind").textContent = `${card.kind} · Stufe ${card.item.stage || 0}`;
  document.getElementById("reviewFront").textContent = card.front;
  document.getElementById("reviewContext").textContent = card.context;
  document.getElementById("reviewBack").textContent = card.back || "Keine Übersetzung gespeichert";
  document.getElementById("reviewSentenceTranslation").textContent = card.sentenceTranslation;
  document.getElementById("reviewAnswer").hidden = true;
  document.getElementById("gradeButtons").hidden = true;
  document.getElementById("revealAnswer").hidden = false;
}

function revealReviewAnswer() {
  document.getElementById("reviewAnswer").hidden = false;
  document.getElementById("gradeButtons").hidden = false;
  document.getElementById("revealAnswer").hidden = true;
}

async function gradeReview(grade) {
  const card = reviewQueue[reviewIndex]; if (!card) return;
  const review = { ...card.item.review };
  const now = new Date();
  let interval = Number(review.intervalDays || 0);
  let ease = Number(review.ease || 2.5);
  let reps = Number(review.reps || 0);
  let stage = Number(card.item.stage || 0);
  if (grade === "again") { interval = 10 / 1440; ease = Math.max(1.3, ease - .2); review.lapses = Number(review.lapses || 0) + 1; reps = 0; stage = Math.max(0, stage - 1); }
  if (grade === "hard") { interval = Math.max(1, interval ? interval * 1.2 : 1); ease = Math.max(1.3, ease - .15); reps += 1; }
  if (grade === "good") { interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(3, interval * ease); reps += 1; stage = Math.min(5, stage + 1); }
  if (grade === "easy") { interval = reps === 0 ? 4 : Math.max(6, interval * ease * 1.35); ease += .12; reps += 1; stage = Math.min(5, stage + 2); }
  const due = new Date(now.getTime() + interval * 86400000);
  card.item.review = { ...review, intervalDays: interval, ease, reps, dueAt: due.toISOString(), lastReviewedAt: now.toISOString() };
  card.item.stage = stage;
  await persistItem(card.item);
  reviewIndex += 1;
  if (reviewIndex >= reviewQueue.length) buildReviewQueue();
  renderEverything();
}

async function persistItem(item) {
  if (item.kind === "phrase") {
    phrases = phrases.map((entry) => entry.key === item.key ? item : entry);
    await browser.storage.local.set({ phrases });
  } else {
    vocabulary = vocabulary.map((entry) => entry.key === item.key ? item : entry);
    await browser.storage.local.set({ vocabulary });
  }
}

function renderVocabulary() {
  const query = normalize(document.getElementById("wordSearch").value);
  const stage = document.getElementById("stageFilter").value;
  const list = document.getElementById("vocabularyList"); list.replaceChildren();
  const filtered = vocabulary.filter((item) => (!query || normalize(`${item.word} ${item.translation} ${item.sentence}`).includes(query)) && (stage === "all" || String(item.stage || 0) === stage));
  if (!filtered.length) return list.append(emptyList("Keine passenden Wörter."));
  const fragment = document.createDocumentFragment();
  for (const item of filtered) fragment.append(createWordRow(item));
  list.append(fragment);
}

function createWordRow(item) {
  const row = document.createElement("div"); row.className = "data-row";
  const main = document.createElement("div");
  main.className = "data-main";

  const wordLabel = document.createElement("strong");
  wordLabel.textContent = item.word || "";

  const transliterationLabel = document.createElement("span");
  transliterationLabel.textContent = item.transliteration || "";

  main.append(wordLabel, transliterationLabel);
  const translation = document.createElement("div"); translation.textContent = item.translation || "–";
  const context = document.createElement("div"); context.className = "data-context"; context.textContent = item.sentence || item.videoTitle || "";
  const controls = document.createElement("div"); controls.className = "data-actions";
  const select = document.createElement("select"); for (let i=0;i<=5;i++){const option=document.createElement("option");option.value=String(i);option.textContent=i===0?"Neu":`Stufe ${i}`;select.append(option);} select.value=String(item.stage||0); select.addEventListener("change", async()=>{item.stage=Number(select.value);await persistItem(item);buildReviewQueue();updateDueBadge();});
  const speakButton = actionButton("🔊", () => speak(item.word, item.sourceLang), "Vorlesen");
  const ankiButton = actionButton("Anki", () => sendToAnki(item), "An Anki senden");
  const deleteButton = actionButton("×", () => deleteItem(item), "Löschen", "danger");
  controls.append(select, speakButton, ankiButton, deleteButton); row.append(main, translation, context, controls); return row;
}

function renderPhrases() {
  const query = normalize(document.getElementById("phraseSearch").value);
  const list = document.getElementById("phraseList"); list.replaceChildren();
  const filtered = phrases.filter((item) => !query || normalize(`${item.phrase} ${item.translation} ${item.videoTitle}`).includes(query));
  if (!filtered.length) return list.append(emptyList("Keine passenden Sätze."));
  for (const item of filtered) {
    const row = document.createElement("div"); row.className = "data-row";
    const main = document.createElement("div");
    main.className = "data-main";

    const phraseLabel = document.createElement("strong");
    phraseLabel.textContent = item.phrase || "";

    const sourceLabel = document.createElement("span");
    sourceLabel.textContent = item.videoTitle || item.platform || "";

    main.append(phraseLabel, sourceLabel);
    const translation = document.createElement("div"); translation.textContent = item.translation || "–";
    const context = document.createElement("div"); context.className = "data-context"; context.textContent = item.videoUrl ? `${formatTime(item.videoTime)} · ${item.videoUrl}` : "Textmodus";
    const controls = document.createElement("div"); controls.className = "data-actions";
    controls.append(actionButton("🔊",()=>speak(item.phrase,item.sourceLang),"Vorlesen"), actionButton("Anki",()=>sendToAnki(item),"Anki"), actionButton("×",()=>deleteItem(item),"Löschen","danger"));
    row.append(main,translation,context,controls); list.append(row);
  }
}

async function deleteItem(item) {
  if (item.kind === "phrase") { phrases = phrases.filter((entry)=>entry.key!==item.key); await browser.storage.local.set({phrases}); }
  else { vocabulary = vocabulary.filter((entry)=>entry.key!==item.key); await browser.storage.local.set({vocabulary}); }
  buildReviewQueue(); renderEverything();
}

async function sendToAnki(item) {
  const result = await browser.runtime.sendMessage({type:"ankiAdd",item});
  toast(result?.ok ? "An Anki gesendet" : `Anki: ${result?.error || "Fehler"}`);
}

async function sendAllWordsToAnki() {
  let success=0; for (const item of vocabulary) { const result=await browser.runtime.sendMessage({type:"ankiAdd",item}); if(result?.ok)success+=1; }
  toast(`${success} von ${vocabulary.length} Wörtern an Anki gesendet`,4500);
}

async function exportItems(items,name,format) {
  let text,mime,extension=format;
  if(format==="json"){text=JSON.stringify(items,null,2);mime="application/json;charset=utf-8";}
  else {const headers=["word_or_phrase","translation","sentence","stage","source_language","video_title","video_url","video_time","saved_at","due_at"];const rows=items.map((item)=>[item.word||item.phrase,item.translation,item.sentence||"",item.stage,item.sourceLang,item.videoTitle,item.videoUrl,item.videoTime,item.savedAt,item.review?.dueAt]);text=[headers,...rows].map((row)=>row.map(csvCell).join(",")).join("\r\n");mime="text/csv;charset=utf-8";}
  await browser.runtime.sendMessage({type:"downloadText",filename:`lingualayer-${name}-${new Date().toISOString().slice(0,10)}.${extension}`,text,mime});
}

async function importVocabulary(event) {
  const file=event.target.files?.[0]; if(!file)return;
  try { let imported=[]; if(file.name.toLowerCase().endsWith(".json")){const data=JSON.parse(await file.text());imported=Array.isArray(data)?data:(data.vocabulary||[]);} else imported=parseCsv(await file.text());
    const map=new Map(vocabulary.map((item)=>[item.key||normalize(item.word),item]));
    for(const raw of imported){const word=raw.word||raw.word_or_phrase;if(!word)continue;const normalized=normalize(word);const key=raw.key||`${normalized}\u0000${settings.nativeLanguage}`;map.set(key,{...raw,key,word,normalized,kind:"word",translation:raw.translation||"",stage:Number(raw.stage||0),savedAt:raw.savedAt||raw.saved_at||new Date().toISOString(),review:raw.review||{dueAt:raw.due_at||new Date().toISOString(),intervalDays:0,ease:2.5,reps:0,lapses:0}});}
    vocabulary=[...map.values()];await browser.storage.local.set({vocabulary});buildReviewQueue();renderEverything();toast(`${imported.length} Einträge verarbeitet`);
  } catch(error){toast(`Import fehlgeschlagen: ${error.message}`,5000);}
}

function loadText() {
  const text=document.getElementById("textInput").value.trim();
  textSentences=splitSentences(text);textIndex=0;renderText();
}
function clearText(){document.getElementById("textInput").value="";textSentences=[];textIndex=0;renderText();}
function moveText(delta){if(!textSentences.length)return;textIndex=Math.max(0,Math.min(textSentences.length-1,textIndex+delta));renderText();}

async function renderText() {
  const list=document.getElementById("sentenceList");list.replaceChildren();
  textSentences.forEach((sentence,index)=>{const button=document.createElement("button");button.type="button";button.className=`sentence-item${index===textIndex?" active":""}`;button.textContent=sentence;button.addEventListener("click",()=>{textIndex=index;renderText();});list.append(button);});
  document.getElementById("sentencePosition").textContent=`${textSentences.length?textIndex+1:0} / ${textSentences.length}`;
  const sentence=textSentences[textIndex]||"";renderReaderWords(sentence);
  document.getElementById("readerTranslation").textContent=sentence?"Übersetze …":"";document.getElementById("readerWordCard").hidden=true;document.getElementById("readerAi").hidden=true;currentTextTranslation="";
  if(sentence){const result=await browser.runtime.sendMessage({type:"translate",text:sentence,sourceLang:settings.targetLanguage,targetLang:settings.nativeLanguage,provider:settings.translationProvider});currentTextTranslation=result?.ok?result.translation:"";document.getElementById("readerTranslation").textContent=result?.ok?result.translation:`Fehler: ${result?.error||"Übersetzung fehlgeschlagen"}`;}
}

function renderReaderWords(sentence) {
  const root=document.getElementById("readerSentence");root.replaceChildren();
  for(const token of tokenize(sentence)){if(!isWord(token)){root.append(document.createTextNode(token));continue;}const button=document.createElement("button");button.type="button";button.className="reader-word";button.dataset.word=token;button.textContent=token;root.append(button);}
}

async function onReaderWordClick(event) {
  const button = event.target.closest(".reader-word");
  if (!button) return;

  const word = button.dataset.word;
  const card = document.getElementById("readerWordCard");
  card.hidden = false;
  card.replaceChildren();

  const wordLabel = document.createElement("strong");
  wordLabel.textContent = word || "";

  const translationStatus = document.createElement("p");
  translationStatus.textContent = "Übersetze …";

  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.dataset.action = "save";
  saveButton.textContent = "Speichern";

  const speakButton = document.createElement("button");
  speakButton.type = "button";
  speakButton.dataset.action = "speak";
  speakButton.textContent = "🔊";

  const aiButton = document.createElement("button");
  aiButton.type = "button";
  aiButton.dataset.action = "ai";
  aiButton.textContent = "AI erklären";

  card.append(
    wordLabel,
    translationStatus,
    saveButton,
    document.createTextNode(" "),
    speakButton,
    document.createTextNode(" "),
    aiButton,
  );
  const result=await browser.runtime.sendMessage({type:"translate",text:word,sourceLang:settings.targetLanguage,targetLang:settings.nativeLanguage,provider:settings.translationProvider});const translation=result?.ok?result.translation:"";card.querySelector("p").textContent=result?.ok?result.translation:`Fehler: ${result?.error||""}`;
  card.querySelector("[data-action=save]").addEventListener("click",()=>saveTextWord(word,translation,result?.transliteration||""));card.querySelector("[data-action=speak]").addEventListener("click",()=>speak(word,settings.targetLanguage));card.querySelector("[data-action=ai]").addEventListener("click",()=>explainTextWord(word));
}

async function saveTextWord(word,translation,transliteration) {
  const normalized=normalize(word);const existing=vocabulary.find((item)=>item.normalized===normalized);const item={...(existing||{}),key:existing?.key||`${normalized}\u0000${settings.nativeLanguage}`,kind:"word",word,normalized,translation,transliteration,sentence:textSentences[textIndex]||"",sentenceTranslation:currentTextTranslation,sourceLang:settings.targetLanguage,targetLang:settings.nativeLanguage,sourceTitle:"Textmodus",stage:existing?.stage||1,savedAt:existing?.savedAt||new Date().toISOString(),updatedAt:new Date().toISOString(),review:existing?.review||{dueAt:new Date().toISOString(),intervalDays:0,ease:2.5,reps:0,lapses:0}};vocabulary=[item,...vocabulary.filter((entry)=>entry.key!==item.key)];await browser.storage.local.set({vocabulary});buildReviewQueue();renderEverything();toast("Wort gespeichert");
}

async function saveTextPhrase() {
  const sentence=textSentences[textIndex];if(!sentence)return;const key=`text\u0000${normalize(sentence).slice(0,100)}`;const item={key,kind:"phrase",phrase:sentence,translation:currentTextTranslation,sourceLang:settings.targetLanguage,targetLang:settings.nativeLanguage,sourceTitle:"Textmodus",stage:1,savedAt:new Date().toISOString(),review:{dueAt:new Date().toISOString(),intervalDays:0,ease:2.5,reps:0,lapses:0}};phrases=[item,...phrases.filter((entry)=>entry.key!==key)];await browser.storage.local.set({phrases});buildReviewQueue();renderEverything();toast("Satz gespeichert");
}

async function explainTextWord(word){const box=document.getElementById("readerAi");box.hidden=false;box.textContent="AI analysiert …";const result=await browser.runtime.sendMessage({type:"aiExplain",text:word,context:textSentences[textIndex]||"",sourceLang:settings.targetLanguage,targetLang:settings.nativeLanguage});box.textContent=result?.ok?result.explanation:result?.error||"Fehler";}
async function explainTextSentence(){const sentence=textSentences[textIndex];if(!sentence)return;const box=document.getElementById("readerAi");box.hidden=false;box.textContent="AI analysiert …";const result=await browser.runtime.sendMessage({type:"aiExplain",text:sentence,context:"",sourceLang:settings.targetLanguage,targetLang:settings.nativeLanguage});box.textContent=result?.ok?result.explanation:result?.error||"Fehler";}


function renderChat() {
  const root = document.getElementById("chatMessages");
  if (!root) return;
  root.replaceChildren();
  if (!chatHistory.length) {
    root.append(emptyList("Noch keine Unterhaltung. Du kannst schreiben, Fragen stellen oder um eine Übung bitten."));
    return;
  }
  for (const message of chatHistory) {
    const bubble = document.createElement("div");
    bubble.className = `chat-message ${message.role}`;
    const role = document.createElement("span");
    role.className = "role";
    role.textContent = message.role === "assistant" ? "Tutor" : "Du";
    const body = document.createElement("div");
    body.textContent = message.content;
    bubble.append(role, body);
    root.append(bubble);
  }
  root.scrollTop = root.scrollHeight;
}

async function sendChatMessage(event) {
  event.preventDefault();
  const input = document.getElementById("chatInput");
  const content = input.value.trim();
  if (!content) return;
  chatHistory.push({ role: "user", content, at: new Date().toISOString() });
  input.value = "";
  renderChat();
  const context = `Saved vocabulary: ${vocabulary.slice(0, 40).map((item) => `${item.word}=${item.translation}`).join(", ")}.`;
  const result = await browser.runtime.sendMessage({ type: "aiChat", messages: chatHistory, context });
  chatHistory.push({ role: "assistant", content: result?.ok ? result.reply : `Fehler: ${result?.error || "AI-Tutor nicht verfügbar"}`, at: new Date().toISOString() });
  chatHistory = chatHistory.slice(-100);
  await browser.storage.local.set({ aiChatHistory: chatHistory });
  renderChat();
}

async function clearChat() {
  if (!confirm("AI-Chat wirklich löschen?")) return;
  chatHistory = [];
  await browser.storage.local.set({ aiChatHistory: [] });
  renderChat();
}

function renderAnalytics() {
  const totalSeconds=sessions.reduce((sum,item)=>sum+Number(item.activeSeconds||0),0);const lines=sessions.reduce((sum,item)=>sum+Number(item.linesSeen||0),0);const mastered=vocabulary.filter((item)=>Number(item.stage)>=5).length;
  const stats=[[vocabulary.length,"gespeicherte Wörter"],[phrases.length,"gespeicherte Sätze"],[mastered,"beherrschte Wörter"],[formatDuration(totalSeconds),"Video-/Lernzeit"],[lines,"gesehene Zeilen"],[sessions.length,"Sitzungen"]];
  const root = document.getElementById("summaryStats");
  root.replaceChildren();

  for (const [value, label] of stats) {
    const card = document.createElement("div");
    card.className = "summary-card";

    const valueNode = document.createElement("strong");
    valueNode.textContent = String(value);

    const labelNode = document.createElement("span");
    labelNode.textContent = String(label);

    card.append(valueNode, labelNode);
    root.append(card);
  }
  const list = document.getElementById("sessionList");
  list.replaceChildren();

  for (const item of sessions.slice(0, 50)) {
    const row = document.createElement("div");
    row.className = "session-row";

    const time = document.createElement("time");
    time.textContent = new Date(item.startedAt).toLocaleString();

    const details = document.createElement("div");

    const title = document.createElement("strong");
    title.textContent = item.title || item.platform || "Sitzung";

    const metadata = document.createElement("span");
    metadata.textContent =
      `${item.platform || ""} · ${Number(item.linesSeen || 0)} Zeilen`;

    details.append(title, document.createElement("br"), metadata);

    const duration = document.createElement("span");
    duration.textContent = formatDuration(item.activeSeconds || 0);

    row.append(time, details, duration);
    list.append(row);
  }

  if (!sessions.length) {
    list.append(emptyList("Noch keine Sitzungen."));
  }
}

function updateDueBadge(){const now=Date.now();const due=[...vocabulary,...phrases].filter((item)=>new Date(item.review?.dueAt||0).getTime()<=now).length;document.getElementById("dueBadge").textContent=String(due);}
function emptyList(text){const div=document.createElement("div");div.className="empty-list";div.textContent=text;return div;}
function actionButton(label,handler,title,className=""){const button=document.createElement("button");button.type="button";button.textContent=label;button.title=title;button.className=className;button.addEventListener("click",handler);return button;}
function speak(text,lang){if(!text||!("speechSynthesis"in window))return toast("Sprachausgabe nicht verfügbar");speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.lang=lang&&lang!=="auto"?lang:(document.documentElement.lang||"en");utterance.rate=.9;speechSynthesis.speak(utterance);}
function splitSentences(text){if(!text)return[];try{return text.match(/[^.!?。！？\n]+(?:[.!?。！？]+|$)/gu)?.map((part)=>part.trim()).filter(Boolean)||[];}catch{return text.split(/(?<=[.!?])\s+|\n+/).map((part)=>part.trim()).filter(Boolean);}}
function tokenize(text){return String(text||"").match(/[\p{L}\p{M}\p{N}'’\-]+|\s+|[^\s\p{L}\p{M}\p{N}'’\-]+/gu)||[];}
function isWord(token){return/^[\p{L}\p{M}\p{N}'’\-]+$/u.test(token);}
function normalize(value){return String(value||"").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();}
function escapeHtml(value){return String(value??"").replace(/[&<>"]/g,(char)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[char]));}
function csvCell(value){return`"${String(value??"").replaceAll('"','""')}"`;}
function formatTime(seconds){const s=Math.max(0,Math.floor(Number(seconds||0)));return`${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;}
function formatDuration(seconds){const value=Math.max(0,Math.round(Number(seconds||0)));const hours=Math.floor(value/3600);const minutes=Math.floor((value%3600)/60);return hours?`${hours} h ${minutes} min`:`${minutes} min`;}
function parseCsv(text){const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).filter(Boolean);if(!lines.length)return[];const rows=lines.map(parseCsvLine);const headers=rows.shift();return rows.map((row)=>Object.fromEntries(headers.map((header,index)=>[header,row[index]??""])));}
function parseCsvLine(line){const cells=[];let value="",quoted=false;for(let i=0;i<line.length;i++){const char=line[i];if(char==='"'){if(quoted&&line[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}else if(char===","&&!quoted){cells.push(value);value="";}else value+=char;}cells.push(value);return cells;}
function toast(message,duration=2800){const element=document.getElementById("globalToast");element.textContent=message;element.hidden=false;clearTimeout(element._timer);element._timer=setTimeout(()=>element.hidden=true,duration);}

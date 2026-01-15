/* Idiom SRS - minimal PWA (IndexedDB + SRS + TTS) */

const SCHEDULE = [1, 3, 7, 14, 30, 60, 100]; // days
const DAILY_NEW = 10;

const $ = (id) => document.getElementById(id);

const ui = {
  statusPill: $("statusPill"),
  phrase: $("phrase"),
  meaning: $("meaning"),
  example: $("example"),
  meta: $("meta"),
  btnReveal: $("btnReveal"),
  btnSpeak: $("btnSpeak"),
  btnNext: $("btnNext"),
  gradeRow: $("gradeRow"),
  btnCorrect: $("btnCorrect"),
  btnWrong: $("btnWrong"),
  csvInput: $("csvInput"),
  btnImport: $("btnImport"),
  btnReset: $("btnReset"),
  importMsg: $("importMsg"),
};

let db;
let todayQueue = [];
let current = null;
let revealed = false;

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
}

function addDays(date, days) {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

function nowISO() {
  return new Date().toISOString();
}

function dueNow(item) {
  if (item.status === "master") return false;
  if (!item.nextDue) return true;
  return new Date(item.nextDue) <= new Date();
}

/* ---------- IndexedDB ---------- */
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("idiom_srs_db", 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const store = db.createObjectStore("idioms", { keyPath: "id", autoIncrement: true });
      store.createIndex("status", "status", { unique: false });
      store.createIndex("nextDue", "nextDue", { unique: false });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(storeName, mode = "readonly") {
  return db.transaction(storeName, mode).objectStore(storeName);
}

function getMeta(key) {
  return new Promise((resolve) => {
    const req = tx("meta").get(key);
    req.onsuccess = () => resolve(req.result?.value);
    req.onerror = () => resolve(undefined);
  });
}

function setMeta(key, value) {
  return new Promise((resolve, reject) => {
    const req = tx("meta", "readwrite").put({ key, value });
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

function getAllIdioms() {
  return new Promise((resolve, reject) => {
    const req = tx("idioms").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function putIdiom(item) {
  return new Promise((resolve, reject) => {
    const req = tx("idioms", "readwrite").put(item);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

function addIdiom(item) {
  return new Promise((resolve, reject) => {
    const req = tx("idioms", "readwrite").add(item);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function clearStore(name) {
  return new Promise((resolve, reject) => {
    const req = tx(name, "readwrite").clear();
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

/* ---------- SRS ---------- */
async function buildTodayQueue() {
  const key = todayKey();
  const existing = await getMeta("todayQueue:" + key);
  if (existing && Array.isArray(existing) && existing.length > 0) {
    todayQueue = existing;
    return;
  }

  const all = await getAllIdioms();
  const active = all.filter(x => x.status !== "master");

  const due = active
    .filter(dueNow)
    .sort((a,b) => new Date(a.nextDue || 0) - new Date(b.nextDue || 0));

  const dueIds = due.map(x => x.id);

  const need = Math.max(0, DAILY_NEW - due.length);

  const newbies = active
    .filter(x => x.status === "new" || x.stage == null)
    .slice(0, need)
    .map(x => x.id);

  todayQueue = [...dueIds, ...newbies].slice(0, DAILY_NEW);
  await setMeta("todayQueue:" + key, todayQueue);
}

async function fetchIdiomById(id) {
  const all = await getAllIdioms();
  return all.find(x => x.id === id) || null;
}

async function gradeCurrent(isCorrect) {
  if (!current) return;

  let stage = Number.isInteger(current.stage) ? current.stage : 0;

  if (isCorrect) {
    stage = Math.min(stage + 1, SCHEDULE.length - 1);
  } else {
    stage = 0;
  }

  const intervalDays = SCHEDULE[stage];
  const nextDue = addDays(new Date(), intervalDays).toISOString();

  current.stage = stage;
  current.intervalDays = intervalDays;
  current.nextDue = nextDue;
  current.status = (intervalDays >= 100) ? "master" : "active";
  current.lastResult = isCorrect ? "correct" : "wrong";
  current.updatedAt = nowISO();

  await putIdiom(current);
}

/* ---------- TTS ---------- */
function speakEnglish(text) {
  if (!("speechSynthesis" in window)) {
    alert("この端末/ブラウザは読み上げに対応してないっぽい…🥲");
    return;
  }
  window.speechSynthesis.cancel();

  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.rate = 1.0;
  u.pitch = 1.0;
  window.speechSynthesis.speak(u);
}

/* ---------- UI ---------- */
function setStatusPill(done, total, masterCount) {
  ui.statusPill.textContent = `今日 ${done}/${total} | Master ${masterCount}`;
}

function setCard(item) {
  current = item;
  revealed = false;

  ui.phrase.textContent = item?.phrase || "—";
  ui.meaning.textContent = item?.meaningJa ? `意味：${item.meaningJa}` : "意味：（未設定）";
  ui.example.textContent = item?.example ? `例：${item.example}` : "";

  ui.meaning.style.display = "none";
  ui.example.style.display = "none";
  ui.gradeRow.style.display = "none";

  const st = (item.status === "master") ? "MASTER" : "ACTIVE";
  const next = item.nextDue ? new Date(item.nextDue).toLocaleString() : "now";
  ui.meta.textContent = `stage=${item.stage ?? 0} / interval=${item.intervalDays ?? SCHEDULE[0]}d / next=${next} / ${st}`;
}

async function refresh() {
  await buildTodayQueue();

  const all = await getAllIdioms();
  const masterCount = all.filter(x => x.status === "master").length;

  const done = Number(await getMeta("done:" + todayKey()) || 0);
  setStatusPill(done, DAILY_NEW, masterCount);

  if (done >= todayQueue.length || todayQueue.length === 0) {
    ui.phrase.textContent = "今日は完了！🎉";
    ui.meaning.style.display = "none";
    ui.example.style.display = "none";
    ui.gradeRow.style.display = "none";
    ui.meta.textContent = "明日また10個いこ〜";
    return;
  }

  const nextId = todayQueue[done];
  const item = await fetchIdiomById(nextId);
  if (!item) {
    ui.phrase.textContent = "データ不整合…（該当IDがない）";
    return;
  }
  setCard(item);
  // 表示時に読み上げ（要件）
  speakEnglish(item.phrase);
}

async function markDoneAdvance(isCorrect) {
  await gradeCurrent(isCorrect);

  const key = "done:" + todayKey();
  const done = Number(await getMeta(key) || 0);
  await setMeta(key, done + 1);

  await refresh();
}

/* ---------- CSV Import ---------- */
function parseCSV(text) {
  // super simple CSV: phrase,meaning_ja,example
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rows = [];
  for (const line of lines) {
    // split by first two commas (allow commas in example by joining remainder)
    const parts = line.split(",");
    if (parts.length < 2) continue;
    const phrase = parts[0].trim();
    const meaningJa = parts[1].trim();
    const example = parts.slice(2).join(",").trim();
    if (!phrase) continue;
    rows.push({ phrase, meaningJa, example });
  }
  return rows;
}

async function importCSV() {
  const text = ui.csvInput.value.trim();
  if (!text) {
    ui.importMsg.textContent = "CSVが空だよ〜";
    return;
  }

  const rows = parseCSV(text);
  if (rows.length === 0) {
    ui.importMsg.textContent = "読み取れなかった…形式は phrase,meaning_ja,example だよ！";
    return;
  }

  // Add as "new" items
  for (const r of rows) {
    await addIdiom({
      phrase: r.phrase,
      meaningJa: r.meaningJa,
      example: r.example,
      status: "new",
      stage: 0,
      intervalDays: SCHEDULE[0],
      nextDue: null,
      createdAt: nowISO(),
      updatedAt: nowISO(),
    });
  }

  ui.importMsg.textContent = `取り込みOK！ ${rows.length}件追加したよ。`;
  ui.csvInput.value = "";
  // reset today's queue so new items can be picked
  await setMeta("todayQueue:" + todayKey(), []);
  await refresh();
}

async function resetAll() {
  const ok = confirm("全データ消すよ？（熟語も進捗も全部）");
  if (!ok) return;
  await clearStore("idioms");
  await clearStore("meta");
  ui.importMsg.textContent = "リセット完了。";
  await refresh();
}

/* ---------- PWA SW ---------- */
async function registerSW() {
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js");
    } catch (e) {
      // ignore
    }
  }
}

/* ---------- Events ---------- */
ui.btnReveal.onclick = () => {
  revealed = !revealed;
  ui.meaning.style.display = revealed ? "block" : "none";
  ui.example.style.display = revealed ? "block" : "none";
  ui.gradeRow.style.display = revealed ? "flex" : "none";
};

ui.btnSpeak.onclick = () => {
  if (current?.phrase) speakEnglish(current.phrase);
};

ui.btnNext.onclick = async () => {
  // reveal -> require grading ideally, but keep simple:
  // if not revealed, just reveal
  if (!revealed) {
    ui.btnReveal.click();
    return;
  }
  // if revealed but user wants to skip, treat as wrong (strict)
  await markDoneAdvance(false);
};

ui.btnCorrect.onclick = async () => {
  await markDoneAdvance(true);
};

ui.btnWrong.onclick = async () => {
  await markDoneAdvance(false);
};

ui.btnImport.onclick = importCSV;
ui.btnReset.onclick = resetAll;

/* ---------- Boot ---------- */
(async function main() {
  db = await openDB();
  await registerSW();

  // Seed small sample if empty (so it runs immediately)
  const all = await getAllIdioms();
  if (all.length === 0) {
    const seed = [
      ["look forward to", "〜を楽しみにする", "I’m looking forward to the trip."],
      ["run into", "偶然出会う", "I ran into my old friend yesterday."],
      ["take off", "離陸する／脱ぐ", "The plane took off on time."],
    ];
    for (const [phrase, meaningJa, example] of seed) {
      await addIdiom({
        phrase, meaningJa, example,
        status: "new", stage: 0, intervalDays: SCHEDULE[0], nextDue: null,
        createdAt: nowISO(), updatedAt: nowISO(),
      });
    }
  }

  await refresh();
})();

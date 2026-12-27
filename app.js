import { TRANSCRIPT_PROMPT, ideaPrompt, summaryPrompt } from "./prompt.js";
import { fileName, parseRepo, saveToGitHub, today } from "./github.js";

const $ = (id) => document.getElementById(id);
const AUDIO_CACHE = "audio"; // also used by sw.js
const AUDIO_URL = "./last-audio";
const MAX_BYTES = 14 * 1024 * 1024; // base64 adds a third; Gemini's inline cap is 20 MB

let audio = null;
let recorder = null;
let tab = "standard";
let texts = {};
let duration = 0; // seconds
let levels = []; // loudness over time, 0 to 1

// ---------- small helpers ----------
function say(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}
const status = (message, isError) => say($("status"), message, isError);

function mimeOf(blob) {
  const type = (blob.type || "").split(";")[0].toLowerCase();
  if (type === "audio/mp4" || type === "audio/x-m4a") return "audio/m4a";
  return type.startsWith("audio/") ? type : "audio/ogg"; // WhatsApp notes sometimes arrive untyped
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(new Error("Couldn't read that audio file."));
    reader.readAsDataURL(blob);
  });
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const icon = (id, name) => $(id).setAttribute("href", `#i-${name}`);

// ---------- views: idle, recording, ready, working, done ----------
function setView(name) {
  document.body.dataset.view = name;
  for (const el of document.querySelectorAll("[data-in]")) el.hidden = !el.dataset.in.split(" ").includes(name);
  if (name === "idle") {
    $("headline").textContent = "Say everything. Send the short version.";
    $("last").hidden = !audio;
    $("add-key").hidden = Boolean($("key").value.trim());
  }
  if (name === "ready") $("headline").textContent = `${duration ? `${clock(duration)} of talking` : "Voice note"}, ready to cut.`;
  $("record").setAttribute("aria-label", name === "recording" ? "Stop recording" : "Record");
  icon("record-icon", name === "recording" ? "stop" : "mic");
  drawWave();
}

function openSettings(field) {
  if (!$("settings").open) $("settings").showModal();
  if (field) $(field).focus();
}

// ---------- waveform ----------
function squash(values, size) {
  if (values.length <= size) return values;
  return Array.from({ length: size }, (_, i) =>
    Math.max(...values.slice(Math.floor((i * values.length) / size), Math.floor(((i + 1) * values.length) / size))));
}

function drawWave() {
  const canvas = $("wave");
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const g = canvas.getContext("2d");
  g.scale(ratio, ratio);
  const css = getComputedStyle(document.documentElement);
  const live = document.body.dataset.view === "recording";
  const slots = Math.floor(w / 5);
  const shown = live ? levels.slice(-slots) : squash(levels, slots);
  const played = duration ? $("player").currentTime / duration : 0;
  const count = live || !shown.length ? slots : shown.length;
  const step = w / count;
  for (let i = 0; i < count; i++) {
    const level = shown[live ? i - (count - shown.length) : i] || 0;
    const bar = Math.max(3, Math.min(1, level * 1.6) * h);
    g.fillStyle = css.getPropertyValue(live ? "--rec" : i / count < played ? "--ink" : "--edge");
    g.fillRect(i * step, (h - bar) / 2, Math.max(2, step - 2), bar);
  }
}

// Long files are left as a plain line: decoding 20 minutes at once can crash a phone.
async function readLevels(blob) {
  if (!duration || duration > 600) return;
  try {
    const decoded = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await blob.arrayBuffer());
    if (blob !== audio) return;
    const data = decoded.getChannelData(0);
    const size = Math.max(1, Math.floor(data.length / 200));
    levels = [];
    for (let i = 0; i < data.length; i += size) {
      let peak = 0;
      for (let j = i; j < Math.min(i + size, data.length); j++) peak = Math.max(peak, Math.abs(data[j]));
      levels.push(peak);
    }
    remember();
    drawWave();
  } catch { /* the plain line still works */ }
}

// ---------- audio ----------
function useAudio(blob, known = {}) {
  audio = blob;
  duration = known.duration || 0;
  levels = known.levels || [];
  texts = known.texts || {};
  const player = $("player");
  if (player.src) URL.revokeObjectURL(player.src);
  player.src = URL.createObjectURL(blob);
  clearIdeas();
  if (texts.transcript) show(texts.standard ? "standard" : "transcript");
  else setView("ready");
}

$("player").onloadedmetadata = () => {
  if (Number.isFinite($("player").duration) && !duration) {
    duration = $("player").duration;
    if (document.body.dataset.view === "ready") setView("ready");
    if (document.body.dataset.view === "done") show(tab);
  }
  if (!levels.length) readLevels(audio);
};

// Kept on the phone, so a failed request or a closed app never costs you a 20-minute rant.
async function saveAudio(blob) {
  try {
    const cache = await caches.open(AUDIO_CACHE);
    await cache.put(AUDIO_URL, new Response(blob, { headers: { "Content-Type": blob.type || "audio/ogg" } }));
  } catch { /* the app still works without the backup */ }
}

async function loadSavedAudio() {
  try {
    const hit = await (await caches.open(AUDIO_CACHE)).match(AUDIO_URL);
    return hit ? await hit.blob() : null;
  } catch { return null; }
}

function remember() {
  try { localStorage.setItem("last", JSON.stringify({ size: audio.size, duration, levels, texts })); } catch { /* optional */ }
}

function recall(blob) {
  try {
    const last = JSON.parse(localStorage.getItem("last"));
    return last?.size === blob.size ? last : {};
  } catch { return {}; }
}

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return status("Microphone access is blocked. Allow it in Chrome's site settings.", true);
  }
  let lock = null;
  try { lock = await navigator.wakeLock.request("screen"); } catch { /* optional */ }

  const context = new AudioContext();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);

  const chunks = [];
  recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const started = Date.now();
  levels = [];
  const tick = () => {
    analyser.getFloatTimeDomainData(samples);
    levels.push(samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0));
    $("headline").textContent = clock((Date.now() - started) / 1000);
    drawWave();
  };
  const timer = setInterval(tick, 100);
  recorder.onstop = async () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    context.close();
    lock?.release();
    const blob = new Blob(chunks, { type: recorder.mimeType });
    recorder = null;
    useAudio(blob, { duration: (Date.now() - started) / 1000, levels: squash(levels, 200) });
    remember();
    status("Recorded and saved on this phone.");
    await saveAudio(blob);
  };
  recorder.start(1000);
  setView("recording");
  tick();
  status("Keep the app open while you talk.");
}

// ---------- Gemini ----------
async function gemini(parts, generationConfig) {
  const key = localStorage.getItem("key");
  if (!key) {
    openSettings("key");
    throw new Error("Add your Gemini API key in Settings first.");
  }
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${$("model").value}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig }),
    });
  } catch {
    throw new Error("Couldn't reach Gemini. Check your internet and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 429) throw new Error("Gemini's usage limit is reached. Wait a minute and try again.");
    throw new Error(`Gemini error ${res.status}: ${data.error?.message || "no details given"}`);
  }
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
  if (candidate?.finishReason === "MAX_TOKENS") throw new Error("The message was too long for one go. Split the audio and try again.");
  if (!text) throw new Error("Gemini returned nothing. Try again.");
  return text;
}

async function transcribe() {
  if (audio.size > MAX_BYTES) throw new Error("That file is over 14 MB. Use a shorter or compressed one.");
  const data = await toBase64(audio);
  const text = await gemini(
    [{ inlineData: { mimeType: mimeOf(audio), data } }, { text: TRANSCRIPT_PROMPT }],
    { temperature: 0 },
  );
  if (text === "[no speech]") throw new Error("No speech found in that audio.");
  return text;
}

async function summarise(transcript) {
  const string = { type: "STRING" };
  const raw = await gemini([{ text: summaryPrompt(transcript, $("language").value) }], {
    responseMimeType: "application/json",
    responseSchema: {
      type: "OBJECT",
      properties: { short: string, standard: string, detailed: string },
      required: ["short", "standard", "detailed"],
    },
  });
  try { return JSON.parse(raw); } catch { throw new Error("The summaries came back garbled. Tap Redo summaries."); }
}

// ---------- results ----------
const VERSIONS = { short: "Short", standard: "Standard", detailed: "Detailed", transcript: "Full" };
const countWords = (text = "") => text.trim().split(/\s+/).filter(Boolean).length;
const words = (n) => `${n.toLocaleString("en")}\u00a0word${n === 1 ? "" : "s"}`;

for (const [name, label] of Object.entries(VERSIONS)) {
  const strip = document.createElement("button");
  strip.className = "strip";
  strip.dataset.tab = name;
  strip.innerHTML = `<span>${label}<small></small></span>`;
  strip.onclick = () => show(name);
  $("tabs").append(strip);
}

function show(name) {
  tab = name;
  setView("done");
  $("text").value = texts[name] || "";
  measure();
}

// Cuts each strip to its message. Log scale, so 15 words stays readable beside 2,000.
function measure() {
  const longest = Math.max(2, ...Object.keys(VERSIONS).map((name) => countWords(texts[name])));
  for (const strip of $("tabs").children) {
    const n = countWords(texts[strip.dataset.tab]);
    strip.hidden = !n && strip.dataset.tab !== tab;
    strip.setAttribute("aria-pressed", strip.dataset.tab === tab);
    strip.style.setProperty("--length", `${52 + 48 * (Math.log(Math.max(1, n)) / Math.log(longest)) ** 2}%`);
    strip.querySelector("small").textContent = words(n);
  }
  const n = words(countWords(texts[tab]));
  $("headline").textContent = duration ? `${clock(duration)} of talking, ${n} to read.` : `${n} to read.`;
}

async function busy(work, output = $("status")) {
  const buttons = [$("convert"), $("resummarise"), $("find-ideas"), $("new")];
  buttons.forEach((b) => (b.disabled = true));
  try { await work(); } catch (e) { say(output, e.message, true); } finally { buttons.forEach((b) => (b.disabled = false)); }
}

async function convert() {
  $("player").pause();
  status("");
  clearIdeas();
  setView("working");
  try {
    $("headline").textContent = "Listening to all of it…";
    texts = { transcript: await transcribe() };
    remember();
    $("headline").textContent = "Cutting it down…";
    Object.assign(texts, await summarise(texts.transcript));
    remember();
    show("standard");
    status("Read it before you send it.");
  } catch (e) {
    // If only the summaries failed, the transcript is still there to use.
    if (texts.transcript) show("transcript"); else setView("ready");
    throw e;
  }
}

async function redoSummaries() {
  status("Redoing the summaries…");
  Object.assign(texts, await summarise(texts.transcript));
  remember();
  show(tab === "transcript" ? "standard" : tab);
  status("Summaries redone.");
}

// ---------- ideas ----------
function clearIdeas() {
  $("ideas").replaceChildren();
  $("ideas").hidden = true;
  say($("idea-status"), "");
}

async function findIdeas() {
  clearIdeas();
  say($("idea-status"), "Writing idea notes…");
  const string = { type: "STRING" };
  const raw = await gemini([{ text: ideaPrompt(texts.transcript, $("idea-language").value) }], {
    responseMimeType: "application/json",
    responseSchema: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { title: string, body: string }, required: ["title", "body"] },
    },
  });
  let ideas;
  try { ideas = JSON.parse(raw); } catch { throw new Error("The notes came back garbled. Try again."); }
  if (!ideas.length) return say($("idea-status"), "No project ideas found in this one.");
  ideas.forEach(addIdeaCard);
  $("ideas").hidden = false;
  say($("idea-status"), `${ideas.length} idea${ideas.length > 1 ? "s" : ""} found. Check each note, then save the good ones.`);
}

function addIdeaCard({ title, body }) {
  const card = $("idea-template").content.firstElementChild.cloneNode(true);
  const el = (name) => card.querySelector(`.${name}`);
  el("title").value = title;
  el("body").value = body;
  const note = () => {
    const name = el("title").value.trim() || "Untitled idea";
    return { title: name, file: fileName(name), blob: new Blob([`# ${name}\n\n*Saved ${today()}*\n\n${el("body").value.trim()}\n`], { type: "text/markdown" }) };
  };

  el("save").onclick = async () => {
    const repo = parseRepo($("repo").value);
    const token = $("token").value.trim();
    if (!repo || !token) {
      openSettings(repo ? "token" : "repo");
      return say(el("message"), "Add your ideas repository and GitHub token in Settings first, or download the file.", true);
    }
    el("save").disabled = true;
    say(el("message"), "Saving…");
    try {
      const { title: name, file, blob } = note();
      const link = document.createElement("a");
      link.href = await saveToGitHub({ repo, token, name: file, title: name, base64: await toBase64(blob) });
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open it on GitHub";
      say(el("message"), "Saved. ");
      el("message").append(link);
      el("save").textContent = "Saved"; // stays disabled, so a second tap can't make a duplicate
    } catch (e) {
      say(el("message"), e.message, true);
      el("save").disabled = false;
    }
  };

  el("download").onclick = () => {
    const { file, blob } = note();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${file}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };
  $("ideas").append(card);
}

// ---------- wiring ----------
$("record").onclick = () => (recorder ? recorder.stop() : startRecording());
$("choose").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  useAudio(file);
  status("");
  await saveAudio(file);
};
$("new").onclick = () => { $("player").pause(); status(""); setView("idle"); };
$("last").onclick = () => (texts.transcript ? show(tab) : setView("ready"));
$("convert").onclick = () => busy(convert);
$("resummarise").onclick = () => busy(redoSummaries);
$("find-ideas").onclick = () => busy(findIdeas, $("idea-status"));
$("text").oninput = () => { texts[tab] = $("text").value; measure(); remember(); };
$("copy").onclick = async () => {
  try { await navigator.clipboard.writeText($("text").value); status("Copied."); }
  catch { status("Couldn't copy. Select the text and copy it by hand.", true); }
};
$("send").onclick = () => {
  const url = `https://wa.me/?text=${encodeURIComponent($("text").value)}`;
  if (url.length > 8000) return status("Too long to hand over directly. Tap Copy and paste it in WhatsApp.", true);
  window.open(url, "_blank", "noopener");
};

const player = $("player");
$("play").onclick = () => (player.paused ? player.play().catch(() => status("This phone can't play that file, but you can still convert it.", true)) : player.pause());
player.onplay = player.onpause = () => {
  icon("play-icon", player.paused ? "play" : "pause");
  $("play").setAttribute("aria-label", player.paused ? "Play" : "Pause");
};
player.ontimeupdate = () => {
  if (duration) $("seek").value = (player.currentTime / duration) * 1000;
  $("seek").setAttribute("aria-valuetext", clock(player.currentTime));
  drawWave();
};
$("seek").oninput = () => { if (duration) player.currentTime = ($("seek").value / 1000) * duration; };
window.addEventListener("resize", drawWave);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawWave);

$("open-settings").onclick = () => openSettings();
$("add-key").onclick = () => openSettings("key");
$("close-settings").onclick = () => $("settings").close();
$("settings").onclose = () => {
  if (document.body.dataset.view === "idle") setView("idle");
  if ($("key").value.trim() && $("status").textContent.includes("API key")) status("");
};
for (const id of ["key", "language", "model", "repo", "token", "idea-language"]) {
  const stored = localStorage.getItem(id);
  if (stored) $(id).value = stored;
  if ($(id).tagName === "SELECT" && !$(id).value) $(id).selectedIndex = 0;
  $(id).oninput = () => localStorage.setItem(id, $(id).value.trim());
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

setView("idle");
const shared = new URLSearchParams(location.search).get("shared");
const saved = await loadSavedAudio();
if (saved && !audio && !recorder) {
  useAudio(saved, shared === "1" ? {} : recall(saved));
  status(shared === "1" ? "Voice note received." : "Picked up where you left off.");
}
if (shared === "0") status("WhatsApp didn't pass an audio file. Try sharing it again.", true);
if (shared) history.replaceState(null, "", "./");

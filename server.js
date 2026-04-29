import express from "express";
import Parser from "rss-parser";

const app = express();
const parser = new Parser();

const PORT = process.env.PORT || 10000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const RSS_URL = process.env.RSS_URL;
const CHECK_EVERY_SECONDS = Number(process.env.CHECK_EVERY_SECONDS || 60);
const MAX_PER_CHECK = Number(process.env.MAX_PER_CHECK || 5);

let seen = new Set();
let firstRun = true;

function clean(text = "") {
  return String(text)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function limit(text, n = 1200) {
  text = clean(text);
  return text.length > n ? text.slice(0, n - 3) + "..." : text;
}

async function sendTelegram(text) {
  if (!BOT_TOKEN || !CHAT_ID) throw new Error("BOT_TOKEN or CHAT_ID missing");

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({
      chat_id: CHAT_ID,
      text,
      disable_web_page_preview: true
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Telegram error ${res.status}: ${body}`);
  }
}

async function checkJobs() {
  if (!RSS_URL) {
    console.log("RSS_URL missing");
    return;
  }

  const feed = await parser.parseURL(RSS_URL);
  const items = feed.items || [];

  if (firstRun) {
    for (const item of items) seen.add(item.guid || item.link || item.title);
    firstRun = false;
    console.log(`First run: saved ${seen.size} existing jobs`);
    return;
  }

  const fresh = [];
  for (const item of items) {
    const id = item.guid || item.link || item.title;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    fresh.push(item);
  }

  if (!fresh.length) {
    console.log("No new jobs");
    return;
  }

  await sendTelegram(`🔔 MG Toolkit Server: ${fresh.length} new job${fresh.length > 1 ? "s" : ""}`);

  for (const [i, item] of fresh.slice(0, MAX_PER_CHECK).entries()) {
    const title = clean(item.title || "New job");
    const summary = limit(item.contentSnippet || item.content || item.summary || item.description || "", 1200);
    const link = item.link || "";
    const date = item.isoDate || item.pubDate || "";

    await sendTelegram([
      `${i + 1}) ${title}`,
      date ? `Posted: ${date}` : "",
      summary ? `Summary:\n${summary}` : "Summary: not available",
      link
    ].filter(Boolean).join("\n\n"));
  }
}

app.get("/", (req, res) => {
  res.send("MG Telegram Server is running ✅");
});

app.get("/test", async (req, res) => {
  try {
    await sendTelegram("✅ MG Telegram Server test works!");
    res.send("sent");
  } catch (e) {
    res.status(500).send(String(e.message || e));
  }
});

app.listen(PORT, () => {
  console.log(`Server running on ${PORT}`);
  setInterval(() => checkJobs().catch(err => console.error(err)), CHECK_EVERY_SECONDS * 1000);
  checkJobs().catch(err => console.error(err));
});

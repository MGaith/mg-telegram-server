import express from "express";
import * as cheerio from "cheerio";

const app = express();

const PORT = process.env.PORT || 10000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const CHECK_EVERY_SECONDS = Number(process.env.CHECK_EVERY_SECONDS || 60);
const MAX_PER_CHECK = Number(process.env.MAX_PER_CHECK || 10);

const DEFAULT_SEARCH_URLS = [
  "https://www.upwork.com/nx/search/jobs/?q=Native%20Arabic",
  "https://www.upwork.com/nx/search/jobs/?q=tunisia",
  "https://www.upwork.com/nx/search/jobs/?ontology_skill_uid=1031626730136649728",
  "https://www.upwork.com/nx/search/jobs/?contractor_tier=1&ontology_skill_uid=1031626730136649728",
  "https://www.upwork.com/nx/search/jobs/?contractor_tier=1&q=video%20game%20test",
  "https://www.upwork.com/nx/search/jobs/?contractor_tier=1&q=qa%20tester",
  "https://www.upwork.com/nx/search/jobs/?q=image%20annotation%20roboflow"
];

function parseSearchUrls() {
  const raw = process.env.SEARCH_URLS || process.env.UPWORK_SEARCH_URLS || "";
  if (!raw.trim()) return DEFAULT_SEARCH_URLS;
  return raw
    .split(/\n|,/)
    .map(s => s.trim())
    .filter(Boolean);
}

const SEARCH_URLS = parseSearchUrls();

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

function absoluteUpworkUrl(href) {
  if (!href) return "";
  if (href.startsWith("http")) return href;
  return "https://www.upwork.com" + href;
}

function extractJobsFromHtml(html, sourceUrl) {
  const jobs = [];
  const byLink = new Map();
  const $ = cheerio.load(html);

  $("a[href*='/jobs/']").each((_, a) => {
    const href = $(a).attr("href") || "";
    const url = absoluteUpworkUrl(href.split("?")[0]);
    if (!url.includes("/jobs/")) return;

    const title = clean($(a).text());
    if (!title || title.length < 5) return;

    const card = $(a).closest("article, section, div");
    const cardText = clean(card.text()) || title;

    const id = url.match(/~[0-9a-fA-F]+|_~[0-9a-fA-F]+|\/jobs\/([^/?#]+)/)?.[0] || url;
    if (!byLink.has(url)) {
      byLink.set(url, {
        id,
        title,
        url,
        summary: cardText,
        sourceUrl
      });
    }
  });

  // Fallback: detect raw job URLs inside scripts/JSON.
  const urlRegex = /https?:\/\/www\.upwork\.com\/jobs\/~[A-Za-z0-9_%-]+|\/jobs\/~[A-Za-z0-9_%-]+/g;
  for (const match of html.matchAll(urlRegex)) {
    const url = absoluteUpworkUrl(match[0]).split(/[?#]/)[0];
    if (!byLink.has(url)) {
      byLink.set(url, {
        id: url,
        title: "New Upwork job",
        url,
        summary: "",
        sourceUrl
      });
    }
  }

  for (const job of byLink.values()) jobs.push(job);
  return jobs;
}

async function fetchSearch(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9"
    }
  });

  if (!res.ok) throw new Error(`Fetch ${res.status} for ${url}`);
  const html = await res.text();
  return extractJobsFromHtml(html, url);
}

async function checkJobs() {
  let all = [];

  for (const url of SEARCH_URLS) {
    try {
      const jobs = await fetchSearch(url);
      all.push(...jobs);
      console.log(`Fetched ${jobs.length} jobs from ${url}`);
    } catch (e) {
      console.error(`Search failed: ${url}`, e.message || e);
    }
  }

  const unique = [];
  const ids = new Set();
  for (const job of all) {
    if (!job.id || ids.has(job.id)) continue;
    ids.add(job.id);
    unique.push(job);
  }

  if (firstRun) {
    for (const job of unique) seen.add(job.id);
    firstRun = false;
    console.log(`First run: saved ${seen.size} existing jobs`);
    return;
  }

  const fresh = [];
  for (const job of unique) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    fresh.push(job);
  }

  if (!fresh.length) {
    console.log("No new jobs");
    return;
  }

  await sendTelegram(`🔔 MG Toolkit Server: ${fresh.length} new job${fresh.length > 1 ? "s" : ""}`);

  for (const [i, job] of fresh.slice(0, MAX_PER_CHECK).entries()) {
    await sendTelegram([
      `${i + 1}) ${job.title}`,
      job.summary ? `Details:\n${limit(job.summary, 1300)}` : "Details: not available",
      job.url
    ].filter(Boolean).join("\n\n"));
  }
}

app.get("/", (req, res) => {
  res.send("MG Telegram Server multi-search is running ✅");
});

app.get("/test", async (req, res) => {
  try {
    await sendTelegram("✅ MG Telegram Server multi-search test works!");
    res.send("sent");
  } catch (e) {
    res.status(500).send(String(e.message || e));
  }
});

app.get("/check", async (req, res) => {
  try {
    await checkJobs();
    res.send("checked");
  } catch (e) {
    res.status(500).send(String(e.message || e));
  }
});

app.listen(PORT, () => {
  console.log(`Server running on ${PORT}`);
  console.log(`Search URLs: ${SEARCH_URLS.length}`);
  setInterval(() => checkJobs().catch(err => console.error(err)), CHECK_EVERY_SECONDS * 1000);
  checkJobs().catch(err => console.error(err));
});

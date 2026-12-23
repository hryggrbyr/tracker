// authorBios.js
// Global data file: fetches a short bio for each author and caches
// the results in src/_data/author-bios.json (1-year TTL). Bios for dead authors
// and other stable figures don't change, so we cache aggressively and reuse
// stale cache entries if the network is unavailable.
//
// Wikipedia is the primary source; Open Library is the fallback when Wikipedia
// has no bio. Requests are rate-limited (small concurrency + delay between
// requests) and made without retries, to keep CI builds fast.

const fs = require("fs");
const path = require("path");
const glob = require("glob");
const matter = require("gray-matter");
const { getAuthors } = require("../lib/authors.js");

const CACHE_DIR = path.join(process.cwd(), "src/_data");
const CACHE_FILE = path.join(CACHE_DIR, "author-bios.json");
const TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 year
const FAILURE_TTL_MS = 24 * 60 * 60 * 1000; // 1 day for network failures

// Concurrency is async parallelism, not OS threads — Node's event loop is
// single-threaded and fetch is I/O-bound, so worker threads would add
// overhead without speeding anything up. Raise this if your network is
// reliable; keep it low enough to stay within Wikipedia's fair-use limits.
const MAX_CONCURRENCY = Number(process.env.AUTHOR_BIOS_CONCURRENCY) || 4;
const MIN_DELAY_MS = 200; // pause between request starts
const MAX_RETRIES = 5;
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadBooks() {
  const jsonPath = path.join(process.cwd(), "src/_data/Books.json");
  if (fs.existsSync(jsonPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
      if (Array.isArray(data) && data.length) return data;
    } catch (e) {
      console.warn("[authorBios] Could not parse src/_data/Books.json:", e.message);
    }
  }
  // Fallback: read the markdown files directly
  return glob.sync("src/Books/*.md").map((file) => {
    const { data } = matter(fs.readFileSync(file, "utf8"));
    return {
      slug: path.basename(file, ".md"),
      path: file,
      frontmatter: data,
    };
  });
}

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveCache(cache) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
  } catch (e) {
    console.warn("[authorBios] Could not write cache:", e.message);
  }
}

class NotFoundError extends Error {}
class RateLimitedError extends Error {
  constructor(retryAfterMs) {
    super("rate limited");
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfter(header) {
  if (!header) return null;
  const seconds = Number(header);
  if (!isNaN(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  if (!isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

async function fetchBio(name) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name)}`;
  const res = await fetch(url, {
    headers: {
      "user-agent": "tracker-site/1.0 (author bio fetch; contact: local build)",
      accept: "application/json",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) throw new NotFoundError("no Wikipedia page");
  if (res.status === 429) throw new RateLimitedError(parseRetryAfter(res.headers.get("retry-after")));
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data || !data.extract) throw new NotFoundError("no extract");
  return {
    extract: data.extract,
    url: data.content_urls?.desktop?.page || null,
    thumbnail: data.thumbnail?.source || null,
  };
}

// Fetch with exponential backoff; honours Retry-After when present.
async function fetchBioWithRetry(name) {
  let attempt = 0;
  for (;;) {
    try {
      return await fetchBio(name);
    } catch (e) {
      if (e instanceof NotFoundError) throw e;
      attempt++;
      if (attempt > MAX_RETRIES) throw e;

      let delay;
      if (e instanceof RateLimitedError && e.retryAfterMs != null) {
        delay = Math.min(e.retryAfterMs, MAX_BACKOFF_MS);
      } else {
        const backoff = Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
        delay = backoff * (0.5 + Math.random() * 0.5); // jitter
      }
      console.warn(
        `[authorBios] "${name}" failed (attempt ${attempt}/${MAX_RETRIES}): ${e.message}; retrying in ${Math.round(delay)}ms`,
      );
      await sleep(delay);
    }
  }
}

// Run async tasks with a small concurrency limit and a delay between starts.
async function runLimited(items, limit, delayMs, fn) {
  let index = 0;
  let lastStart = 0;

  async function worker() {
    for (;;) {
      const i = index++;
      if (i >= items.length) return;
      const now = Date.now();
      const wait = Math.max(0, lastStart + delayMs - now);
      if (wait > 0) await sleep(wait);
      lastStart = Date.now();
      await fn(items[i]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const OL_HEADERS = { "user-agent": "tracker-site/1.0 (https://thomasrigby.com)" };
let olQueue = Promise.resolve();

// one Open Library request per second, even with several workers
async function olJson(url) {
  const turn = olQueue;
  olQueue = turn.then(() => sleep(1000));
  await turn;
  const res = await fetch(url, { headers: OL_HEADERS, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Open Library HTTP ${res.status}`);
  return res.json();
}

async function fetchOpenLibraryBio(name) {
  const search = await olJson(
    `https://openlibrary.org/search/authors.json?q=${encodeURIComponent(name)}`,
  );
  const match = search.docs?.find((d) => d.name.toLowerCase() === name.toLowerCase());
  if (!match) return null;
  const id = match.key.replace("/authors/", "");
  const author = await olJson(`https://openlibrary.org/authors/${id}.json`);
  const extract = typeof author.bio === "string" ? author.bio : author.bio?.value;
  if (!extract) return null;
  const photo = author.photos?.find((p) => p > 0);
  return {
    extract,
    url: `https://openlibrary.org/authors/${id}`,
    thumbnail: photo ? `https://covers.openlibrary.org/a/id/${photo}-M.jpg` : null,
  };
}

// Single Wikipedia attempt (no retries — this runs in CI), then Open Library.
// If both fail, note it and return null so the build continues.
async function fetchAnyBio(name) {
  try {
    return await fetchBio(name);
  } catch (wikiError) {
    const bio = await fetchOpenLibraryBio(name).catch(() => null);
    if (bio) return bio;
    console.warn(`[authorBios] "${name}": Wikipedia and Open Library both failed (${wikiError.message})`);
    return null;
  }
}

module.exports = async function () {
  // The fetch only runs when explicitly enabled via the --fetch-bios CLI flag
  // (propagated as AUTHOR_BIOS_FETCH=1) or the AUTHOR_BIOS_FETCH env var.
  // Otherwise use the cache only, never fetch.
  const fetchEnabled =
    process.env.AUTHOR_BIOS_FETCH === "1" || process.argv.includes("--fetch-bios");
  if (process.env.AUTHOR_BIOS_SKIP || !fetchEnabled) {
    const cache = loadCache();
    const result = {};
    for (const [slug, entry] of Object.entries(cache)) {
      if (entry && entry.extract) {
        result[slug] = { extract: entry.extract, url: entry.url, thumbnail: entry.thumbnail };
      }
    }
    return result;
  }

  const books = loadBooks();
  const authors = getAuthors(books);
  const cache = loadCache();
  const now = Date.now();
  let changed = false;

  const pending = authors.filter((author) => {
    const cached = cache[author.slug];
    if (cached && now - cached.fetchedAt < (cached.extract ? TTL_MS : FAILURE_TTL_MS)) return false;
    return true;
  });

  console.log(`[authorBios] ${pending.length} of ${authors.length} authors need a bio fetch`);

  await runLimited(pending, MAX_CONCURRENCY, MIN_DELAY_MS, async (author) => {
    const cached = cache[author.slug];
    let bio = null;
    let notFound = false;
    try {
      bio = await fetchAnyBio(author.name);
    } catch (e) {
      if (e instanceof NotFoundError) {
        notFound = true;
      } else {
        console.warn(`[authorBios] Fetch failed for "${author.name}":`, e.message);
      }
    }

    // Keep a stale cache entry if the network failed; otherwise record the
    // (possibly null) result so we don't re-request every build.
    if (bio) {
      cache[author.slug] = { ...bio, fetchedAt: now };
      changed = true;
    } else if (notFound) {
      cache[author.slug] = { extract: null, url: null, thumbnail: null, fetchedAt: now };
      changed = true;
    } else if (!cached) {
      // Network failure: cache a short-lived negative entry so repeated
      // builds don't re-attempt every author every time.
      cache[author.slug] = { extract: null, url: null, thumbnail: null, fetchedAt: now };
      changed = true;
    }
  });

  if (changed) saveCache(cache);

  const result = {};
  for (const author of authors) {
    const entry = cache[author.slug];
    if (entry && entry.extract) {
      result[author.slug] = {
        extract: entry.extract,
        url: entry.url,
        thumbnail: entry.thumbnail,
      };
    }
  }
  return result;
};

// Exported for testing only.
module.exports._fetchBioWithRetry = fetchBioWithRetry;
module.exports._runLimited = runLimited;

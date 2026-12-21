// Shared author-normalization logic used by the booksByAuthor collection
// and the authorBios data file.

const { latestFinishedDate } = require("./reads.js");

const slugify = (str) =>
  str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// Turns whatever is in the `author` frontmatter into a clean array of names.
// Handles strings, arrays, and manga-style credits such as
// "Story by Haro Aso Art by Kotaro Takata" -> ["Haro Aso", "Kotaro Takata"]
function normaliseAuthors(raw) {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .flatMap((entry) =>
      String(entry).split(/\b(?:Story|Art|Illustrated|Written|Translated)\s+by\b|\s+&\s+|;/i),
    )
    .map((name) => name.trim())
    .filter(Boolean);
}

// Most frequent spelling wins; on a tie, prefer the one with accents/diacritics
function pickDisplayName(variants) {
  const accented = (s) => Number(/[^\x00-\x7F]/.test(s));
  return [...variants.entries()].sort(
    (a, b) => b[1] - a[1] || accented(b[0]) - accented(a[0]),
  )[0][0];
}

// Builds [{ name, slug, books[] }] from a list of books ({ slug, frontmatter }).
function getAuthors(books) {
  const authors = new Map();

  for (const book of books) {
    const seenInBook = new Set();

    for (const name of normaliseAuthors(book.frontmatter.author)) {
      const slug = slugify(name);
      if (!slug) continue;
      if (seenInBook.has(slug)) continue;
      seenInBook.add(slug);

      if (!authors.has(slug)) {
        authors.set(slug, { name, slug, books: [], variants: new Map() });
      }
      const entry = authors.get(slug);
      entry.variants.set(name, (entry.variants.get(name) || 0) + 1);
      entry.books.push(book);
    }
  }

  const byDateDesc = (a, b) =>
    (latestFinishedDate(b.frontmatter) || 0) - (latestFinishedDate(a.frontmatter) || 0);

  return [...authors.values()]
    .map(({ variants, ...a }) => ({
      ...a,
      name: pickDisplayName(variants),
      books: a.books.sort(byDateDesc),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { slugify, normaliseAuthors, pickDisplayName, getAuthors };

// booksByAuthor.js
// Builds a collection of { name, slug, books[] } objects, one per author.
// Each book keeps the same { slug, frontmatter } shape as the global `Books` data,
// so it can be passed straight to shelf-cover.njk.

const { slugify, normaliseAuthors, getAuthors } = require("./lib/authors.js");

// Prefer the global `Books` data (what shelf-cover.njk already expects).
// Fall back to the src/Books/*.md files if it isn't available.
function getBooks(collectionApi) {
  const all = collectionApi.getAll();
  const fromData = all.length && all[0].data && all[0].data.Books;
  if (Array.isArray(fromData) && fromData.length) return fromData;

  console.warn("[authors] global `Books` data not found; using src/Books/*.md");
  return collectionApi.getFilteredByGlob("src/Books/*.md").map((b) => {
    const { collections, page, eleventy, pkg, ...frontmatter } = b.data;
    return { slug: b.fileSlug, path: b.inputPath, frontmatter };
  });
}

module.exports = function (eleventyConfig) {
  // Filters, so templates link to author pages using exactly the same slugs
  eleventyConfig.addFilter("authorSlug", slugify);
  eleventyConfig.addFilter("authorList", (raw) =>
    normaliseAuthors(raw).map((name) => ({ name, slug: slugify(name) })),
  );

  eleventyConfig.addCollection("booksByAuthor", (collectionApi) => {
    const books = getBooks(collectionApi);
    const result = getAuthors(books);

    // Every slug must be unique, or Eleventy throws DuplicatePermalinkOutputError
    const counts = {};
    for (const a of result) counts[a.slug] = (counts[a.slug] || 0) + 1;
    for (const [slug, n] of Object.entries(counts)) {
      if (n > 1) console.error(`[authors] DUPLICATE slug "${slug}" x${n}`);
    }
    console.log(`[authors] ${result.length} author pages from ${books.length} books`);

    return result;
  });
};

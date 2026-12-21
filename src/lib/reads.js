// Shared reading-history logic for book entries.
// A book can carry a `history` list (oldest first) of { start_date, end_date, rating }.
// When history exists it replaces the top-level start_date/end_date/rating fields;
// otherwise the top-level fields are treated as a single read.

const asDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d;
};

function readsOf(frontmatter) {
  const fm = frontmatter || {};
  if (Array.isArray(fm.history) && fm.history.length) {
    return fm.history
      .filter((r) => r && (r.start_date || r.end_date || r.rating))
      .map((r) => ({
        start_date: asDate(r.start_date),
        end_date: asDate(r.end_date),
        rating: r.rating ?? null,
      }));
  }
  return [
    {
      start_date: asDate(fm.start_date),
      end_date: asDate(fm.end_date),
      rating: fm.rating ?? null,
    },
  ];
}

function finishedReads(frontmatter) {
  return readsOf(frontmatter).filter((r) => r.end_date);
}

function latestFinishedDate(frontmatter) {
  const finished = finishedReads(frontmatter);
  return finished.length ? finished[finished.length - 1].end_date : null;
}

function latestRating(frontmatter) {
  const rated = readsOf(frontmatter).filter((r) => r.rating);
  return rated.length ? rated[rated.length - 1].rating : 0;
}

module.exports = { readsOf, finishedReads, latestFinishedDate, latestRating };

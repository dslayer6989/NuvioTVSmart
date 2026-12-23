import { catalogSkipStep, catalogSupportsExtra } from "../../../core/addons/homeCatalogs.js";

// Search relevance helpers for this fork: the upstream search screen shows one
// unranked row per addon catalog and silently drops every catalog that fails or
// times out. These functions add a merged, locally ranked "Top Results" row,
// surface the sources that did not respond, and detect genre/theme queries
// (a query like "Documentary" also queries the genre-capable catalogs).

const DIACRITICS = /[\u0300-\u036f]/g;
const NON_WORD = /[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g;

export function normalizeSearchText(value) {
  let text = String(value || "");
  if (typeof text.normalize === "function") {
    text = text.normalize("NFKD").replace(DIACRITICS, "");
  }
  return text.toLowerCase().replace(NON_WORD, " ").trim();
}

// 0: exact title, 1: title starts with the query, 2: some title word starts
// with the query, 3: title contains the query, 4: no title match (the addon
// matched something else, like an alternate-language title).
export function titleMatchScore(query, title) {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return 4;
  const normalizedTitle = normalizeSearchText(title);
  if (!normalizedTitle) return 4;
  if (normalizedTitle === normalizedQuery) return 0;
  if (normalizedTitle.indexOf(normalizedQuery) === 0) return 1;
  const words = normalizedTitle.split(" ");
  if (words.some((word) => word.indexOf(normalizedQuery) === 0)) return 2;
  if (normalizedTitle.indexOf(normalizedQuery) !== -1) return 3;
  return 4;
}

function isAnimeCatalogType(type) {
  return String(type || "").toLowerCase().indexOf("anime") !== -1;
}

// Anime catalogs fuzzy-match loosely, which floods the results with titles the
// user did not ask for. Loose anime matches (score above word-prefix) rank one
// tier lower; exact and prefix matches are left untouched.
const GENRE_MATCH_SCORE = 3.5;
const NO_MATCH_SCORE = 4;

export function buildMergedSearchRow(pools = [], options = {}) {
  const query = String(options.query || "");
  if (!normalizeSearchText(query)) return null;

  const itemLimit = Number(options.itemLimit) || 14;
  // The row markup shows a See All card at 15+ items; a merged row has no
  // single catalog to see, so stay under that threshold.
  const cap = Math.min(14, Math.max(1, itemLimit));
  const title = String(options.title || "Top Results");

  const byId = new Map();
  const order = [];
  pools.forEach((pool) => {
    const genrePool = Boolean(pool?.genreMatch);
    const animePool = isAnimeCatalogType(pool?.type);
    const items = Array.isArray(pool?.items) ? pool.items : [];
    items.forEach((rawItem) => {
      const item = rawItem || {};
      const key = String(item.id || item.imdb_id || item.name || "");
      if (!key) return;
      const existing = byId.get(key);
      if (existing) {
        existing.occurrences += 1;
        return;
      }
      const stamped = Object.assign({}, item, {
        addonBaseUrl: item.addonBaseUrl || pool.addonBaseUrl || "",
        addonId: item.addonId || pool.addonId || "",
        addonName: item.addonName || pool.addonName || ""
      });
      const score = genrePool ? GENRE_MATCH_SCORE : titleMatchScore(query, stamped.name);
      byId.set(key, {
        item: stamped,
        score,
        animePool,
        occurrences: 1,
        firstSeen: order.length
      });
      order.push(key);
    });
  });

  const ranked = order
    .map((key) => byId.get(key))
    .map((entry) => ({
      entry,
      effectiveScore: entry.score + (entry.animePool && entry.score > 2 ? 1 : 0)
    }))
    .filter((wrapped) => wrapped.effectiveScore < NO_MATCH_SCORE)
    .sort((a, b) => {
      if (a.effectiveScore !== b.effectiveScore) return a.effectiveScore - b.effectiveScore;
      if (a.entry.occurrences !== b.entry.occurrences) return b.entry.occurrences - a.entry.occurrences;
      return a.entry.firstSeen - b.entry.firstSeen;
    })
    .slice(0, cap)
    .map((wrapped) => wrapped.entry.item);

  if (!ranked.length) return null;

  return {
    title,
    subtitle: "",
    type: "",
    merged: true,
    addonBaseUrl: "",
    addonId: "search-merged",
    addonName: "",
    catalogId: "search-merged-top-results",
    catalogName: title,
    nextSkip: 0,
    hasMore: false,
    initialItems: ranked,
    supportsSkip: false,
    skipStep: 100,
    items: ranked
  };
}

// A catalog that fails or times out is invisible in the upstream UI: it is
// dropped exactly like a catalog with no results. Collect them so the search
// screen can say which sources did not answer.
export function collectSearchSourceIssues(responses = []) {
  const issues = [];
  responses.forEach((entry) => {
    const result = entry?.result;
    if (!result || result.status === "success") return;
    const catalog = entry.catalog || {};
    const name = String(catalog.catalogName || catalog.catalogId || "Catalog").trim() || "Catalog";
    const reason = String(result.message || "") === "timeout" ? "timeout" : "error";
    if (issues.some((issue) => issue.name === name && issue.reason === reason)) return;
    issues.push({ name, reason });
    if (issues.length >= 6) return;
  });
  return issues;
}

// When the query names a genre that installed catalogs declare ("Documentary",
// "Horror", ...), also query those catalogs with the genre extra. Catalogs the
// search fan-out already queries (search + genre in one catalog) are skipped so
// no catalog is asked twice for the same query.
export function buildGenreSearchTargets(addons = [], query = "", searchTargets = []) {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];
  const searchedKeys = new Set(
    (Array.isArray(searchTargets) ? searchTargets : []).map((target) => `${target?.addonBaseUrl}|${target?.catalogId}`)
  );
  const targets = [];
  (Array.isArray(addons) ? addons : []).forEach((addon) => {
    (addon.catalogs || []).forEach((catalog) => {
      const key = `${addon.baseUrl}|${catalog.id}`;
      if (searchedKeys.has(key)) return;
      if (!catalogSupportsExtra(catalog, "genre")) return;
      const hasUnsupportedRequiredExtra = (catalog.extra || []).some(
        (extra) => extra?.isRequired && String(extra?.name || "") !== "genre"
      );
      if (hasUnsupportedRequiredExtra) return;
      const genreExtra = (catalog.extra || []).find((extra) => String(extra?.name || "") === "genre");
      const options = Array.isArray(genreExtra?.options) ? genreExtra.options : [];
      const match = options.find((option) => normalizeSearchText(option) === normalizedQuery);
      if (!match) return;
      targets.push({
        addonBaseUrl: addon.baseUrl,
        addonId: addon.id,
        addonName: addon.displayName,
        catalogId: catalog.id,
        catalogName: catalog.name,
        type: catalog.apiType,
        supportsSkip: catalogSupportsExtra(catalog, "skip"),
        skipStep: catalogSkipStep(catalog),
        genreExtra: String(match)
      });
    });
  });
  return targets;
}

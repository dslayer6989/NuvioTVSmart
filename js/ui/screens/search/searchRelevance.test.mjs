import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeSearchText,
  titleMatchScore,
  buildMergedSearchRow,
  collectSearchSourceIssues,
  buildGenreSearchTargets
} from "./searchRelevance.js";

test("normalizeSearchText lowercases, strips diacritics and punctuation", () => {
  assert.equal(normalizeSearchText("Chicago Med"), "chicago med");
  assert.equal(normalizeSearchText("Méd"), "med");
  assert.equal(normalizeSearchText("  The-Nightmare!!  "), "the nightmare");
  assert.equal(normalizeSearchText(""), "");
});

test("titleMatchScore ranks exact, prefix, word-prefix, contains and no match", () => {
  assert.equal(titleMatchScore("chicago med", "Chicago Med"), 0);
  assert.equal(titleMatchScore("med", "Medical Center"), 1);
  assert.equal(titleMatchScore("med", "Chicago Med"), 2);
  assert.equal(titleMatchScore("med", "Comedy Central"), 3);
  assert.equal(titleMatchScore("med", "The Bear"), 4);
  assert.equal(titleMatchScore("", "Anything"), 4);
});

test("buildMergedSearchRow merges pools, dedupes by id and ranks by title match", () => {
  const row = buildMergedSearchRow(
    [
      {
        type: "series",
        addonBaseUrl: "https://cinemeta",
        addonId: "cinemeta",
        addonName: "Cinemeta",
        items: [
          { id: "tt1", name: "Medici" },
          { id: "tt2", name: "Chicago Med" },
          { id: "tt3", name: "The Bear" }
        ]
      },
      {
        type: "anime.series",
        addonBaseUrl: "https://aiomd",
        addonId: "aiomd",
        addonName: "AIOMetadata",
        items: [
          { id: "tt2", name: "Chicago Med" },
          { id: "tt4", name: "Medaka Box" },
          { id: "tt5", name: "Fushigi na Kusuri" }
        ]
      }
    ],
    { query: "med", itemLimit: 18 }
  );
  assert.ok(row, "a merged row is built");
  const names = row.items.map((item) => item.name);
  // Prefix matches first ("Medaka" starts with "med"), then the word-prefix
  // match; the non-matching titles are dropped entirely.
  assert.deepEqual(names, ["Medici", "Medaka Box", "Chicago Med"]);
  assert.equal(row.items.length <= 14, true, "no See All card threshold");
  const chicago = row.items.find((item) => item.id === "tt2");
  assert.equal(chicago.addonBaseUrl, "https://cinemeta", "first source wins the stamp");
  assert.equal(row.catalogId, "search-merged-top-results");
  assert.equal(row.hasMore, false);
});

test("buildMergedSearchRow returns null when nothing matches the query", () => {
  const row = buildMergedSearchRow(
    [{ type: "movie", addonBaseUrl: "a", addonId: "a", addonName: "A", items: [{ id: "x", name: "Totally Different" }] }],
    { query: "med" }
  );
  assert.equal(row, null);
});

test("buildMergedSearchRow keeps anime title matches but drops loose anime noise", () => {
  const row = buildMergedSearchRow(
    [
      {
        type: "movie",
        addonBaseUrl: "a",
        addonId: "a",
        addonName: "A",
        items: [
          { id: "m1", name: "Mediocre Movie" },
          { id: "m2", name: "Comedy Duo" }
        ]
      },
      {
        type: "anime.movie",
        addonBaseUrl: "b",
        addonId: "b",
        addonName: "B",
        items: [
          { id: "a1", name: "Medaka Box" },
          { id: "a2", name: "Blamed for Nothing" }
        ]
      }
    ],
    { query: "med" }
  );
  assert.deepEqual(
    row.items.map((item) => item.name),
    ["Mediocre Movie", "Medaka Box", "Comedy Duo"],
    "the anime word-prefix match stays, but the anime item that only contains the query is dropped"
  );
});

test("buildMergedSearchRow places genre-matched items after title matches", () => {
  const row = buildMergedSearchRow(
    [
      {
        type: "series",
        addonBaseUrl: "a",
        addonId: "a",
        addonName: "A",
        items: [{ id: "d1", name: "Documentary Now" }]
      },
      {
        genreMatch: true,
        type: "series",
        addonBaseUrl: "b",
        addonId: "b",
        addonName: "B",
        items: [{ id: "d2", name: "Planet Earth" }]
      }
    ],
    { query: "documentary" }
  );
  assert.deepEqual(
    row.items.map((item) => item.name),
    ["Documentary Now", "Planet Earth"],
    "the genre result survives but ranks after the title match"
  );
});

test("collectSearchSourceIssues lists failures and timeouts only", () => {
  const issues = collectSearchSourceIssues([
    { catalog: { catalogName: "Movies" }, result: { status: "success", data: { items: [{ id: "x" }] } } },
    { catalog: { catalogName: "Slow Sports" }, result: { status: "error", message: "timeout" } },
    { catalog: { catalogId: "broken" }, result: { status: "error", message: "fetch_failed" } },
    { catalog: { catalogName: "Slow Sports" }, result: { status: "error", message: "timeout" } }
  ]);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0], { name: "Slow Sports", reason: "timeout" });
  assert.equal(issues[1].reason, "error");
});

test("buildGenreSearchTargets finds declared genres and skips already-searched catalogs", () => {
  const addons = [
    {
      baseUrl: "https://addon",
      id: "addon",
      displayName: "Addon",
      catalogs: [
        { id: "search.movies", name: "Movies", apiType: "movie", extra: [{ name: "search", isRequired: true }] },
        {
          id: "top",
          name: "Top",
          apiType: "movie",
          extra: [{ name: "search" }, { name: "genre", options: ["Horror", "Documentary"] }]
        },
        { id: "byYear", name: "By Year", apiType: "movie", extra: [{ name: "genre", isRequired: true }] }
      ]
    }
  ];
  const searchTargets = [
    { addonBaseUrl: "https://addon", catalogId: "search.movies" },
    { addonBaseUrl: "https://addon", catalogId: "top" }
  ];
  // "top" supports both search and genre, so the search fan-out already covers it.
  let targets = buildGenreSearchTargets(addons, "documentary", searchTargets);
  assert.deepEqual(targets, []);

  targets = buildGenreSearchTargets(addons, "documentary", [{ addonBaseUrl: "https://addon", catalogId: "search.movies" }]);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].catalogId, "top");
  assert.equal(targets[0].genreExtra, "Documentary");
  assert.equal(targets[0].type, "movie");

  assert.deepEqual(buildGenreSearchTargets(addons, "christmas", searchTargets), [], "undeclared themes match nothing");
});

import * as duckduckgo from "./duckduckgo.js";
import * as exa from "./exa-mcp.js";
import * as firecrawl from "./firecrawl.js";
import * as hackernews from "./hackernews.js";
import * as jina from "./jina.js";
import * as keenable from "./keenable.js";
import * as sofya from "./sofya.js";
import * as startpage from "./startpage.js";

export const webAdapters = new Map([
  ["duckduckgo", duckduckgo],
  ["exa-mcp", exa],
  ["firecrawl", { search: firecrawl.search }],
  ["firecrawl-free", firecrawl],
  ["hackernews", hackernews],
  ["jina-reader", { search: jina.search }],
  ["jina-reader-free", { fetchPage: jina.fetchPage }],
  ["keenable", keenable],
  ["keenable-api", keenable],
  ["sofya", sofya],
  ["startpage", startpage],
]);

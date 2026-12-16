import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestWeb } from "../../open-sse/handlers/web/request.js";
import { search as duckduckgoSearch } from "../../open-sse/handlers/web/duckduckgo.js";
import { search as startpageSearch } from "../../open-sse/handlers/web/startpage.js";
import duckduckgo from "../../open-sse/providers/registry/duckduckgo.js";
import startpage from "../../open-sse/providers/registry/startpage.js";

vi.mock("../../open-sse/handlers/web/request.js", () => ({ requestWeb: vi.fn() }));

const ddgPage = `<html><body>
  <div class="result results_links web-result">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1%26y%3D2&rut=abc">Example <b>One</b></a></h2>
    <a class="result__snippet" href="https://example.com/a">First &amp; <b>best</b>.</a>
  </div>
  <div class="result results_links web-result">
    <h2 class="result__title"><a class="result__a" href="https://example.org/two">Second</a></h2>
    <div class="result__snippet">Second <i>snippet</i> &#x27;quoted&#x27;.</div>
  </div>
</body></html>`;

const startpageHome = `<html><body><form action="/sp/search">
  <input type="hidden" name="sc" value="token123">
</form></body></html>`;

const startpagePage = `<html><body>
  <div class="result css-x">
    <div class="upper"><a class="result-title result-link css-y" href="https://example.com/a"><style>.css-y{color:red}</style><h2 class="wgl-title">Example <b>One</b></h2></a></div>
    <p class="description css-z">First &amp; <b>best</b>.</p>
  </div>
  <div class="result css-x">
    <a class="result-link" href="https://example.org/two"><h2>Second</h2></a>
    <p class="description">Second <i>snippet</i> &#x27;quoted&#x27;.</p>
  </div>
  <div class="result css-x">
    <a class="result-link" href="javascript:alert(1)"><h2>Bad scheme</h2></a>
    <a class="result-link" href="https://www.startpage.com/private"><h2>Internal</h2></a>
  </div>
</body></html>`;

const ddgParams = { query: "example domain", providerConfig: duckduckgo.searchConfig };
const spParams = { query: "example domain", providerConfig: startpage.searchConfig };
const secondResult = { title: "Second", url: "https://example.org/two", snippet: "Second snippet 'quoted'." };

beforeEach(() => requestWeb.mockReset());

describe("DuckDuckGo HTML search", () => {
  it("POSTs the no-JS form and slices decoded organic results", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: ddgPage });
    const result = await duckduckgoSearch({ ...ddgParams, offset: 1, maxResults: 1 });
    expect(result).toEqual({ success: true, data: { results: [secondResult] } });
    expect(requestWeb).toHaveBeenCalledOnce();
    const [url, init, , format] = requestWeb.mock.calls[0];
    expect(url).toBe("https://html.duckduckgo.com/html/");
    expect(init.method).toBe("POST");
    expect(new URLSearchParams(init.body).toString()).toBe("q=example+domain&b=");
    expect(format).toBe("text");
  });

  it("unwraps a result redirect and decodes inline markup", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: ddgPage });
    const result = await duckduckgoSearch({ ...ddgParams, maxResults: 2 });
    expect(result.data.results[0]).toEqual({
      title: "Example One",
      url: "https://example.com/a?x=1&y=2",
      snippet: "First & best.",
    });
    expect(result.data.results[1]).toEqual(secondResult);
  });

  it("maps a bot challenge to 429 without replaying or retrying", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: '<html><div class="anomaly-modal">bots use DuckDuckGo too</div></html>' });
    expect(await duckduckgoSearch(ddgParams)).toMatchObject({ success: false, status: 429 });
    expect(requestWeb).toHaveBeenCalledOnce();
  });

  it("rejects malformed HTML and propagates transport failures unchanged", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: "not html" });
    expect(await duckduckgoSearch(ddgParams)).toMatchObject({ success: false, status: 502 });

    const failure = { success: false, status: 503, error: "upstream unavailable", retryAfter: "30" };
    requestWeb.mockResolvedValueOnce(failure);
    expect(await duckduckgoSearch(ddgParams)).toBe(failure);
    expect(requestWeb).toHaveBeenCalledTimes(2);
  });
  it("distinguishes a no-results message from a broken HTML page", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: '<html><div class="no-results__message">No hits</div></html>' });
    expect(await duckduckgoSearch(ddgParams)).toMatchObject({ success: true, data: { results: [] } });
    requestWeb.mockResolvedValueOnce({ success: true, data: '<html>Service unavailable</html>' });
    expect(await duckduckgoSearch(ddgParams)).toMatchObject({ success: false, status: 502 });
  });
});

describe("Startpage form-token search", () => {
  it("fetches the homepage token, POSTs the form, and slices results", async () => {
    requestWeb
      .mockResolvedValueOnce({ success: true, data: startpageHome })
      .mockResolvedValueOnce({ success: true, data: startpagePage });
    const result = await startpageSearch({ ...spParams, offset: 1, maxResults: 1 });
    expect(result).toEqual({ success: true, data: { results: [secondResult] } });
    expect(requestWeb).toHaveBeenCalledTimes(2);

    const [homeUrl, homeInit] = requestWeb.mock.calls[0];
    expect(homeUrl).toBe("https://www.startpage.com/");
    expect(homeInit).toMatchObject({ method: "GET" });

    const [searchUrl, searchInit, , format] = requestWeb.mock.calls[1];
    expect(searchUrl).toBe("https://www.startpage.com/sp/search");
    expect(searchInit.method).toBe("POST");
    expect(new URLSearchParams(searchInit.body).toString()).toBe("query=example+domain&sc=token123");
    expect(searchInit.headers.Referer).toBe("https://www.startpage.com/");
    expect(format).toBe("text");
  });

  it("keeps only the first valid external result set and rejects internal URLs", async () => {
    requestWeb
      .mockResolvedValueOnce({ success: true, data: startpageHome })
      .mockResolvedValueOnce({ success: true, data: startpagePage });
    const result = await startpageSearch({ ...spParams, maxResults: 10 });
    expect(result.data.results).toEqual([
      { title: "Example One", url: "https://example.com/a", snippet: "First & best." },
      secondResult,
    ]);
  });

  it("stops before submitting the query when Startpage serves a browser challenge", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: '<script id="anubis_challenge">{}</script>' });
    expect(await startpageSearch(spParams)).toMatchObject({ success: false, status: 429 });
    expect(requestWeb).toHaveBeenCalledOnce();
  });

  it("maps the search challenge shell to 429", async () => {
    requestWeb
      .mockResolvedValueOnce({ success: true, data: startpageHome })
      .mockResolvedValueOnce({ success: true, data: '<html><body><div class="component---src-pages-captcha"></div></body></html>' });
    expect(await startpageSearch(spParams)).toMatchObject({ success: false, status: 429 });
    expect(requestWeb).toHaveBeenCalledTimes(2);
  });

  it("rejects a missing homepage token without falling back to a direct query", async () => {
    requestWeb.mockResolvedValueOnce({ success: true, data: "<html><body>no form</body></html>" });
    expect(await startpageSearch(spParams)).toMatchObject({ success: false, status: 502 });
    expect(requestWeb).toHaveBeenCalledOnce();
  });

  it("propagates homepage failures unchanged and rejects malformed search HTML", async () => {
    const failure = { success: false, status: 429, error: "upstream rate limit", retryAfter: "60" };
    requestWeb.mockResolvedValueOnce(failure);
    expect(await startpageSearch(spParams)).toBe(failure);

    requestWeb.mockResolvedValueOnce({ success: true, data: startpageHome });
    requestWeb.mockResolvedValueOnce({ success: true, data: "not html" });
    expect(await startpageSearch(spParams)).toMatchObject({ success: false, status: 502 });
    expect(requestWeb).toHaveBeenCalledTimes(3);
  });
});


// Next can skip Proxy for on-demand revalidation. No external client, including
// a loopback reverse proxy, may initiate framework-internal requests (#6348).
function stripNextHeaders(headers) {
  delete headers["x-prerender-revalidate"];
  delete headers["x-prerender-revalidate-if-generated"];
  delete headers["x-middleware-subrequest"];
  delete headers["x-middleware-subrequest-id"];
}

module.exports = { stripNextHeaders };

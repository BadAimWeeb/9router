import { Row, MEDIA_FIELD_CLASS } from "./exampleShared";

const placesId = "places.search";
const placesArgs = JSON.stringify({ query: "museums", location: { near: "London", country_code: "GB" }, mode: "fast" }, null, 2);

export function parallelSearchDefaults(search) {
  return { search_type: "web", mode: "fast", max_results: search.defaultMaxResults, offset: 0, vertical_id: placesId, args: placesArgs };
}

export function parallelSearchRequest(search, values, query) {
  const { search_type, mode, max_results, offset, vertical_id, args } = values;
  if (search_type === "vertical") {
    if (!vertical_id.trim()) return { error: "Enter a vertical ID." };
    let parsed;
    try { parsed = JSON.parse(args); } catch { /* Report syntax and shape errors together. */ }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: "Arguments must be a JSON object." };
    return { body: { search_type, vertical_id: vertical_id.trim(), arguments: parsed } };
  }
  const body = { search_type, query };
  if (search_type === "verticals") return { body };
  if (max_results !== "" && (!Number.isInteger(max_results) || max_results < 1 || max_results > search.maxMaxResults)) {
    return { error: `Max results must be a whole number from 1 to ${search.maxMaxResults}.` };
  }
  if (offset !== "" && (!Number.isInteger(offset) || offset < 0 || offset >= search.maxMaxResults)) {
    return { error: `Offset must be a whole number from 0 to ${search.maxMaxResults - 1}.` };
  }
  if (max_results !== "") body.max_results = max_results;
  if (offset !== "") body.offset = offset;
  if (search.modes[search_type].includes(mode)) body.mode = mode;
  return { body };
}

export function ParallelSearchFields({ search, values, update, input, setInput, paid }) {
  const { search_type, vertical_id, args, vertical } = values;
  const modes = search.modes[search_type];
  return (
    <>
      <Row label="Type">
        <select className={MEDIA_FIELD_CLASS} value={search_type} onChange={(e) => update({ search_type: e.target.value, mode: "fast" })}>
          {search.searchTypes.map(type => <option key={type} value={type}>{type}</option>)}
        </select>
      </Row>
      {search_type === "vertical" ? (
        <>
          <Row label="Vertical ID">
            <input className={`${MEDIA_FIELD_CLASS} font-mono`} value={vertical_id} onChange={(e) => update({ vertical_id: e.target.value })} />
          </Row>
          {vertical?.id === vertical_id.trim() && (
            <details className="text-xs text-text-muted" open>
              <summary className="cursor-pointer">Input schema for {vertical.id}</summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(vertical.input_schema, null, 2)}</pre>
            </details>
          )}
          <Row label="Arguments">
            <textarea className={`${MEDIA_FIELD_CLASS} font-mono`} rows={8} spellCheck={false} value={args} onChange={(e) => update({ args: e.target.value })} />
          </Row>
          <p className="text-xs text-text-muted">Use a JSON object matching the input schema. Include mode here if supported{paid ? "." : " (fast only)."}</p>
        </>
      ) : (
        <Row label="Query">
          <input className={MEDIA_FIELD_CLASS} value={input} onChange={(e) => setInput(e.target.value)} placeholder="Museums in London" />
        </Row>
      )}
      {search_type === "verticals" && <p className="text-xs text-text-muted">Describe what you need, then run to find verticals and inspect their input schemas.</p>}
      {modes && (
        <>
          <Row label="Mode">
            <select className={MEDIA_FIELD_CLASS} value={values.mode} onChange={(e) => update({ mode: e.target.value })}>
              {modes.map(mode => <option key={mode} value={mode}>{mode}</option>)}
            </select>
          </Row>
          <Row label="Max results">
            <input className={MEDIA_FIELD_CLASS} type="number" min={1} max={search.maxMaxResults} value={values.max_results} onChange={(e) => update({ max_results: e.target.value === "" ? "" : Number(e.target.value) })} />
          </Row>
          <Row label="Offset">
            <input className={MEDIA_FIELD_CLASS} type="number" min={0} max={search.maxMaxResults - 1} value={values.offset} onChange={(e) => update({ offset: e.target.value === "" ? "" : Number(e.target.value) })} />
          </Row>
        </>
      )}
      {paid && <p className="text-xs text-amber-700 dark:text-amber-400">This example uses your paid Parallel connection. Running a request may incur charges.</p>}
    </>
  );
}

export function ParallelSearchPreview({ data, onSelect, query, paid }) {
  if (Array.isArray(data.verticals)) {
    return (
      <div className="mb-2 grid gap-2 max-h-72 overflow-y-auto">
        {!data.verticals.length && <p className="text-sm text-text-muted">No verticals found. Try a broader query.</p>}
        {data.verticals.map(vertical => (
          <div className="rounded-lg border border-border p-3 text-sm" key={vertical.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <code className="break-all">{vertical.id}</code>
              {vertical.input_schema ? <button type="button" className="text-primary hover:underline" onClick={() => {
                const args = vertical.id === placesId
                  ? placesArgs
                  : JSON.stringify(vertical.input_schema?.properties?.query ? { query } : {}, null, 2);
                onSelect({ search_type: "vertical", vertical_id: vertical.id, args, vertical });
              }}>Use vertical</button> : <span className="text-xs text-text-muted">Refine your query to request this schema.</span>}
            </div>
            <p className="text-xs text-text-muted">{vertical.description}</p>
            {paid && vertical.price_per_call_usd && <p className="text-xs">Price per call: {Object.entries(vertical.price_per_call_usd).map(([tier, cost]) => `${tier}: $${cost}`).join(", ")}</p>}
          </div>
        ))}
      </div>
    );
  }
  if (!Array.isArray(data.results)) return null;
  return (
    <div className="mb-2 grid gap-2 text-sm">
      {data.results.slice(0, 3).map((item, index) => {
        const url = item?.metadata?.image_url || item?.url;
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
        return (
          <div key={index} className="min-w-0">
            <a className="text-primary hover:underline break-all" href={url} target="_blank" rel="noreferrer">{typeof item.title === "string" && item.title ? item.title : url}</a>
            {item.metadata?.image_url && <a className="ml-2 text-xs underline" href={item.url} target="_blank" rel="noreferrer">Source page</a>}
            {typeof item.snippet === "string" && <p className="line-clamp-2 text-xs text-text-muted">{item.snippet}</p>}
          </div>
        );
      })}
    </div>
  );
}

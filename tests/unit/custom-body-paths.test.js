import { expect, it } from "vitest";
import { mergeCustomBody } from "open-sse/utils/customBody.js";

it("updates nested fields without losing siblings or mutating inputs", () => {
  const body = { metadata: { keep: true, region: "old" }, messages: [{ content: "old", role: "user" }] };
  const result = mergeCustomBody(body, { "metadata.region": "new", "messages.0.content": "new" });
  expect(result).toEqual({ metadata: { keep: true, region: "new" }, messages: [{ content: "new", role: "user" }] });
  expect(body.metadata.region).toBe("old");
  expect(body.messages[0].content).toBe("old");
});

it("decodes escaped dots and backslashes in JSON keys", () => {
  const custom = JSON.parse(String.raw`{"literal\\.key.child\\\\key":1,"trailing\\":2}`);
  expect(mergeCustomBody({}, custom)).toEqual({ "literal.key": { "child\\key": 1 }, "trailing\\": 2 });
});

it("applies conflicting paths in entry order without mutating configured objects", () => {
  const custom = { metadata: { keep: true }, "metadata.region": "new" };
  expect(mergeCustomBody({}, custom)).toEqual({ metadata: { keep: true, region: "new" } });
  expect(custom.metadata).toEqual({ keep: true });
  expect(mergeCustomBody({}, { "metadata.region": "new", metadata: { replace: true } })).toEqual({ metadata: { replace: true } });
});

it("treats prototype names as own JSON fields without prototype pollution", () => {
  const result = mergeCustomBody({}, JSON.parse('{"__proto__.polluted":true,"constructor.prototype.polluted":true}'));
  expect(Object.hasOwn(result, "__proto__")).toBe(true);
  expect(result.__proto__).toEqual({ polluted: true });
  expect({}.polluted).toBeUndefined();
});

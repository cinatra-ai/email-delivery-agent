// The real send cannot be confirmed in a run in which no test email was sent.
// The send card stands in front of the step `send`, so a run that cannot reach
// `send` cannot show it. Reads the control-flow graph: with the test cut out at
// any one of its points, `send` must be out of reach.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const flow = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
const nodes = flow.$referenced_components;
const edges = flow.control_flow_connections.map((e) => ({
  from: e.from_node.$component_ref,
  to: e.to_node.$component_ref,
  branch: e.from_branch ?? null,
}));

function reachesSend(isCut) {
  const seen = new Set();
  const open = ["start"];
  while (open.length > 0) {
    const at = open.pop();
    if (seen.has(at)) continue;
    seen.add(at);
    for (const e of edges) if (e.from === at && !isCut(e)) open.push(e.to);
  }
  return seen.has("send");
}

test("the flow reaches the send at all", () => {
  assert.equal(reachesSend(() => false), true);
});

for (const step of ["test_address_gate", "test_send", "test_items_used", "test_confirm_gate"]) {
  test(`no path reaches the send without ${step}`, () => {
    assert.equal(reachesSend((e) => e.to === step), false);
  });
}

for (const branch of ["test_address_branch", "test_sent_branch", "test_confirm_branch"]) {
  test(`only the ok answer of ${branch} leads to the send`, () => {
    assert.equal(reachesSend((e) => e.from === branch && e.branch === "ok"), false);
    assert.deepEqual(nodes[branch].mapping, { ok: "ok" });
  });
}

test("the test send has its own release card, and the record read is of that step", () => {
  assert.equal(nodes.test_send.metadata.cinatra.publishes, true);
  assert.deepEqual(nodes.test_send.metadata.cinatra.tools, ["email_send"]);
  assert.equal(nodes.test_items_used.data.input.stepId, "test_send");
});

test("the steps say which email is the test and where the others are listed", () => {
  for (const step of ["test_address_gate", "test_send", "test_confirm_gate"]) {
    const text = nodes[step].metadata.cinatra.description;
    assert.match(text, /the first approved email/);
    assert.match(text, /listed on the send card/);
  }
});

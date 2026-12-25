// Lifecycle D W6 — this agent's declared state, asserted on the shipped
// manifest and the shipped service description.
//
// The declaration key: a dependency is a required `kind: "artifact"` entry in
// `cinatra.dependencies`; produces is `cinatra.produces` on the manifest, which
// is the only authority the host compiler reads; a binding is an end-node
// output's `cinatra.artifact` block. A produces mirror carried in the service
// description is optional, and when present must agree entry for entry with the
// manifest — the compiler refuses a mirror that disagrees.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const cinatra = pkg.cinatra ?? {};
const components = oas.$referenced_components ?? {};

const artifactDependencies = (cinatra.dependencies ?? []).filter(
  (d) => d.kind === "artifact",
);
const bindings = [];
for (const [id, comp] of Object.entries(components)) {
  if (comp?.component_type !== "EndNode") continue;
  for (const out of comp.outputs ?? []) {
    const binding = out?.cinatra?.artifact;
    if (binding) bindings.push({ node: id, output: out.title, binding });
  }
}
function approvalNodes(value, found = []) {
  if (Array.isArray(value)) {
    for (const v of value) approvalNodes(v, found);
  } else if (value && typeof value === "object") {
    if (value.metadata?.cinatra?.requiresApproval === true) found.push(value.id ?? "(anonymous)");
    for (const v of Object.values(value)) approvalNodes(v, found);
  }
  return found;
}
function startMeta() {
  for (const comp of Object.values(components)) {
    if (comp?.component_type === "StartNode") return comp;
  }
  throw new Error("no StartNode");
}

test("the produces mirror agrees with the manifest, entry for entry", () => {
  const mirror = oas.metadata?.cinatra?.produces;
  if (mirror === undefined) return;
  assert.deepEqual(mirror, cinatra.produces ?? []);
});

test("no start-node input is listed as both required and hidden", () => {
  const meta = startMeta().metadata?.cinatra ?? {};
  const hidden = new Set(meta.hidden ?? []);
  assert.deepEqual((meta.required ?? []).filter((t) => hidden.has(t)), []);
});

test("the manifest claims a gate only when the flow has one", () => {
  const claimed = cinatra.hasApprovalGates === true;
  const real = approvalNodes(oas).length > 0;
  if (claimed) assert.equal(real, true);
});

const EMAIL = "@cinatra-ai/email-artifacts";

test("6a — the agent declares the body kind it READS, as a consumer edge", () => {
  const edge = artifactDependencies.find((d) => d.packageName === EMAIL);
  assert.ok(edge, "no artifact dependency on " + EMAIL);
  assert.equal(edge.requirement, "required");
  assert.equal(edge.edgeType, "runtime");
  assert.equal(edge.kind, "artifact");
  assert.equal(edge.versionConstraint.kind, "semver-range");
});

test("6a — a consumer edge produces nothing and binds nothing", () => {
  assert.equal(cinatra.produces, undefined);
  assert.deepEqual(bindings, []);
});

// The send is an external write: the application stops the run in front of it
// and shows its publish card; no step of the flow approves the send. The flow's
// pauses of its own are three input steps: the choice of the sending address,
// reached only when the calling agent handed in no sender (cinatra-ai/cinatra#6461),
// the address of the test email, and the question whether that email arrived and
// is right (cinatra-ai/cinatra#4860).
const PAUSES = ["sender_gate", "test_address_gate", "test_confirm_gate"];
test("6a — the publish card holds the test send and the send; the agent's three pauses are the sender choice, the test address and the question about the test email, all input steps", () => {
  for (const id of ["test_send", "send"]) {
    assert.equal(components[id].metadata.cinatra.publishes, true, id);
    assert.equal(components[id].metadata.cinatra.requiresApproval, false, id);
  }
  assert.deepEqual(approvalNodes(oas).sort(), PAUSES);
  for (const id of PAUSES) assert.equal(components[id].component_type, "InputMessageNode", id);
  assert.equal(components.sender_gate.metadata.cinatra.choice.rowsFrom, "senders");
  assert.deepEqual(Object.keys(components.test_address_gate.metadata.cinatra.inputMessageSchema.properties), ["userResponse"]);
  assert.equal(components.test_confirm_gate.metadata.cinatra.choice.rowsFrom, "testAnswers");
  assert.equal(cinatra.hasApprovalGates, true);
});

// 6d — every pause an agent has is declared and every declared pause exists.
// The send renderer is the screen the send step carries, not a hold: the run
// never stops on it, so declaring it as a pause promised a stop that never
// comes. The application draws the three pauses from what each declares: two
// choices and one plain field; the flow lists no screen of its own.
test("6d — the declared pauses are exactly the pauses the flow has: the sender choice, the test address and the question about the test email", () => {
  assert.equal(Object.hasOwn(oas.metadata.cinatra, "hitlScreens"), false);
  assert.deepEqual(approvalNodes(oas).sort(), PAUSES);
});

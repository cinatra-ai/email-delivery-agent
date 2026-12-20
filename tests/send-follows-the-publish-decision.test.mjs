// ---------------------------------------------------------------------------
// The send follows the publish decision - zero-dependency, runs under
// `node --test tests/*.test.mjs`. cinatra-ai/cinatra#3745 (the pack's side)
// and cinatra-ai/cinatra#3089.
//
// A run of this agent sends mail on a person's behalf. Sending an email is an
// external write, so the application stops the run in front of the step that
// declares `metadata.cinatra.publishes: true` and shows its publish card; the
// person decides there, an affirmative decision continues to the step and
// every other outcome ends the run. The application admits the step's send
// call only together with that decision, used once. It offers a step only the
// tools its flow declares for it. This suite pins what the FLOW itself owes
// that rule, over cinatra/oas.json:
//
//   1. The send step is the flow's one publishing step, a top-level node, and
//      the flow draws no confirmation of its own: no root screen is listed and
//      the send step asks for no approval of its own. The one step that waits
//      for a person is an input step, the choice of the sending address, reached
//      only when the calling agent handed in no sender (cinatra-ai/cinatra#6461).
//   2. The send step is reached only along the one path start, sender check,
//      filing, read, send, and only on the ok branch of the read's last check;
//      the read's four checks are the only steps after the sender check that
//      branch, each to its next step on ok and otherwise to a run_refuse that
//      ends the run (cinatra-ai/cinatra#5107);
//      after the send the host read and then the closing statement run. The
//      send is the flow's one model step: every step in front of it is a
//      model-free passthrough call, template, jq check or branch, so a run
//      reaches the publish card without handing a record of the campaign to a
//      model.
//   3. The send step is a model step on the model bridge (cinatra#4860) that
//      declares email_send as its one tool and calls it once per approved
//      email with the email's two ids. The model is given those two ids of
//      each approved email and nothing else; the host fills the address, the
//      subject and the text of each call from the released decision. The step
//      after it is a fixed passthrough call of the host's
//      run_decision_items_used with the send step's id.
//      The suite reads the tool names every step's call data carries against
//      explicit lists: a name that is not on a list fails, so a tool added to
//      any step turns the suite red until the list names it. No step names the
//      former send start, and the manifest consumes exactly the two primitives
//      the send and the host read call (the read's generic host tools,
//      objects_read, artifact_content_read and run_refuse, are the
//      passthrough's own and are not consumed primitives).
//
// Each test names the change that turns it red.
//
// Known limits
//   - A tool name is read as a snake_case word (it has an underscore) or as
//     a name followed directly by "(". A tool named by one plain word with no
//     parenthesis in the text is not seen. Every tool of this flow's
//     vocabulary has an underscore.
//   - Only the call data of ApiNode steps is read. A tool named in another
//     kind of step is not seen.
//   - The flow is read as its root flow. It has no nested flow today; a
//     FlowNode or Flow component fails the first test.
//   - The copy of the host's declaration reader below is checked against its
//     rule as the PR describes it, not against the host's source.
//   - The stop in front of the publishing step and the single use of the
//     decision are the application's; this suite pins only the declarations
//     the application reads.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const oas = readJson("cinatra/oas.json");
const pkg = readJson("package.json");

/** The steps of the recipient filing, in their order on the road. */
const FILE_STEPS = Object.freeze([
  "file_ref_wrap", "file_ref", "file_ref_branch", "file_ref_refuse", "file_ref_refused",
  "read_file_list", "file_list_wrap", "file_list", "file_list_branch", "file_list_refuse", "file_list_refused",
  "file_recipients",
]);
/** The steps of the read, in their order on the road. */
const READ_STEPS = Object.freeze([
  "send_inputs_wrap", "send_inputs", "send_inputs_branch", "send_inputs_refuse", "send_inputs_refused",
  "read_send_list", "send_list_wrap", "send_list", "send_list_branch", "send_list_refuse", "send_list_refused",
  "read_send_bundle", "send_join_wrap", "send_join", "send_join_branch", "send_join_refuse", "send_join_refused",
  "read_send_bodies", "resolve_send_wrap", "resolve_send", "resolve_send_branch", "resolve_send_refuse", "resolve_send_refused",
]);
/** The steps that settle the sender (cinatra-ai/cinatra#6461), in their order on the road. */
const SENDER_STEPS = Object.freeze([
  "sender_given_wrap", "sender_given", "sender_given_branch", "sender_list", "sender_rows_wrap", "sender_rows",
  "sender_rows_branch", "sender_gate", "sender_wrap", "sender_value", "sender_branch", "sender_refuse", "sender_refused",
]);
/** The four checks, each with the step its ok branch goes on to. */
const CHECKS = Object.freeze([
  ["send_inputs", "read_send_list"],
  ["send_list", "read_send_bundle"],
  ["send_join", "read_send_bodies"],
  ["resolve_send", "send"],
]);

const refOf = (r) => r?.$component_ref;
const steps = oas.$referenced_components;
const nodeIds = (oas.nodes ?? []).map(refOf);
const edges = (oas.control_flow_connections ?? []).map((e) => ({
  from: refOf(e.from_node),
  to: refOf(e.to_node),
  branch: e.from_branch,
}));

// The filing: generic steps (cinatra-ai/cinatra#5278); FILING is its save, FILE_CHECK the check every road to the
// send passes (an empty list has nothing to save and goes on to the read).
const FILING = "file_recipients";
const FILE_CHECK = "file_list";
// The read of what the send mails: generic steps (cinatra-ai/cinatra#5107); resolve_send is its last check, whose
// outputs the send takes, and READ_FIRST the step the filing goes on to.
const READ = "resolve_send";
const READ_FIRST = "send_inputs_wrap";
const READ_CALLS = READ_STEPS.filter((id) => steps[id]?.component_type === "ApiNode");
const SEND = "send";
const SUMMARY = "delivery_summary";
const USED = "read_items_used";
const SEND_TOOL = "email_send";
const HOST_READ = "run_decision_items_used";
const SENDER_READ = "email_sender_addresses_list";
const FORMER_SEND_TOOLS = ["email_outreach_send_initial_start", "email_outreach_send_initial_status", "email_outreach_send_initial_cancel"];

const into = (id) => edges.filter((e) => e.to === id);
const outOf = (id) => edges.filter((e) => e.from === id);
function reach(without = null) {
  const seen = new Set();
  const todo = [refOf(oas.start_node)];
  while (todo.length) {
    const id = todo.pop();
    if (id === without || seen.has(id)) continue;
    seen.add(id);
    for (const e of outOf(id)) todo.push(e.to);
  }
  return seen;
}

/** Every object in a value that holds the given key, at any depth. */
function holders(value, key, found = []) {
  if (Array.isArray(value)) for (const v of value) holders(v, key, found);
  else if (value && typeof value === "object") {
    if (Object.hasOwn(value, key)) found.push(value);
    for (const v of Object.values(value)) holders(v, key, found);
  }
  return found;
}

test("the flow is one flat graph whose steps are the ones this suite names", () => {
  assert.deepEqual([...nodeIds].sort(), Object.keys(steps).sort(), "a component is not a node of the flow, or a node has no component");
  assert.ok(nodeIds.includes(refOf(oas.start_node)), "the start node is not a node of the flow");
  for (const e of edges) {
    assert.ok(nodeIds.includes(e.from) && nodeIds.includes(e.to), `an edge has an end that is not a node: ${e.from} -> ${e.to}`);
  }
  assert.deepEqual(
    Object.values(steps).filter((c) => c.component_type === "Flow" || c.component_type === "FlowNode"),
    [],
    "the flow nests a flow, which this suite does not read",
  );
  assert.deepEqual([...nodeIds].sort(), ["delivery_summary", "end", ...SENDER_STEPS, ...FILE_STEPS, ...READ_STEPS, SEND, USED, "start"].sort());
  assert.equal(steps[FILING].component_type, "ApiNode");
  assert.equal(steps[READ].component_type, "PluginExtractNode");
  for (const id of READ_CALLS) assert.match(steps[id].url, /\/api\/agents\/passthrough$/, id);
  assert.equal(steps[SEND].component_type, "ApiNode");
  assert.equal(steps[SUMMARY].component_type, "OutputMessageNode");
  assert.equal(steps[SEND].url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
  assert.equal(steps[USED].component_type, "ApiNode");
  assert.match(steps[USED].url, /\/api\/agents\/passthrough$/);
  assert.match(steps[FILING].url, /\/api\/agents\/passthrough$/);
});

test("the send step is the only step of the flow with the send risk class", () => {
  const sending = Object.entries(steps)
    .filter(([, c]) => c.metadata?.cinatra?.riskClass === "email_send")
    .map(([id]) => id);
  assert.deepEqual(sending, [SEND]);
});

test("the send step is the flow's one publishing step, a top-level node (red: publishes moved, removed or added elsewhere)", () => {
  const publishing = holders(oas, "metadata")
    .filter((c) => c.metadata?.cinatra && Object.hasOwn(c.metadata.cinatra, "publishes"))
    .map((c) => [c.id, c.metadata.cinatra.publishes]);
  assert.deepEqual(publishing.filter(([, v]) => v === true).map(([id]) => id), [SEND]);
  assert.equal(steps[SEND].metadata.cinatra.publishes, true);
  assert.ok(nodeIds.includes(SEND), "the publishing step is not a top-level node");
  assert.equal(steps[SEND].id, SEND, "the host keys the decision by the step's id");
  assert.equal(Object.hasOwn(oas.metadata?.cinatra ?? {}, "publishes"), false, "the flow root declares publishes");
  // Every other step that can reach a connector declares that it makes no external write, or is read-only.
  assert.equal(steps[FILING].metadata.cinatra.publishes, false);
  assert.equal(steps[READ].metadata.cinatra.publishes, false);
  assert.equal(steps[READ].metadata.cinatra.riskClass, "read_only");
  assert.equal(steps[USED].metadata.cinatra.publishes, false);
  assert.equal(steps[USED].metadata.cinatra.riskClass, "read_only");
});

test("the flow names no screen of its own for the send or for the sender choice (red: a renderer, a surface id or an input renderer anywhere in the flow)", () => {
  // The send is shown by the application's publish card from the card rows below, and the sender choice is drawn by
  // the application from the choice it declares; the flow names no component for either.
  assert.deepEqual(holders(oas, "renderer"), [], "a component names a renderer");
  assert.deepEqual(holders(oas, "a2uiSurfaceId"), [], "a component names an A2UI surface");
  assert.deepEqual(holders(oas, "inputRenderers"), [], "a start step names a renderer for an input");
  assert.equal(Object.hasOwn(steps[SEND].metadata.cinatra, "renderer"), false, "the send names a renderer");
  assert.equal(Object.hasOwn(steps[SEND].metadata.cinatra, "a2uiSurfaceId"), false, "the send names an A2UI surface");
  const start = Object.values(steps).find((c) => c.component_type === "StartNode");
  assert.equal(Object.hasOwn(start.metadata.cinatra, "inputRenderers"), false, "the start names an input renderer");
  // The sender is handed in by the calling agent, else picked in the flow's own choice: no start input is asked.
  assert.equal(Object.hasOwn(start.metadata.cinatra, "required"), false, "the start asks a person for an input");
  assert.ok(start.metadata.cinatra.hidden.includes("senderEmail"), "the sender is not a hidden input");
});

test("the flow draws no confirmation of its own; its one pause is the sender choice, an input step (red: another step that waits for a person, a root screen, an approval on the send, or a gate renderer)", () => {
  assert.deepEqual(
    Object.entries(steps).filter(([, c]) => c.component_type === "InputMessageNode").map(([id]) => id),
    ["sender_gate"],
    "another step of the flow waits for a person",
  );
  assert.equal(steps.sender_gate.metadata.cinatra.choice.rowsFrom, "senders", "the sender pause is no choice");
  assert.equal(Object.hasOwn(oas.metadata?.cinatra ?? {}, "hitlScreens"), false, "the flow lists a screen of its own");
  assert.equal(steps[SEND].metadata.cinatra.requiresApproval, false);
  assert.deepEqual(holders(oas, "gateRenderer"), [], "a component names a gate renderer");
  assert.deepEqual(holders(oas, "x-renderer"), [], "a schema selects a renderer of its own");
  assert.deepEqual(holders(oas, "inputMessageSchema"), [], "a component carries a confirmation form");
  assert.deepEqual(holders(oas, "requiresApproval").filter((c) => c.requiresApproval !== false), [steps.sender_gate.metadata.cinatra]);
});

test("the send step declares no confirmations list of its own, as the fleet's publishing model steps (red: a confirmations key anywhere)", () => {
  // The host does not read such a list: it holds the step by its publishes flag and its decision row, and it holds
  // each email_send call by the connector's own outward declaration.
  assert.deepEqual(holders(oas, "confirmations"), [], "a component declares confirmations");
});

// What the model of the send step is given. The application copies every input of a publishing step into the publish
// decision, so the step takes the four values the card shows. The model reads only the step's `user` text, and that
// text prints two members of each entry of emailBodies and nothing else; the other inputs are named once in a block
// that prints nothing, so the flow service counts them as inputs of the step.
const dataEdgesInto = (step, input) =>
  (oas.data_flow_connections ?? []).filter((e) => refOf(e.destination_node) === step && e.destination_input === input);
const SEND_INPUTS = {
  senderEmail: "sender_value.senderEmail",
  recipients: "resolve_send.recipients",
  emailBodies: "resolve_send.emailBodies",
  callToAction: "resolve_send.callToAction",
};
/** What the user text prints, comments and blocks that print nothing left out. */
const printed = (text) => [...text.replace(/\{#[\s\S]*?#\}/g, "").matchAll(/\{\{\s*([\s\S]*?)\s*\}\}/g)].map((m) => m[1]);

test("the send step is a model step on the model bridge whose model is given only the two ids of each approved email (red: a passthrough send, another input printed, a body wired in)", () => {
  const send = steps[SEND];
  assert.equal(send.component_type, "ApiNode");
  assert.equal(send.http_method, "POST");
  assert.deepEqual(Object.keys(send.data).sort(), ["agent_id", "cinatra_llm", "system", "user"]);
  assert.deepEqual(send.inputs.map((entry) => entry.title), Object.keys(SEND_INPUTS));
  for (const [input, from] of Object.entries(SEND_INPUTS)) {
    assert.deepEqual(dataEdgesInto(SEND, input).map((e) => `${refOf(e.source_node)}.${e.source_output}`), [from], input);
  }
  assert.deepEqual(printed(send.data.user), ["b['artifactId'] | tojson", "b['representationRevisionId'] | tojson"]);
  assert.match(send.data.user, /\{% for b in emailBodies %\}/);
  // Each of the other inputs is named only in the block that prints nothing.
  const silent = send.data.user.match(/\{% if senderEmail is defined and recipients is defined and callToAction is defined %\}\{% endif %\}/g);
  assert.equal(silent?.length, 1);
  assert.equal(printed(send.data.system).length, 0, "the system text prints a value");
  // The entries carry no body: the read step hands the ids, the contact, the address and the subject, never a text.
  const members = Object.keys(steps[READ].outputs.find((o) => o.title === "emailBodies").json_schema.items.properties);
  assert.deepEqual(members, ["artifactId", "representationRevisionId", "contactId", "recipientEmail", "subject"]);
  for (const key of ["arguments", "boundArguments", "expectedArgs", "argsDigest", "toolArgs"]) {
    assert.deepEqual(holders(oas, key), [], `a component declares ${key}, which the host does not read`);
  }
});

test("the send step's text asks for one call per approved email with only its two ids, no retry and no value of its own", () => {
  const system = steps[SEND].data.system;
  assert.match(system, /For EACH line of the list, in the order given, call `email_send` exactly once with only the two members of that line/);
  assert.match(system, /Never pass a recipient, a subject, a body or any other argument/);
  assert.match(system, /Never call `email_send` twice for one line/);
  assert.match(system, /When a call is refused or fails, do not retry it: go on with the next line/);
  assert.match(system, /You may call exactly one tool: `email_send`/);
});

test("the approved list reaches the decision in the strict form: the list the read step resolved, with no default, and the request carries none (red: approvedBodies passed again, or the list given a default)", () => {
  assert.equal(JSON.stringify(steps[SEND].data).includes("approvedBodies"), false);
  assert.deepEqual(dataEdgesInto(SEND, "emailBodies").map((e) => `${refOf(e.source_node)}.${e.source_output}`), ["resolve_send.emailBodies"]);
  const input = (steps[SEND].inputs ?? []).find((entry) => entry.title === "emailBodies");
  assert.equal(Object.hasOwn(input, "default"), false, "the send step's bodies have a default, so the step can start without the read step's list");
  assert.equal(input.type, "array");
  assert.equal(input.json_schema.maxItems, 50);
});

test("the send step's one output is the model's neutral line, which nothing reads (red: a result output on the send)", () => {
  assert.deepEqual(steps[SEND].outputs.map(({ title, type }) => ({ title, type })), [{ title: "answer", type: "string" }]);
});

test("the step after the send calls the host's run_decision_items_used with the send step's id, fixed (red: another tool, another step id, a templated id)", () => {
  const used = steps[USED];
  assert.deepEqual(used.data, { tool: HOST_READ, input: { stepId: SEND }, agent_run_id: "{{ agent_run_id }}" });
  assert.equal(used.data.input.stepId, steps[SEND].id);
  assert.deepEqual(dataEdgesInto(USED, "agent_run_id").map((e) => `${refOf(e.source_node)}.${e.source_output}`), ["start.agent_run_id"]);
  assert.deepEqual(used.inputs.map((i) => i.title), ["agent_run_id"]);
  assert.deepEqual(used.outputs.map((o) => [o.title, o.type]), [["decisionUsedWhole", "boolean"], ["items", "array"]]);
  assert.deepEqual(Object.keys(used.outputs[1].json_schema.items.properties), ["artifactId", "representationRevisionId", "used", "usedAt"]);
});

test("the send step is reached only along start, sender check, filing, read (red: an edge into the send, the read or the filing from any other step)", () => {
  assert.deepEqual(into(SEND).map((e) => [e.from, e.branch]), [[`${READ}_branch`, "ok"]], "the send has another way in than the read's ok branch");
  assert.deepEqual(into(READ_FIRST).map((e) => [e.from, e.branch]).sort(), [[FILING, undefined], [`${FILE_CHECK}_branch`, "none"]].sort(), "the read before the send has another way in");
  assert.deepEqual(into(FILING).map((e) => [e.from, e.branch]), [[`${FILE_CHECK}_branch`, "ok"]], "the filing's save has another way in");
  assert.deepEqual(into(FILE_STEPS[0]).map((e) => [e.from, e.branch]), [["sender_branch", "ok"]], "the filing before the send has another way in");
  assert.deepEqual(outOf("start").map((e) => e.to), [SENDER_STEPS[0]], "the run does not begin with the sender check");
  for (const id of ["sender_given_wrap", "sender_given", "sender_given_branch", "sender_wrap", "sender_value", "sender_branch"]) {
    assert.equal(reach(id).has(SEND), false, `the send is reachable around ${id}`);
  }
  assert.ok(reach().has(SEND), "the send is not reachable at all");
  for (const id of FILE_STEPS.filter((s) => !/_refuse$|_refused$/.test(s) && s !== FILING)) {
    assert.equal(reach(id).has(SEND), false, `the send is reachable around ${id}`);
  }
  for (const id of READ_STEPS.filter((s) => !/_refuse$|_refused$/.test(s))) {
    assert.equal(reach(id).has(SEND), false, `the send is reachable around ${id}`);
  }
});

// The filing's two checks branch the same way; the list check has one more way, none (an empty list: nothing to
// save), which goes on to the read.
const FILE_CHECKS = [
  ["file_ref", "read_file_list", {}],
  ["file_list", FILING, { none: READ_FIRST }],
];

// The sender's three branches (cinatra-ai/cinatra#6461): a handed-in sender skips the read and the choice, rows to
// offer go to the choice, and the settled sender goes on to the filing, else to a run_refuse.
const SENDER_BRANCHES = {
  sender_given_branch: [["default", "sender_list"], ["given", "sender_wrap"]],
  sender_rows_branch: [["default", "sender_wrap"], ["pick", "sender_gate"]],
  sender_branch: [["default", "sender_refuse"], ["ok", FILE_STEPS[0]]],
};

test("only the sender's three branches, the filing's two checks and the read's four checks branch: on ok to the next step, otherwise to a run_refuse; every other step has one way out (red: a second edge out of a step, another branching step, or a check whose refusal goes on)", () => {
  const branching = Object.entries(steps).filter(([, c]) => c.component_type === "BranchingNode").map(([id]) => id);
  assert.deepEqual(branching.sort(), [...Object.keys(SENDER_BRANCHES), ...[...FILE_CHECKS, ...CHECKS].map(([check]) => `${check}_branch`)].sort());
  for (const [id, ways] of Object.entries(SENDER_BRANCHES)) {
    assert.deepEqual(outOf(id).map((e) => [e.branch, e.to]).sort(), ways, id);
  }
  assert.equal(steps.sender_refuse.data.tool, "run_refuse");
  assert.deepEqual(outOf("sender_refuse").map((e) => e.to), ["sender_refused"]);
  assert.deepEqual(outOf("sender_refused").map((e) => e.to), ["end"]);
  for (const [check, onOk, more] of FILE_CHECKS) {
    const id = `${check}_branch`;
    assert.deepEqual(steps[id].mapping, { ...Object.fromEntries(Object.keys(more).map((k) => [k, k])), ok: "ok" });
    assert.deepEqual(
      outOf(id).map((e) => [e.branch, e.to]).sort(),
      [["default", `${check}_refuse`], ["ok", onOk], ...Object.entries(more)].sort(),
      id,
    );
    assert.equal(steps[`${check}_refuse`].data.tool, "run_refuse");
    assert.deepEqual(outOf(`${check}_refuse`).map((e) => e.to), [`${check}_refused`]);
    assert.deepEqual(outOf(`${check}_refused`).map((e) => e.to), ["end"]);
  }
  for (const [check, onOk] of CHECKS) {
    const id = `${check}_branch`;
    assert.deepEqual(steps[id].mapping, { ok: "ok" });
    assert.deepEqual(outOf(id).map((e) => [e.branch, e.to]).sort(), [["default", `${check}_refuse`], ["ok", onOk]].sort(), id);
    assert.equal(steps[`${check}_refuse`].data.tool, "run_refuse");
    assert.deepEqual(outOf(`${check}_refuse`).map((e) => e.to), [`${check}_refused`]);
    assert.deepEqual(outOf(`${check}_refused`).map((e) => e.to), ["end"]);
  }
  for (const id of nodeIds.filter((n) => n !== "end" && !branching.includes(n))) {
    const out = outOf(id);
    assert.equal(out.length, 1, `${id} has ${out.length} ways out`);
    assert.equal(out[0].branch, undefined, `${id}'s edge is a named branch`);
  }
});

test("after the send the run reads the host's record and ends through the closing statement (red: an edge from the send to anything else)", () => {
  assert.deepEqual(outOf(SEND).map((e) => e.to), [USED]);
  assert.deepEqual(outOf(USED).map((e) => e.to), [SUMMARY]);
  assert.deepEqual(outOf(SUMMARY).map((e) => e.to), ["end"]);
});

// -- the tool names a step's call data carries ------------------------------

const TEMPLATE = /\{\{[\s\S]*?\}\}|\{#[\s\S]*?#\}/g;
const SNAKE_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
const CALLED_NAME = /\b([A-Za-z_][A-Za-z0-9_]*)\(/g;

function stringsOf(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsOf(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}

/** Every tool-shaped name in a step's call data: its `tool`, every snake_case word and every name followed by "(" in its text. Template slots and comments are left out. */
function namesIn(step) {
  const names = new Set();
  for (const raw of stringsOf(step.data ?? {})) {
    const text = raw.replace(TEMPLATE, " ");
    for (const m of text.matchAll(SNAKE_NAME)) names.add(m[0]);
    for (const m of text.matchAll(CALLED_NAME)) names.add(m[1]);
  }
  if (typeof step.data?.tool === "string") names.add(step.data.tool);
  return [...names].sort();
}

// The send step names email_send and no other tool.
const SEND_STEP_TOOLS = [SEND_TOOL];

// What every other step of the flow names today. A tool-shaped name added to
// one of them, or a step added or removed, fails the suite until this list is
// changed in the same commit. None of these names is a send tool; a send tool
// named by any step but the send step is therefore a name that is not on this
// list.
const OTHER_STEP_NAMES = {
  sender_list: [SENDER_READ],
  sender_refuse: ["run_refuse"],
  file_ref_refuse: ["run_refuse"],
  read_file_list: ["objects_read"],
  file_list_refuse: ["run_refuse"],
  [FILING]: ["objects_save_many"],
  read_send_list: ["objects_read"],
  read_send_bundle: ["objects_read"],
  read_send_bodies: ["artifact_content_read"],
  ...Object.fromEntries(CHECKS.map(([check]) => [`${check}_refuse`, ["run_refuse"]])),
  [USED]: [HOST_READ],
};

test("the send step names email_send and no other tool (red: any other snake_case name or name( call in the send step's call data)", () => {
  assert.deepEqual(namesIn(steps[SEND]), SEND_STEP_TOOLS);
});

test("the manifest consumes exactly email_send, the email connector's sender read and run_decision_items_used, and declares the email connector (red: a primitive consumed and not called, or the former send start)", () => {
  const consumed = (pkg.cinatra.consumes ?? []).map((c) => c.primitive).sort();
  assert.deepEqual(consumed, [SEND_TOOL, SENDER_READ, HOST_READ].sort());
  const connector = pkg.cinatra.dependencies.filter((d) => d.kind === "connector");
  assert.deepEqual(connector.map((d) => [d.packageName, d.edgeType, d.requirement]), [["@cinatra-ai/email-connector", "runtime", "required"]]);
});

test("no step of the flow names the former send start (red: the send start, its status or its cancel anywhere in the flow)", () => {
  const text = JSON.stringify(oas);
  for (const name of FORMER_SEND_TOOLS) assert.ok(!text.includes(name), `the flow names ${name}`);
});

test("every other step names the tools this suite lists for it and no other (red: a new tool-shaped name in a step's call data, a send tool on a step before the send, or a step added or removed)", () => {
  const others = Object.entries(steps).filter(([id, c]) => c.component_type === "ApiNode" && id !== SEND);
  assert.deepEqual(others.map(([id]) => id).sort(), Object.keys(OTHER_STEP_NAMES).sort());
  for (const [id, step] of others) assert.deepEqual(namesIn(step), OTHER_STEP_NAMES[id], id);
  for (const [id, step] of others) {
    for (const name of [...FORMER_SEND_TOOLS, SEND_TOOL]) assert.ok(!namesIn(step).includes(name), `${id} names ${name}`);
  }
});

// -- the model steps' tool offer --------------------------------------------

/** The host's reading of a model-bridge step's declaration, `metadata.cinatra.tools`. */
function readDeclaration(node) {
  const cinatra = node?.metadata?.cinatra;
  if (!cinatra || typeof cinatra !== "object" || !Object.hasOwn(cinatra, "tools")) return { kind: "undeclared" };
  const list = cinatra.tools;
  if (!Array.isArray(list)) return { kind: "invalid" };
  const seen = new Set();
  for (const name of list) {
    if (typeof name !== "string" || name.trim() === "" || /\s/.test(name) || name !== name.toLowerCase() || seen.has(name)) {
      return { kind: "invalid" };
    }
    seen.add(name);
  }
  return { kind: "declared", tools: [...list] };
}

const withTools = (tools) => ({ metadata: { cinatra: { tools } } });

test("the copy of the host's declaration reader reads the cases its rule names", () => {
  assert.deepEqual(readDeclaration({}), { kind: "undeclared" });
  assert.deepEqual(readDeclaration({ metadata: { cinatra: {} } }), { kind: "undeclared" });
  assert.deepEqual(readDeclaration(withTools([])), { kind: "declared", tools: [] });
  assert.deepEqual(readDeclaration(withTools(["objects_get", "b_c"])), { kind: "declared", tools: ["objects_get", "b_c"] });
  for (const bad of ["objects_get", null, [1], [""], ["  "], ["a b"], ["Objects_get"], ["a_b", "a_b"]]) {
    assert.deepEqual(readDeclaration(withTools(bad)), { kind: "invalid" }, JSON.stringify(bad));
  }
});

// The host reads `metadata.cinatra.tools` on a model-bridge step only and
// refuses the key on any other step. The send is the flow's one model step and
// declares email_send alone; the filing and the read in front of it are
// passthrough calls, so no record of the campaign is handed to a model on the
// way to the publish card.
test("the send is the one model step and declares email_send alone; no other step declares a tool list (red: a `tools` key elsewhere, another tool, or another model step)", () => {
  const withKey = Object.entries(steps)
    .filter(([, c]) => Object.hasOwn(c.metadata?.cinatra ?? {}, "tools"))
    .map(([id]) => id);
  assert.deepEqual(withKey, [SEND]);
  assert.deepEqual(readDeclaration(steps[SEND]), { kind: "declared", tools: [SEND_TOOL] });
  const modelSteps = Object.entries(steps)
    .filter(([, c]) => /\/api\/llm-bridge\b/.test(String(c.url ?? "")))
    .map(([id]) => id);
  assert.deepEqual(modelSteps, [SEND]);
  for (const id of [FILING, ...READ_CALLS, USED, "sender_list"]) assert.match(steps[id].url, /\/api\/agents\/passthrough$/, id);
  assert.equal(Object.values(steps).filter((c) => c.id === SEND).length, 1, "two steps share the send step's id");
});

test("the former summary step is gone with everything only it used (red: a node, component, edge or text of it left behind)", () => {
  assert.equal(Object.hasOwn(steps, "prepare"), false, "the flow still has a prepare component");
  assert.ok(!nodeIds.includes("prepare"), "the flow still lists a prepare node");
  const all = [...(oas.control_flow_connections ?? []), ...(oas.data_flow_connections ?? [])];
  for (const e of all) {
    for (const end of [e.from_node, e.to_node, e.source_node, e.destination_node]) {
      assert.notEqual(refOf(end), "prepare", `the edge ${e.name} still touches the prepare step`);
    }
    assert.doesNotMatch(e.name, /prepare/, `the edge ${e.name} is named after the prepare step`);
  }
  const text = JSON.stringify(oas);
  for (const gone of ["email_outreach_send_initial_preview", "objects_get", "contentDigest", "scheduledAt"]) {
    assert.ok(!text.includes(gone), `the flow still names ${gone}`);
  }
  assert.doesNotMatch(oas.description, /prepare step|content digest/i, "the flow's description still names the summary step");
  // The flow-level model preference served that step alone; the send step names its own model preference, so the
  // flow declares none.
  assert.equal(Object.hasOwn(oas.metadata?.cinatra ?? {}, "llm"), false, "the flow still declares a model provider");
});

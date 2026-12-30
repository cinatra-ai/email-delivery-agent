// The real send cannot be confirmed in a run in which no test email was sent.
// The send card stands in front of the step `send`, so a run that cannot reach
// `send` cannot show it. Two readings of the flow (cinatra-ai/cinatra#4860):
//   - the control-flow graph: with the test cut out at any one of its points,
//     `send` must be out of reach;
//   - the steps of the test email run with real values, from the ok branch of the
//     read to the send or to a refusal: the template steps rendered in the one
//     slot form they use, the jq programs run with the jq command line tool (a
//     program error or null leaves the output at its default), the typed address
//     given as the application sends it, and the host's
//     record of the test send given by each case.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

for (const step of ["test_address_gate", "test_send", "test_items_used"]) {
  test(`no path reaches the send without ${step}`, () => {
    assert.equal(reachesSend((e) => e.to === step), false);
  });
}

for (const branch of ["test_address_branch", "test_sent_branch"]) {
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
  for (const step of ["test_address_gate", "test_send"]) {
    const text = nodes[step].metadata.cinatra.description;
    assert.match(text, /the first approved email/);
    assert.match(text, /listed on the send card/);
  }
});

test("the check of the test send leads straight to the send, whose card shows what the send mails and no row of the test (red: the test address back on the send card or in the send's inputs)", () => {
  assert.deepEqual(edges.filter((e) => e.to === "send"), [{ from: "test_sent_branch", to: "send", branch: "ok" }]);
  assert.deepEqual(nodes.send.metadata.cinatra.publishRows.map((row) => row.input), ["senderEmail", "recipients", "emailBodies"]);
  assert.equal(nodes.send.inputs.some((i) => i.title === "testAddress"), false);
  assert.match(nodes.test_address_gate.metadata.cinatra.description, /if it did not arrive or is not right, choose Do not allow\./);
});

// --- the steps run with real values --------------------------------------------

const RUN_ID = "run-1";
const RECIPIENTS = [
  { artifactId: "a-1", name: "Ada", email: "ada@example.test", company: "One", subject: "First \`subject\`" },
  { artifactId: "a-2", name: "Ben", email: "ben@example.test", company: "Two", subject: "Second" },
];
const BODIES = RECIPIENTS.map((r, i) => ({
  artifactId: r.artifactId, representationRevisionId: `r-${i + 1}`, contactId: `c-${i + 1}`, recipientEmail: r.email, subject: r.subject,
}));
// Not one address: an empty part or label, a double dot, a domain of one label, a second address, a display name or a character no address has.
const BAD_ADDRESSES = [
  "not-an-address", "a@b@example.test", "@example.test", "me@", "me@.", "me@example", "me@example.", "me@.test", "me@example..test",
  "me@-example.test", "me@example-.test", "me@exam_ple.test", "me@127.0.0.1", "me@[127.0.0.1]", ".me@example.test", "me.@example.test",
  "me..you@example.test", "me(you)@example.test", "me\\you@example.test", "\"me\"@example.test", "Me <me@example.test>",
  "me@example.test, you@example.test", "me@example.test you@example.test", "me@example.test,you", "me@example.test;you",
  "me@example.test\nBcc: you", `${"m".repeat(65)}@example.test`, `me@${"e".repeat(64)}.test`,
  // Not ASCII: another full stop, a letter that looks like a Latin one, a character that is not seen, an international domain in its own letters.
  "me@example.\u3002.test", "me@example\u3002test", "me@example\uff0etest", "me@example\uff61test", "me\uff20example.test", "me@ex\u0430mple.test",
  "me@exa\u00admple.test", "me@example\u200b.test", "me\u200b@example.test", "me\u202e@example.test", "j\u00f6rg@example.test", "me@m\u00fcller.test",
  "mailto:me@example.test", `${"m".repeat(60)}@${"e".repeat(60)}.${"e".repeat(60)}.${"e".repeat(60)}.${"e".repeat(20)}.test`,
];
const GOOD_ADDRESSES = ["me@example.test", "me.you+test@mail.example.test", "o'neil_1@ex-ample.test", "m@1.example.test", "me@xn--mller-kva.test"];
const SENTENCE = {
  noAddress: "No test address was given, so nothing is sent.",
  badAddress: "The test address is not one email address, so nothing is sent.",
  aRecipient: "The test address is the address of a recipient of these emails, so nothing is sent. Use an address that is not on the list.",
  noEmail: "The approved emails of this run could not be checked, so nothing is sent.",
  notHanded: "The test email was not handed to the mail connector, so nothing is sent to the list.",
};
/** The stored answer the host resumes a step with when files were attached to it (cinatra-ai/cinatra#7570). */
const withFile = (text) =>
  JSON.stringify({
    text,
    attachments: [{ artifactId: "file-1", representationRevisionId: "file-rev-1", digest: "sha256:0", mime: "text/plain", originKind: "upload" }],
  });
const record = (used) => ({ decisionUsedWhole: false, items: [{ artifactId: "a-1", representationRevisionId: "r-1", used }] });

const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('\`',\s*'\\\\u0060'\)\s*\}\}/g;

function renderTemplate(step, inputs) {
  if (/\{\{|\{%|\{#/.test(step.template.replace(TEMPLATE_SLOT, ""))) throw new Error(`${step.id}: a template form this trace does not render`);
  return step.template.replace(TEMPLATE_SLOT, (_, name) => JSON.stringify(inputs[name] ?? null).replace(/\`/g, "\\u0060"));
}

function extract(step, text) {
  assert.equal(text.includes("\`\`\`"), false, `${step.id} is given a code fence`);
  const outputs = {};
  for (const output of step.outputs) {
    let answer = null;
    try {
      answer = JSON.parse(execFileSync("jq", ["-c", step.output_values[output.title]], { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }));
    } catch {
      answer = null;
    }
    outputs[output.title] = answer === null ? output.default : answer;
  }
  return outputs;
}

/**
 * Runs the steps from the read's ok branch until the send or a refusal. `cards`
 * lists the publishing steps whose card the run shows, `sent` the ones allowed there;
 * the person allows each card but the one the case declines, and a decline ends the
 * run in front of the step.
 */
function run({ address, items = record(true), recipients = RECIPIENTS, bodies = BODIES, decline = null, campaignId = "campaign-1" }) {
  const values = new Map([
    ["start.agent_run_id", RUN_ID], ["start.campaignId", campaignId], ["sender_value.senderEmail", "ops@example.test"],
    ["resolve_send.recipients", recipients], ["resolve_send.emailBodies", bodies], ["resolve_send.callToAction", "Book a call."],
  ]);
  const seen = { cards: [], sent: [], given: {} };
  const inputsOf = (id) => {
    const out = {};
    for (const input of nodes[id].inputs ?? []) {
      const from = flow.data_flow_connections.filter((e) => e.destination_node.$component_ref === id && e.destination_input === input.title);
      assert.ok(from.length <= 1, `${id}.${input.title} has more than one source`);
      const key = from[0] && `${from[0].source_node.$component_ref}.${from[0].source_output}`;
      if (key && values.has(key)) out[input.title] = values.get(key);
      else if (Object.hasOwn(input, "default")) out[input.title] = input.default;
      else assert.fail(`${id}.${input.title} has no value on this path`);
    }
    return out;
  };
  const next = (id, branch) => {
    const to = edges.filter((e) => e.from === id && e.branch === branch);
    assert.equal(to.length, 1, `${id} has ${to.length} next steps`);
    return to[0].to;
  };
  let id = next("resolve_send_branch", "ok");
  for (let guard = 0; guard < 30; guard += 1) {
    const step = nodes[id];
    const inputs = inputsOf(id);
    seen.given[id] = inputs;
    let outputs = {};
    let branch = null;
    if (step.metadata.cinatra.publishes === true) {
      seen.cards.push(id);
      if (decline === id) return { at: id, declined: true, ...seen };
      seen.sent.push(id);
      if (id === "send") return { at: id, ...seen };
      outputs = { answer: "Each approved test email was tried once." };
    } else if (step.component_type === "InputMessageNode") {
      const typed = { test_address_gate: address }[id];
      assert.equal(typeof typed, "string", `the run pauses at ${id}, but this case gives no answer there`);
      outputs = { [step.outputs[0].title]: typed };
    } else if (step.component_type === "PluginTemplateNode") {
      outputs = { output: renderTemplate(step, inputs) };
    } else if (step.component_type === "PluginExtractNode") {
      outputs = extract(step, inputs.text);
    } else if (step.component_type === "BranchingNode") {
      branch = Object.hasOwn(step.mapping, inputs.verdict) ? step.mapping[inputs.verdict] : "default";
    } else if (step.data?.tool === "run_refuse") {
      return { at: id, refused: inputs.sentence, ...seen };
    } else {
      assert.equal(step.data?.tool, "run_decision_items_used", `step ${id} is not modelled by this suite`);
      outputs = items;
    }
    for (const [name, value] of Object.entries(outputs)) values.set(`${id}.${name}`, value);
    id = next(id, branch);
  }
  return assert.fail("the run reaches neither the send nor a refusal");
}

test("a good address and a test email handed over: the test card comes first, then the send card with every email", () => {
  const r = run({ address: "  me@example.test " });
  assert.equal(r.at, "send");
  assert.deepEqual(r.cards, ["test_send", "send"]);
  // The test card: the first approved email only, to the typed address, from the sender of the real send.
  assert.deepEqual(r.given.test_send, {
    senderEmail: "ops@example.test",
    recipients: [{ artifactId: "a-1", email: "me@example.test", subject: "[Test] First \`subject\`" }],
    emailBodies: [{ artifactId: "a-1", representationRevisionId: "r-1" }],
    belongsTo: "campaign-1",
  });
  // The send card shows what the read resolved, untouched by the test.
  assert.deepEqual(r.given.send, { senderEmail: "ops@example.test", recipients: RECIPIENTS, emailBodies: BODIES, callToAction: "Book a call.", belongsTo: "campaign-1" });
});

// The host reads the step input belongsTo from the released decision and hands it to each email_send call; a blank one it
// leaves out. So both sends need the run's own campaign, as it was handed in, and a run without one still sends.
test("the test send and the send both name the run's campaign, and a run without one reaches both with a blank (cinatra-ai/cinatra#6809)", () => {
  const named = run({ address: "me@example.test", campaignId: " 7b0c-campaign " });
  const none = run({ address: "me@example.test", campaignId: nodes.start.inputs.find((i) => i.title === "campaignId").default });
  for (const step of ["test_send", "send"]) {
    assert.equal(named.given[step].belongsTo, " 7b0c-campaign ", step);
    assert.equal(none.given[step].belongsTo, "", step);
    const { belongsTo: a, ...withOne } = named.given[step];
    const { belongsTo: b, ...without } = none.given[step];
    assert.deepEqual(without, withOne, step);
  }
  assert.deepEqual([named.at, none.at], ["send", "send"]);
  assert.deepEqual(none.sent, named.sent);
});

test("a bad address, two addresses or none ends the run before any card", () => {
  for (const [address, sentence] of [
    ...BAD_ADDRESSES.map((bad) => [bad, SENTENCE.badAddress]),
    ["", SENTENCE.noAddress],
    [" \t", SENTENCE.noAddress],
    ["[Approved by operator]", SENTENCE.noAddress],
  ]) {
    const r = run({ address });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_address_refuse", sentence, []], JSON.stringify(address));
  }
});

// red-first-pin: an address sent with an attached file ended the run as no email address (cinatra-ai/cinatra#7570)
test("an address typed with an attached file is the typed address, and is held to the same check", () => {
  const good = run({ address: withFile(" me@example.test ") });
  assert.equal(good.at, "send");
  assert.deepEqual(good.given.test_send.recipients.map((row) => row.email), ["me@example.test"]);
  for (const [address, sentence] of [
    ["not-an-address", SENTENCE.badAddress],
    ["", SENTENCE.noAddress],
    ["[Approved by operator]", SENTENCE.noAddress],
    [RECIPIENTS[0].email, SENTENCE.aRecipient],
  ]) {
    const r = run({ address: withFile(address) });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_address_refuse", sentence, []], address);
  }
});

test("a test address of any usual form is taken as typed", () => {
  for (const address of GOOD_ADDRESSES) {
    const r = run({ address });
    assert.equal(r.at, "send", address);
    assert.deepEqual(r.given.test_send.recipients.map((row) => row.email), [address]);
  }
});

test("an address that equals a recipient's address as listed, after trim and in lower case, ends the run before any card", () => {
  const to = (email) => [RECIPIENTS[0], { ...RECIPIENTS[1], email }];
  for (const [address, recipients] of [
    ["ada@example.test", RECIPIENTS],
    ["ben@example.test", RECIPIENTS],
    [" Ben@Example.TEST ", RECIPIENTS],
    ["ben@example.test", to("BEN@example.Test")],
    ["ben@example.test", to(" ben@example.test ")],
  ]) {
    const r = run({ address, recipients });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_address_refuse", SENTENCE.aRecipient, []], JSON.stringify([address, recipients[1].email]));
  }
});

// STATED LIMIT: one plain comparison. Another spelling that reaches a recipient is not recognised, and the texts say so.
test("any other address is taken, another spelling of a recipient's address included", () => {
  for (const [address, email] of [
    ["ben@example.test", "benn@example.test"],
    ["ben@example.test", "ben@mail.example.test"],
    ["ben+test@example.test", "ben@example.test"],
    ["ben@example.test", '"ben"@example.test'],
  ]) {
    const r = run({ address, recipients: [RECIPIENTS[0], { ...RECIPIENTS[1], email }] });
    assert.equal(r.at, "send", JSON.stringify([address, email]));
  }
  const limit = "Another spelling, a forwarding or a group address that reaches a recipient is not recognised, so that person would get the test.";
  const gate = nodes.test_address_gate.metadata.cinatra;
  for (const text of [gate.description, gate.inputMessageSchema.properties.userResponse.description, readFileSync(new URL("../README.md", import.meta.url), "utf8")]) {
    assert.ok(text.includes(limit), text);
  }
});

test("a declined test card ends the run before the send card", () => {
  const r = run({ address: "me@example.test", decline: "test_send" });
  assert.deepEqual([r.at, r.declined, r.cards, r.sent], ["test_send", true, ["test_send"], []]);
});

test("a test email that did not arrive or is not right is answered on the send card: not allowed there, nothing goes to the list", () => {
  const r = run({ address: "me@example.test", decline: "send" });
  assert.deepEqual([r.at, r.declined, r.cards, r.sent], ["send", true, ["test_send", "send"], ["test_send"]]);
});

test("a test email the host did not record as handed over ends the run before the send card", () => {
  const one = record(true).items[0];
  for (const items of [
    record(false),
    { decisionUsedWhole: true, items: record(false).items },
    { decisionUsedWhole: false, items: [] },
    { decisionUsedWhole: false, items: [{ ...one, used: "true" }] },
    { decisionUsedWhole: false, items: [one, one] },
    // A record of another email, or of another revision of it, is not the record of this test.
    { decisionUsedWhole: false, items: [{ ...one, artifactId: "a-2" }] },
    { decisionUsedWhole: false, items: [{ ...one, representationRevisionId: "r-2" }] },
    { decisionUsedWhole: false, items: [null] },
    { decisionUsedWhole: false, items: null },
  ]) {
    const r = run({ address: "me@example.test", items });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_sent_refuse", SENTENCE.notHanded, ["test_send"]], JSON.stringify(items));
  }
});

test("no approved email, or a first email whose two lists do not name the same item, ends the run before any card", () => {
  for (const [recipients, bodies] of [
    [[], []],
    [RECIPIENTS, []],
    [[], BODIES],
    [RECIPIENTS, [BODIES[1], BODIES[0]]],
    [[RECIPIENTS[0], { ...RECIPIENTS[1], email: null }], BODIES],
  ]) {
    const r = run({ address: "me@example.test", recipients, bodies });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_address_refuse", SENTENCE.noEmail, []]);
  }
});

test("each refusal of the test email leads only to its closing message and the end", () => {
  for (const check of ["test_address", "test_sent"]) {
    assert.deepEqual(edges.filter((e) => e.from === `${check}_refuse`).map((e) => e.to), [`${check}_refused`]);
    assert.deepEqual(edges.filter((e) => e.from === `${check}_refused`).map((e) => e.to), ["end"]);
  }
});

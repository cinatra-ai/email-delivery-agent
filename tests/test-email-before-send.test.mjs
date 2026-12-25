// The real send cannot be confirmed in a run in which no test email was sent.
// The send card stands in front of the step `send`, so a run that cannot reach
// `send` cannot show it. Two readings of the flow (cinatra-ai/cinatra#4860):
//   - the control-flow graph: with the test cut out at any one of its points,
//     `send` must be out of reach;
//   - the steps of the test email run with real values, from the ok branch of the
//     read to the send or to a refusal: the template steps rendered in the one
//     slot form they use, the jq programs run with the jq command line tool (a
//     program error or null leaves the output at its default), the typed address
//     and the picked answer given as the application sends them, and the host's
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
  assert.match(nodes.test_confirm_gate.metadata.cinatra.choice.question, /It is the first approved email, with "\[Test\] " before its subject\./);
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
  notHanded: "The test email was not handed to the mail connector, so nothing is sent.",
  notRight: "The test email was not confirmed as right, so nothing is sent to the recipients.",
};
const record = (used) => ({ decisionUsedWhole: false, items: [{ artifactId: "a-1", representationRevisionId: "r-1", used }] });
const picked = (...rows) => JSON.stringify({ selected: rows.map(({ id, title }) => ({ id, title })) });
const RIGHT = { id: "right", title: "The test email arrived and is right" };
const WRONG = { id: "wrong", title: "It did not arrive or is not right" };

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
 * lists the publishing steps whose card the run shows; the person allows each one
 * but a test card the case declines, and a decline ends the run in front of the step.
 */
function run({ address, answer, items = record(true), recipients = RECIPIENTS, bodies = BODIES, declineTest = false }) {
  const values = new Map([
    ["start.agent_run_id", RUN_ID], ["sender_value.senderEmail", "ops@example.test"],
    ["resolve_send.recipients", recipients], ["resolve_send.emailBodies", bodies], ["resolve_send.callToAction", "Book a call."],
  ]);
  const seen = { cards: [], shown: {}, given: {} };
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
      if (id === "send") return { at: id, ...seen };
      if (declineTest) return { at: id, declined: true, ...seen };
      outputs = { answer: "Each approved test email was tried once." };
    } else if (step.component_type === "InputMessageNode") {
      seen.shown[id] = inputs;
      const typed = { test_address_gate: address, test_confirm_gate: answer }[id];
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

test("a good address, a test email handed over and the answer that it is right: the test card comes first, then the send card with every email", () => {
  const r = run({ address: "  me@example.test ", answer: picked(RIGHT) });
  assert.equal(r.at, "send");
  assert.deepEqual(r.cards, ["test_send", "send"]);
  // The test card: the first approved email only, to the typed address, from the sender of the real send.
  assert.deepEqual(r.given.test_send, {
    senderEmail: "ops@example.test",
    recipients: [{ artifactId: "a-1", email: "me@example.test", subject: "[Test] First \`subject\`" }],
    emailBodies: [{ artifactId: "a-1", representationRevisionId: "r-1" }],
  });
  assert.deepEqual(r.shown.test_confirm_gate.testAnswers.map(({ id, title }) => ({ id, title })), [RIGHT, WRONG]);
  // The send card shows what the read resolved, untouched by the test.
  assert.deepEqual(r.given.send, { senderEmail: "ops@example.test", recipients: RECIPIENTS, emailBodies: BODIES, callToAction: "Book a call." });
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

test("a test address of any usual form is taken as typed", () => {
  for (const address of GOOD_ADDRESSES) {
    const r = run({ address, answer: picked(RIGHT) });
    assert.equal(r.at, "send", address);
    assert.deepEqual(r.given.test_send.recipients.map((row) => row.email), [address]);
  }
});

test("an address of a recipient ends the run before any card, in whatever form either one is written", () => {
  const to = (email) => [RECIPIENTS[0], { ...RECIPIENTS[1], email }];
  for (const [address, recipients] of [
    ["ada@example.test", RECIPIENTS],
    ["ben@example.test", RECIPIENTS],
    [" Ben@Example.TEST ", RECIPIENTS],
    ["ben+test@example.test", RECIPIENTS],
    ["ben@example.test", to("BEN+news@example.test")],
    ["ben@example.test", to("Ben <ben@example.test>")],
    ["ben@example.test", to("mailto:ben@example.test")],
    ["ben@example.test", to("cy@example.test, ben@example.test")],
    ["ben@example.test", to("ben@example.test.")],
    ["ben@example.test", to("ben@example\u3002test")],
    ["ben@example.test", to("\uff42en\uff20example\uff0etest")],
    ["ben@example.test", to("ben\u200b@exa\u00admple.test")],
    ["ben@xn--mller-kva.test", to("ben@m\u00fcller.test")],
    ["ben@mail.xn--mller-kva.test", to("Ben@mail.M\u00dcLLER.test")],
  ]) {
    const r = run({ address, recipients });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_address_refuse", SENTENCE.aRecipient, []], JSON.stringify([address, recipients[1].email]));
  }
  // The address of the body's own entry counts as well.
  const r = run({ address: "cy@example.test", bodies: [BODIES[0], { ...BODIES[1], recipientEmail: "cy@example.test" }] });
  assert.deepEqual([r.at, r.refused, r.cards], ["test_address_refuse", SENTENCE.aRecipient, []]);
});

test("an address that only resembles the one of a recipient is taken", () => {
  for (const [address, email] of [
    ["ben@example.test", "benn@example.test"],
    ["en@example.test", "ben@example.test"],
    ["ben@example.test", "ben@mail.example.test"],
    ["ben@example.test", "ben@m\u00fcller.test"],
    ["me@xn--mller-kva.test", "ben@m\u00fcller.test"],
  ]) {
    const r = run({ address, recipients: [RECIPIENTS[0], { ...RECIPIENTS[1], email }], bodies: [BODIES[0], { ...BODIES[1], recipientEmail: email }], answer: picked(RIGHT) });
    assert.equal(r.at, "send", JSON.stringify([address, email]));
  }
});

test("a declined test card ends the run before the send card", () => {
  const r = run({ address: "me@example.test", declineTest: true });
  assert.deepEqual([r.at, r.declined, r.cards], ["test_send", true, ["test_send"]]);
});

test("a test email the host did not record as handed over ends the run before the question and the send card", () => {
  const one = record(true).items[0];
  for (const items of [
    record(false),
    { decisionUsedWhole: true, items: record(false).items },
    { decisionUsedWhole: false, items: [] },
    { decisionUsedWhole: false, items: [{ ...one, used: "true" }] },
    { decisionUsedWhole: false, items: [one, one] },
    { decisionUsedWhole: false, items: [null] },
    { decisionUsedWhole: false, items: null },
  ]) {
    const r = run({ address: "me@example.test", items });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_sent_refuse", SENTENCE.notHanded, ["test_send"]], JSON.stringify(items));
    assert.equal(r.shown.test_confirm_gate, undefined);
  }
});

test("the answer that the test email is not right, no answer or one that cannot be read ends the run before the send card", () => {
  for (const answer of [
    picked(WRONG),
    picked(RIGHT, WRONG),
    picked({ id: "wrong", title: RIGHT.title }),
    picked({ id: "Right", title: RIGHT.title }),
    picked(),
    "",
    "right",
    "[Approved by operator]",
    "not json",
    JSON.stringify({ selected: "right" }),
    JSON.stringify(["right"]),
    // Exactly one entry, and a valid one: the right answer with anything beside it is no answer.
    picked(RIGHT, RIGHT),
    ...[null, "x", {}, { id: 1 }].map((extra) => JSON.stringify({ selected: [{ id: "right" }, extra] })),
    JSON.stringify({ selected: [null, { id: "right" }] }),
    ...[null, "right", ["right"], { id: ["right"] }].map((only) => JSON.stringify({ selected: [only] })),
  ]) {
    const r = run({ address: "me@example.test", answer });
    assert.deepEqual([r.at, r.refused, r.cards], ["test_confirm_refuse", SENTENCE.notRight, ["test_send"]], JSON.stringify(answer));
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
  for (const check of ["test_address", "test_sent", "test_confirm"]) {
    assert.deepEqual(edges.filter((e) => e.from === `${check}_refuse`).map((e) => e.to), [`${check}_refused`]);
    assert.deepEqual(edges.filter((e) => e.from === `${check}_refused`).map((e) => e.to), ["end"]);
  }
});

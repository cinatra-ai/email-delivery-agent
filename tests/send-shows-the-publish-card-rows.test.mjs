// The publish card shows what the send changes - cinatra-ai/cinatra#3745 and
// cinatra-ai/cinatra#3089.
//
// Sending an email is an external write. The application stops the run in
// front of the send step and shows its publish card; the rows of that card
// are the ones the send step declares under metadata.cinatra.publishRows, each
// over one of the step's own inputs. A row holds what a person can judge,
// never an internal identifier. The send step declares four rows:
//   - From: the sending mailbox (a text row over senderEmail);
//   - Recipients: the recipients, one line each with name, email, company and
//     the subject of the email that recipient gets (a list row over
//     recipients);
//   - Emails: the approved email bodies, the artifact revisions the run made
//     (an artifacts row over emailBodies);
//   - Test email sent to (look at it before you allow the send): the
//     address the test email of this run went to (a text row over testAddress),
//     as the check of the test send hands it on: only when the host recorded an
//     ok outcome for that email (cinatra-ai/cinatra#4860).
// A card holds four rows at most. The call to action has no row of its own: the
// read step hands it on only when every mailed body carries it, so it stands in
// each email the Emails row shows.
// There is no campaign row: a campaign id is an internal identifier.
//
// These arms hold that the declaration has the form the host's compiler reads
// (the row grammar of packages/agents/src/oas-compiler.ts, collectPublishRows),
// that the card shows what the send mails, and that the send's texts still say
// what the flow does.
//
// What the card shows and what the send mails come from one source
// (cinatra#4860). The read step in front of the send reads the approved draft
// bundle and the confirmed recipient list and resolves them into the recipients
// and the body revisions of the drafts the send mails (each one compared with
// its draft). The Recipients and Emails rows take their values from that step
// only, and the host fills each email_send call of the send step from those two
// rows of the released decision: the item from the Emails row, the address and
// the subject from the Recipients line that names the item's artifact id, the
// text from the item's revision. The From row is the run's sender, from the
// start node. The sender has no default: a run without it does not start. The
// bodies and the call to action come from the calling agent and default to
// empty: a run without one of them, or whose bodies are not the drafts' bodies,
// ends at the read step, so no run reaches an empty or a different card.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(join(root, "cinatra", "oas.json"), "utf8"));
const refs = oas.$referenced_components ?? {};

const PREVIEW_TOOL = "email_outreach_send_initial_preview";
const SEND = "send";
// The read in front of the send is generic steps since cinatra-ai/cinatra#5107: resolve_send is its last check,
// whose outputs the send takes; send_inputs_wrap takes the run's references, bodies and call to action.
const READ = "resolve_send";
const READ_IN = "send_inputs_wrap";
const ROW_INPUTS = ["senderEmail", "recipients", "emailBodies", "testAddress"];
// The card's values the model of the send step is not given (of emailBodies it is given the two ids of each entry).
const CARD_INPUTS = ["recipients", "callToAction", "senderEmail", "testAddress"];

const EXPECTED_ROWS = [
  { label: "From", input: "senderEmail" },
  {
    kind: "list",
    label: "Recipients",
    input: "recipients",
    columns: [
      { label: "Name", field: "name" },
      { label: "Email", field: "email" },
      { label: "Company", field: "company" },
      { label: "Subject", field: "subject" },
    ],
  },
  { kind: "artifacts", label: "Emails", input: "emailBodies" },
  { label: "Test email sent to (look at it before you allow the send)", input: "testAddress" },
];

const refOf = (node) => node?.$component_ref;
const titles = (list) => (list ?? []).map((entry) => entry.title);
const inputOf = (owner, title) => (owner.inputs ?? []).find((entry) => entry.title === title);
const dataEdges = oas.data_flow_connections ?? [];

/** The one data-flow edge into a step's input, as "<source step>.<output>". */
function sourceOf(step, input) {
  const into = dataEdges.filter((e) => refOf(e.destination_node) === step && e.destination_input === input);
  assert.equal(into.length, 1, `${step}.${input} is fed by ${into.length} data-flow edges, not one`);
  return `${refOf(into[0].source_node)}.${into[0].source_output}`;
}

test("the send step declares the four rows, From, Recipients, Emails and the address of the test email to look at (red: a row added, removed, reordered or relabelled)", () => {
  assert.equal(refs[SEND].metadata.cinatra.publishes, true, "the rows sit beside publishes true");
  assert.deepEqual(refs[SEND].metadata.cinatra.publishRows, EXPECTED_ROWS);
});

// The card shows what the send mails because one value feeds both: each row's
// input is an input of the send step, fed by one data edge from the sender check
// (cinatra-ai/cinatra#6461), the read step or the check of the test send, and the host fills each email_send call of the send step
// from those rows of the released decision. The model of the send step names
// only the item of each call.
const ROW_SOURCES = {
  senderEmail: "sender_value.senderEmail",
  recipients: `${READ}.recipients`,
  emailBodies: `${READ}.emailBodies`,
  testAddress: "test_sent_check.testAddress",
};
test("every row is a value the send step takes from the sender check, the read step or the check of the test send (red: a row fed from another step, or a row over no input of the send)", () => {
  const send = refs[SEND];
  assert.equal(send.url, "{{CINATRA_BASE_URL}}/api/llm-bridge", "the card sits on a step that is not the model send step");
  const shown = send.metadata.cinatra.publishRows.map((row) => row.input);
  assert.deepEqual(shown, Object.keys(ROW_SOURCES));
  for (const input of shown) assert.equal(sourceOf(SEND, input), ROW_SOURCES[input], `the ${input} row`);
  assert.ok(!JSON.stringify(send.data).includes("approvedBodies"), "the send step passes a list of its own");
});

test("every row is in the form the host's compiler reads", () => {
  const rows = refs[SEND].metadata.cinatra.publishRows;
  assert.ok(rows.length >= 1 && rows.length <= 4, "one to four rows");
  const sendInputs = titles(refs[SEND].inputs);
  const isLabel = (s, max) => typeof s === "string" && s.trim() !== "" && s === s.trim() && s.length <= max && !/[\r\n]/.test(s);
  const seen = new Set();
  for (const row of rows) {
    const kind = Object.hasOwn(row, "kind") ? row.kind : "text";
    assert.ok(["text", "list", "artifacts"].includes(kind), `row ${row.label}: kind ${kind}`);
    const keys = kind === "list" ? "columns,input,kind,label" : Object.hasOwn(row, "kind") ? "input,kind,label" : "input,label";
    assert.equal(Object.keys(row).sort().join(","), keys, `row ${row.label} has other keys`);
    assert.ok(isLabel(row.label, 60), `row ${row.label}: label`);
    assert.ok(sendInputs.includes(row.input), `row ${row.label} names no input of the send step`);
    assert.ok(!seen.has(row.input), `row ${row.label} repeats an input`);
    seen.add(row.input);
    if (kind === "artifacts") assert.ok(row.input.length <= 128, "an artifacts row's input fits its island ref");
    if (kind === "list") {
      assert.ok(row.columns.length >= 1 && row.columns.length <= 4);
      const fields = new Set();
      for (const column of row.columns) {
        assert.equal(Object.keys(column).sort().join(","), "field,label");
        assert.ok(isLabel(column.label, 60));
        assert.ok(isLabel(column.field, 64));
        assert.ok(!fields.has(column.field));
        fields.add(column.field);
      }
    }
  }
  assert.deepEqual([...seen], ROW_INPUTS);
});

test("no row shows an internal identifier (red: a row over the campaign, a reference, the digest or the run)", () => {
  const shown = refs[SEND].metadata.cinatra.publishRows.map((row) => row.input);
  for (const hidden of ["campaignId", "approvedDraftBundleRef", "confirmedRecipientsRef", "contentDigest", "agent_run_id"]) {
    assert.ok(!shown.includes(hidden), `a row shows ${hidden}`);
  }
});

test("the card's rows and the send's references trace to one source (red: a row fed from the start node past the read step, or the read step and the send reading different references)", () => {
  // The From row is the run's sender: the one the calling agent handed in, else the one the person picked, as the
  // sender check settled it (cinatra-ai/cinatra#6461).
  assert.equal(sourceOf(SEND, "senderEmail"), "sender_value.senderEmail");
  // The Recipients, Emails and Call to action rows come from the read step only.
  assert.equal(sourceOf(SEND, "recipients"), `${READ}.recipients`);
  assert.equal(sourceOf(SEND, "emailBodies"), `${READ}.emailBodies`);
  assert.equal(sourceOf(SEND, "callToAction"), `${READ}.callToAction`);
  // The read takes the run's two references; the send step takes none.
  for (const ref of ["approvedDraftBundleRef", "confirmedRecipientsRef"]) {
    assert.equal(sourceOf(READ_IN, ref), `start.${ref}`);
    assert.equal(inputOf(refs[SEND], ref), undefined, `the send step takes ${ref}`);
  }
  assert.equal(sourceOf(READ_IN, "emailBodies"), "start.emailBodies");
  assert.equal(sourceOf(READ_IN, "callToAction"), "start.callToAction");
  assert.equal(sourceOf("send_join_wrap", "emailBodies"), "start.emailBodies");
  assert.equal(sourceOf("resolve_send_wrap", "callToAction"), "start.callToAction");
  // The two objects it reads are the ones the references name, through the host's objects_read.
  assert.equal(sourceOf("read_send_list", "listRef"), "send_inputs.listRef");
  assert.equal(sourceOf("read_send_bundle", "bundleRef"), "send_inputs.bundleRef");
  for (const id of ["read_send_list", "read_send_bundle"]) assert.equal(refs[id].data.tool, "objects_read", id);
  assert.equal(refs.read_send_bodies.data.tool, "artifact_content_read");
  assert.equal(refs.read_send_bodies.data.input.objectType, "@cinatra-ai/email:body");
  // The one other publishing step is the test send in front of it, whose card the last test of this file reads.
  assert.equal(refs.test_send.metadata.cinatra.publishes, true);
  assert.equal(refs.test_send.metadata.cinatra.riskClass, "email_send");
  for (const step of Object.values(refs).filter((c) => c.id !== SEND && c.id !== "test_send")) {
    assert.notEqual(step.metadata?.cinatra?.publishes, true, `${step.id} publishes`);
    assert.ok([undefined, "read_only", "write"].includes(step.metadata?.cinatra?.riskClass), `${step.id} has the risk class ${step.metadata?.cinatra?.riskClass}`);
  }
  assert.equal(refs[READ].metadata.cinatra.riskClass, "read_only");
  assert.equal(refs[READ].metadata.cinatra.publishes, false);
  // A caller cannot hand in a recipient list of its own: the flow takes none.
  for (const owner of [oas, refs.start]) assert.equal(inputOf(owner, "recipients"), undefined);
  for (const flowInput of ["senderEmail", "callToAction", "emailBodies"]) {
    assert.ok(titles(oas.inputs).includes(flowInput) && titles(refs.start.inputs).includes(flowInput), `the flow takes no input ${flowInput}`);
  }
});

test("the sender, the bodies and the call to action default to empty only, so a run without bodies or a call to action never reaches the card, and a run without a sender asks for one first (red: another default on a value the calling agent hands in)", () => {
  for (const owner of [oas, refs.start]) {
    // The sender is hidden and handed in by the calling agent; empty, the flow's own choice asks the person
    // (cinatra-ai/cinatra#6461), and the sender check refuses a run that settles none, before the card.
    assert.equal(inputOf(owner, "senderEmail").default, "", "the sender's default is not the empty text");
    // The bodies and the call to action are hidden and come from the parent flow. A hidden input without a default is
    // refused by the host's check for a hidden input with no default, so the flow and its start step both declare the
    // empty value; the read step then refuses a run that hands in no bodies or no call to action, before the card.
    assert.deepEqual(inputOf(owner, "emailBodies").default, [], "the bodies' default is not the empty list");
    assert.equal(inputOf(owner, "callToAction").default, "", "the call to action's default is not the empty text");
  }
  for (const name of ROW_INPUTS) {
    assert.equal(Object.hasOwn(inputOf(refs[SEND], name), "default"), false, `the send step's ${name} has a default`);
  }
  // The read's check declares the empty value as the default of each output (an extract step keeps its default when
  // its program answers null), but that default never reaches the card: the send is reached only on the check's ok
  // branch, and the check answers ok only with the values, at least one email (the ok cases of the read's tests).
  const empty = { recipients: [], emailBodies: [], callToAction: "" };
  for (const name of ["recipients", "emailBodies", "callToAction"]) {
    const output = (refs[READ].outputs ?? []).find((entry) => entry.title === name);
    assert.ok(output, `the read step hands on no ${name}`);
    assert.deepEqual(output.default, empty[name], `the read step's ${name} has another default`);
  }
  for (const name of ["emailBodies", "callToAction"]) assert.equal(Object.hasOwn(inputOf(refs[READ_IN], name), "default"), false, `the read's ${name} has a default`);
  assert.deepEqual(refs[`${READ}_branch`].mapping, { ok: "ok" });
  // The run form asks for nothing: what the parent hands in is hidden, and a missing sender is asked by the flow's
  // own choice (cinatra-ai/cinatra#6461).
  const { required, hidden } = refs.start.metadata.cinatra;
  assert.equal(required, undefined);
  for (const name of ["senderEmail", "emailBodies", "callToAction"]) assert.ok(hidden.includes(name), `${name} is not hidden`);
});

test("the card's values are typed for their rows", () => {
  for (const bodies of [inputOf(refs[SEND], "emailBodies"), (refs[READ].outputs ?? []).find((entry) => entry.title === "emailBodies")]) {
    assert.equal(bodies.type, "array");
    // The shape an artifacts row reads, a list of { artifactId, representationRevisionId }, with the contact of
    // each body's draft, and the address and the subject the card shows for that draft.
    assert.deepEqual(bodies.json_schema.items.required, ["artifactId", "representationRevisionId", "contactId", "recipientEmail", "subject"]);
  }
  const recipients = [inputOf(refs[SEND], "recipients"), (refs[READ].outputs ?? []).find((entry) => entry.title === "recipients")];
  for (const entry of recipients) {
    assert.equal(entry.type, "array");
    assert.deepEqual(Object.keys(entry.json_schema.items.properties).sort(), ["artifactId", "company", "email", "name", "subject"]);
  }
  assert.equal(inputOf(refs[SEND], "callToAction").type, "string");
  assert.equal((refs[READ].outputs ?? []).find((entry) => entry.title === "callToAction").type, "string");
});

test("the card's other values are inputs of the send step that its model's text never prints", () => {
  const user = refs[SEND].data.user.replace(/\{#[\s\S]*?#\}/g, "");
  const printed = [...user.matchAll(/\{\{\s*([\s\S]*?)\s*\}\}/g)].map((m) => m[1]).join(" ");
  for (const name of CARD_INPUTS) {
    assert.ok(inputOf(refs[SEND], name), `the send step takes no ${name}, so the decision would not hold it`);
    assert.ok(!printed.includes(name), `the model's text prints ${name}`);
  }
});

test("no step takes or hands on a content digest: the host fills each call from the approved bodies the card showed", () => {
  assert.equal(inputOf(refs[SEND], "contentDigest"), undefined);
  assert.ok(!dataEdges.some((e) => e.source_output === "contentDigest" || e.destination_input === "contentDigest"));
  for (const step of Object.values(refs)) {
    assert.ok(!(step.outputs ?? []).some((entry) => entry.title === "contentDigest"), `${step.id} declares a contentDigest output`);
  }
});

test("the send step's texts name the publish card as the one place the person decides", () => {
  assert.ok(!JSON.stringify(refs[SEND].data).includes(PREVIEW_TOOL), "the send step names the preview tool");
  const description = refs[SEND].metadata.cinatra.description;
  assert.ok(description.includes("publish card"), "the send step's description does not name the publish card");
  for (const text of [description, oas.description]) {
    assert.doesNotMatch(text, /confirmation gate|send-confirmation|at the gate/i, "a text names the confirmation gate the flow no longer has");
  }
});

test("the test send's card shows From, the one test email with its address and subject, and the email itself, from the same sender as the send (red: a row added, removed, relabelled or fed from another step)", () => {
  assert.deepEqual(refs.test_send.metadata.cinatra.publishRows, [
    { label: "From", input: "senderEmail" },
    { kind: "list", label: "Test email", input: "recipients", columns: [{ label: "To", field: "email" }, { label: "Subject", field: "subject" }] },
    { kind: "artifacts", label: "Email", input: "emailBodies" },
  ]);
  assert.deepEqual(titles(refs.test_send.inputs), ["senderEmail", "recipients", "emailBodies"]);
  assert.equal(sourceOf("test_send", "senderEmail"), sourceOf(SEND, "senderEmail"));
  assert.equal(sourceOf("test_send", "recipients"), "test_address_check.recipients");
  assert.equal(sourceOf("test_send", "emailBodies"), "test_address_check.emailBodies");
  // The one email of the test is taken from the two lists the send's card shows.
  assert.equal(sourceOf("test_address_wrap", "recipients"), sourceOf(SEND, "recipients"));
  assert.equal(sourceOf("test_address_wrap", "bodies"), sourceOf(SEND, "emailBodies"));
  for (const name of ["recipients", "emailBodies"]) {
    const { minItems, maxItems } = inputOf(refs.test_send, name).json_schema;
    assert.deepEqual([minItems, maxItems], [1, 1], `the test send takes another number of ${name}`);
  }
  for (const input of refs.test_send.inputs) assert.equal(Object.hasOwn(input, "default"), false, `the test send's ${input.title} has a default`);
});

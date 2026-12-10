// The recipient filing of the delivery flow as generic flow steps
// (cinatra-ai/cinatra#5278, cinatra-ai/cinatra#5107): a jq check of the list
// reference, the host's object read, a jq check that builds one recipient record
// per recipient, and the host's many-save of those ready-made records. Before,
// the declared module recipient-records.mjs did this; every case below is one
// that module answered, run through the flow's own steps with the jq command
// line tool.
//
// Two differences from the module are intended and pinned here:
//   - the domain of an address is lower-cased in ASCII only: a domain with a
//     non-ASCII capital letter keeps that letter as written in its key (such a
//     label is not a valid domain form);
//   - jq refuses to read text in which an escape names a lone surrogate (the
//     module took such a value as it was), so a list with such a value answers
//     no verdict and the run is refused with the check's fallback sentence
//     before anything is saved.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const runner = await import("./send-steps-runner.mjs");
const { oas, fileRecipients, RunRefused, FILE_STEPS, READ_STEPS, RECIPIENT_TYPE } = runner;
const steps = oas.$referenced_components;

const LIST = "@cinatra-ai/campaigns:recipients";
const BOUND = { boundRun: true };
const FORBIDDEN = ["externalId", "external_id", "cinatraAgentRunId", "agent_run_id", "cinatra_agent_run_id", "cinatra_run_id"];

function makePorts({ list, readError, saveError }) {
  const calls = { reads: [], saves: [] };
  const ports = {
    objects: {
      async read(arg) {
        calls.reads.push(arg);
        if (readError) throw readError;
        return list;
      },
      async save(arg) {
        calls.saves.push(arg);
        if (saveError) throw saveError;
        return { objectId: `o-${calls.saves.length}` };
      },
    },
  };
  return { ports, calls };
}

const listOf = (data, type = LIST) => ({ objectId: "list-1", type, data });

async function refusal(promise) {
  const error = await promise.then(() => null, (e) => e);
  assert.ok(error instanceof RunRefused, `refused, not ${error}`);
  assert.ok(error.message.length > 0 && error.message.length <= 400);
  assert.ok(!/[\r\n]/.test(error.message));
  return error.message;
}

async function file(input, list) {
  const made = makePorts({ list });
  const host = [];
  const answer = await fileRecipients({ input, ports: made.ports }, host);
  return { answer, saves: made.calls.saves, reads: made.calls.reads, host };
}

const datas = (saves) => saves.map((s) => s.data);
const answerOf = ({ ok, filed, skipped }) => ({ ok, filed, skipped });

// ---- the declarations ----

test("D1 the filing is generic steps: two jq checks, the host's object read, run_refuse and the many-save of ready-made records; the package declares no tool", () => {
  assert.equal(Object.hasOwn(pkg.cinatra, "tools"), false);
  const tools = Object.fromEntries(FILE_STEPS.filter((id) => steps[id].component_type === "ApiNode").map((id) => [id, steps[id].data.tool]));
  assert.deepEqual(tools, {
    file_ref_refuse: "run_refuse",
    read_file_list: "objects_read",
    file_list_refuse: "run_refuse",
    file_recipients: "objects_save_many",
  });
  assert.deepEqual(Object.values(steps).filter((c) => c.data?.tool === "extension_tool"), []);
  for (const check of ["file_ref", "file_list"]) {
    assert.equal(steps[check].component_type, "PluginExtractNode");
    assert.equal(steps[check].llm_config, null, `${check} is not a model step`);
    assert.equal(steps[`${check}_refuse`].data.input.sentence, "{{ sentence }}");
  }
});

test("D2 the save step saves the recipient type from the records file_list built, and passes no run id as data", () => {
  const save = steps.file_recipients;
  assert.deepEqual(save.data, {
    tool: "objects_save_many",
    input: { type: RECIPIENT_TYPE, items: "{# pyagentspec-input-hint (do not remove): {{ items }} #}{{ items | tojson }}" },
    agent_run_id: "{{ agent_run_id }}",
  });
  assert.equal(save.metadata.cinatra.riskClass, "write");
  assert.equal(save.metadata.cinatra.publishes, false);
  const into = oas.data_flow_connections
    .filter((e) => e.destination_node.$component_ref === "file_recipients")
    .map((e) => `${e.source_node.$component_ref}.${e.source_output}>${e.destination_input}`);
  assert.deepEqual(into, ["file_list.items>items", "start.agent_run_id>agent_run_id"]);
  // The run reaches a record only as the host's marker, which the host turns into the run it bound.
  const program = steps.file_list.output_values.items;
  assert.match(program, /runId: \{boundRun: true\}/);
  assert.ok(!/agent_run_id|run-under-test/.test(program));
});

test("D3 the key, the address fallback and the domain rule are the program's own text", () => {
  const program = steps.file_list.output_values.items;
  assert.match(program, /\(\.contactId \| trimmed\) \/\/ \(\.recipientId \| trimmed\)/);
  assert.match(program, /if \.email == null then \.recipientEmail else \.email end/);
  assert.match(program, /"contact:" \+ \$c/);
  assert.match(program, /"email:" \+ \(\$a \| addresskey\)/);
  assert.match(program, /ascii_downcase/);
  assert.match(program, /then \.data\.confirmedRecipients elif \(\.data\.recipients \| type\) == "array" then \.data\.recipients else \[\] end/);
});

test("D4 the road: start, the reference check, the read, the list check, then the save or (no records) the read in front of the send; each refusal ends the run", () => {
  const edges = oas.control_flow_connections.map((e) => `${e.from_node.$component_ref}>${e.from_branch ?? ""}>${e.to_node.$component_ref}`);
  for (const edge of [
    "start>>file_ref_wrap", "file_ref_wrap>>file_ref", "file_ref>>file_ref_branch",
    "file_ref_branch>ok>read_file_list", "file_ref_branch>default>file_ref_refuse", "file_ref_refuse>>file_ref_refused", "file_ref_refused>>end",
    "read_file_list>>file_list_wrap", "file_list_wrap>>file_list", "file_list>>file_list_branch",
    "file_list_branch>ok>file_recipients", "file_list_branch>none>send_inputs_wrap", "file_list_branch>default>file_list_refuse",
    "file_list_refuse>>file_list_refused", "file_list_refused>>end", "file_recipients>>send_inputs_wrap",
  ]) assert.ok(edges.includes(edge), edge);
  assert.deepEqual(steps.file_list_branch.mapping, { none: "none", ok: "ok" });
  const ids = oas.nodes.map((n) => n.$component_ref);
  assert.deepEqual(ids.slice(1, 1 + FILE_STEPS.length), [...FILE_STEPS]);
  assert.equal(ids[1 + FILE_STEPS.length], READ_STEPS[0]);
});

// ---- the behaviour, case by case ----

const R1_ROWS = [
  { contactId: " c-1 ", email: " Ann@Example.org ", name: "Ann" },
  { contactId: "c-2", name: "Ben" },
  { email: "Cy@Example.org" },
  { recipientEmail: "dee@example.org" },
  { contactId: "c-1", email: "other@example.org" },
];

test("R1 one record per confirmed recipient, keyed by the contact or else by the address; a contact without an address is filed by its key alone; a repeated key is skipped", async () => {
  const { answer, saves, reads } = await file({ recipientsRef: " list-1 ", campaignId: "camp-1" }, listOf({ confirmedRecipients: R1_ROWS }));
  assert.deepEqual(reads, [{ objectId: "list-1" }]);
  assert.deepEqual(saves, [
    { type: RECIPIENT_TYPE, data: { runId: BOUND, contactKey: "contact:c-1", email: "Ann@Example.org", campaignId: "camp-1", confirmed: true } },
    { type: RECIPIENT_TYPE, data: { runId: BOUND, contactKey: "contact:c-2", campaignId: "camp-1", confirmed: true } },
    { type: RECIPIENT_TYPE, data: { runId: BOUND, contactKey: "email:Cy@example.org", email: "Cy@Example.org", campaignId: "camp-1", confirmed: true } },
    { type: RECIPIENT_TYPE, data: { runId: BOUND, contactKey: "email:dee@example.org", email: "dee@example.org", campaignId: "camp-1", confirmed: true } },
  ]);
  assert.equal(Object.hasOwn(saves[1].data, "email"), false);
  assert.deepEqual(answerOf(answer), { ok: true, filed: 4, skipped: 1 });
  assert.equal(answer.visited.at(-1), "file_recipients");
});

test("R1a blank keys fall back: a blank contactId takes the recipientId, a blank address leaves the address out, a present address is not replaced by recipientEmail", async () => {
  const { answer, saves } = await file({ recipientsRef: "list-1" }, listOf({
    confirmedRecipients: [
      { contactId: "c-9", email: "   " },
      { contactId: "  ", email: "Zed@Example.org" },
      { contactId: "", recipientId: " r-5 " },
      { contactId: "c-6", email: "  ", recipientEmail: "not-used@example.org" },
      { contactId: "c-7", email: null, recipientEmail: "used@example.org" },
    ],
  }));
  assert.deepEqual(datas(saves), [
    { runId: BOUND, contactKey: "contact:c-9", confirmed: true },
    { runId: BOUND, contactKey: "email:Zed@example.org", email: "Zed@Example.org", confirmed: true },
    { runId: BOUND, contactKey: "contact:r-5", confirmed: true },
    { runId: BOUND, contactKey: "contact:c-6", confirmed: true },
    { runId: BOUND, contactKey: "contact:c-7", email: "used@example.org", confirmed: true },
  ]);
  assert.deepEqual(answerOf(answer), { ok: true, filed: 5, skipped: 0 });
});

test("R1b the local part keeps its case and the domain is lower-cased: two addresses that differ in the local part's case are two recipients", async () => {
  const { answer, saves } = await file({ recipientsRef: "list-1" }, listOf({
    confirmedRecipients: [{ email: "Ann@Example.org" }, { email: "ann@example.org" }, { email: "Ann@EXAMPLE.ORG" }, { email: "a@b@C.org" }, { email: "No-At" }],
  }));
  assert.deepEqual(saves.map((s) => [s.data.contactKey, s.data.email]), [
    ["email:Ann@example.org", "Ann@Example.org"],
    ["email:ann@example.org", "ann@example.org"],
    ["email:a@b@c.org", "a@b@C.org"],
    ["email:No-At", "No-At"],
  ]);
  assert.deepEqual(answerOf(answer), { ok: true, filed: 4, skipped: 1 });
});

test("R1c INTENDED DIFFERENCE: the domain is lower-cased in ASCII only; a non-ASCII capital letter stays as written in the key", async () => {
  const { answer, saves } = await file({ recipientsRef: "list-1" }, listOf({
    confirmedRecipients: [{ email: "a@ÜBER.Example" }, { email: "a@über.example" }],
  }));
  assert.deepEqual(saves.map((s) => s.data.contactKey), ["email:a@Über.example", "email:a@über.example"]);
  assert.deepEqual(answerOf(answer), { ok: true, filed: 2, skipped: 0 });
});

test("R1d INTENDED DIFFERENCE: a lone surrogate in an address refuses the run with the fallback sentence, and nothing is saved", async () => {
  const { ports, calls } = makePorts({ list: listOf({ confirmedRecipients: [{ contactId: "c-1" }, { email: "a\ud800b@example.org" }] }) });
  const message = await refusal(fileRecipients({ input: { recipientsRef: "list-1" }, ports }));
  assert.equal(message, steps.file_list.outputs.find((o) => o.title === "sentence").default);
  assert.equal(message, "The recipients of this run could not be filed, so nothing is sent.");
  assert.equal(calls.saves.length, 0);
});

test("R2 the recipients array is used alone; confirmedRecipients wins when both are lists; a confirmedRecipients that is no list falls back", async () => {
  const only = await file({ recipientsRef: "list-1" }, listOf({ recipients: [{ contactId: "r-1", email: "r1@example.org" }, { contactId: "r-2", email: "r2@example.org" }] }));
  assert.deepEqual(only.saves.map((s) => s.data.contactKey), ["contact:r-1", "contact:r-2"]);
  assert.deepEqual(answerOf(only.answer), { ok: true, filed: 2, skipped: 0 });

  const both = await file({ recipientsRef: "list-1" }, listOf({ confirmedRecipients: [{ contactId: "w-1" }], recipients: [{ contactId: "l-1" }, { contactId: "l-2" }] }));
  assert.deepEqual(both.saves.map((s) => s.data.contactKey), ["contact:w-1"]);

  const notList = await file({ recipientsRef: "list-1" }, listOf({ confirmedRecipients: "x", recipients: [{ contactId: "l-1" }] }));
  assert.deepEqual(notList.saves.map((s) => s.data.contactKey), ["contact:l-1"]);
});

test("Z1 an empty list, or one with neither array, files nothing and is no error: the save is not called and the read in front of the send follows", async () => {
  for (const data of [{ confirmedRecipients: [] }, { recipients: [] }, {}, { confirmedRecipients: null }]) {
    const { answer, saves, host } = await file({ recipientsRef: "list-1", campaignId: "camp-1" }, listOf(data));
    assert.deepEqual(saves, []);
    assert.deepEqual(host.map((c) => c.tool), ["objects_read"]);
    assert.deepEqual(answerOf(answer), { ok: true, filed: 0, skipped: 0 });
    assert.ok(!answer.visited.includes("file_recipients"));
  }
});

test("R3 a refused save reaches the caller unchanged", async () => {
  const failure = new Error("save refused");
  const { ports } = makePorts({ list: listOf({ confirmedRecipients: [{ contactId: "a" }] }), saveError: failure });
  const caught = await fileRecipients({ input: { recipientsRef: "list-1" }, ports }).then(() => null, (e) => e);
  assert.strictEqual(caught, failure);
});

test("R4 a refused read reaches the caller unchanged and nothing is saved", async () => {
  const failure = new Error("read refused");
  const { ports, calls } = makePorts({ readError: failure });
  const caught = await fileRecipients({ input: { recipientsRef: "list-1" }, ports }).then(() => null, (e) => e);
  assert.strictEqual(caught, failure);
  assert.equal(calls.saves.length, 0);
});

test("R5 a missing or blank list reference is refused before any read", async () => {
  for (const input of [{}, { recipientsRef: "" }, { recipientsRef: "   " }, { recipientsRef: "　﻿" }]) {
    const { ports, calls } = makePorts({ list: listOf({}) });
    const message = await refusal(fileRecipients({ input, ports }));
    assert.equal(message, "The run names no confirmed recipient list to file records for.");
    assert.equal(calls.reads.length, 0);
    assert.equal(calls.saves.length, 0);
  }
});

test("R6 a list of another type, or one whose data is no object, is refused before any save", async () => {
  for (const list of [listOf({ confirmedRecipients: [{ contactId: "a" }] }, "@cinatra-ai/other:thing"), listOf(null), listOf([]), listOf("text"), null]) {
    const { ports, calls } = makePorts({ list });
    const message = await refusal(fileRecipients({ input: { recipientsRef: "list-1" }, ports }));
    assert.equal(message, "The confirmed recipient list of this run is not a recipient list.");
    assert.equal(calls.saves.length, 0);
  }
});

test("R7 a blank or missing campaignId leaves campaignId out of every record", async () => {
  for (const input of [{ recipientsRef: "list-1" }, { recipientsRef: "list-1", campaignId: "  " }]) {
    const { saves } = await file(input, listOf({ confirmedRecipients: [{ contactId: "a", email: "a@example.org" }, { email: "b@example.org" }] }));
    assert.equal(saves.length, 2);
    for (const save of saves) assert.equal(Object.hasOwn(save.data, "campaignId"), false);
  }
  const { saves } = await file({ recipientsRef: "list-1", campaignId: " camp-2 " }, listOf({ confirmedRecipients: [{ contactId: "a" }] }));
  assert.equal(saves[0].data.campaignId, "camp-2");
});

test("R8 no record holds a run or external key of the row or the input", async () => {
  const smuggled = Object.fromEntries(FORBIDDEN.map((key) => [key, "x-1"]));
  const { saves } = await file(
    { recipientsRef: "list-1", campaignId: "camp-1" },
    listOf({ confirmedRecipients: [{ contactId: "k-1", email: "kay@example.org", ...smuggled, nested: { ...smuggled } }] }),
  );
  assert.deepEqual(saves, [
    { type: RECIPIENT_TYPE, data: { runId: BOUND, contactKey: "contact:k-1", email: "kay@example.org", campaignId: "camp-1", confirmed: true } },
  ]);
});

test("R9 a row that is not a recipient, or names neither a contact nor an address, refuses the run before any record is saved, naming its position", async () => {
  const notRow = ["not-an-object", null, ["c-array"], 7];
  const noKey = [{ name: "Nobody" }, { contactId: "  ", email: "   " }, { contactId: 7, recipientEmail: null }, { email: false, recipientEmail: "x@example.org" }];
  for (const [rows, sentence] of [
    [notRow, "Confirmed recipient 3 of this run is not a recipient row, so no recipient record is filed for this run."],
    [noKey, "Confirmed recipient 3 of this run names neither a contact nor an address, so no recipient record is filed for this run."],
  ]) {
    for (const row of rows) {
      const { ports, calls } = makePorts({ list: listOf({ confirmedRecipients: [{ contactId: "a", email: "a@example.org" }, { contactId: "a" }, row, { name: "later" }] }) });
      assert.equal(await refusal(fileRecipients({ input: { recipientsRef: "list-1" }, ports })), sentence, JSON.stringify(row));
      assert.equal(calls.saves.length, 0);
    }
  }
});

// The send's read refuses a confirmed recipient list of more than 50 rows
// (TOO_MANY_RECIPIENTS, in send_join). The filing runs earlier, holds the same
// bound over the same count (the rows as handed in, a repeat counted as well),
// and so files nothing for a list the send is certain to refuse.

const uniqueRows = (count) => Array.from({ length: count }, (_, k) => ({ contactId: `c-${k + 1}`, email: `p${k + 1}@example.org` }));

async function assertTooManyRecipients(data) {
  const { ports, calls } = makePorts({ list: listOf(data) });
  const message = await refusal(fileRecipients({ input: { recipientsRef: "list-1" }, ports }));
  assert.match(message, /^TOO_MANY_RECIPIENTS: /);
  assert.match(message, /\b50\b/);
  assert.equal(calls.saves.length, 0);
}

test("L1 51 rows are refused with the send's code and nothing is saved", async () => {
  await assertTooManyRecipients({ confirmedRecipients: uniqueRows(51) });
  await assertTooManyRecipients({ recipients: uniqueRows(51) });
  await assertTooManyRecipients({ confirmedRecipients: [...uniqueRows(50), ...uniqueRows(10)] });
  await assertTooManyRecipients({ confirmedRecipients: [...uniqueRows(50), "not-a-row"] });
});

test("L2 50 rows are saved; a repeat within 50 rows is skipped", async () => {
  const exact = await file({ recipientsRef: "list-1" }, listOf({ confirmedRecipients: uniqueRows(50) }));
  assert.deepEqual(answerOf(exact.answer), { ok: true, filed: 50, skipped: 0 });
  assert.equal(exact.saves.length, 50);
  const repeated = await file({ recipientsRef: "list-1" }, listOf({ confirmedRecipients: [...uniqueRows(40), ...uniqueRows(10)] }));
  assert.deepEqual(answerOf(repeated.answer), { ok: true, filed: 40, skipped: 10 });
});

test("L3 the filing and the send's read take one limit", () => {
  const filing = [...steps.file_list.output_values.items.matchAll(/\(\$R \| length\) > (\d+)/g)].map((m) => Number(m[1]));
  const read = [...steps.send_join.output_values.verdict.matchAll(/\(\$R \| length\) > (\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual(filing, [50]);
  assert.deepEqual(read, filing);
});

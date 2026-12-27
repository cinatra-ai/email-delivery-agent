// The flow's read of what the send mails - cinatra-ai/cinatra#3089; generic
// steps since cinatra-ai/cinatra#5107 (before, the declared module
// send-contents.mjs, whose cases these are, kept with the same inputs, outputs
// and sentences).
//
// The read reads the two references the send start reads (the approved draft
// bundle and the confirmed recipient list) and gives the publish card the
// recipients the send mails and the body revisions of the drafts it mails. The
// arms RUN the flow's steps (the runner below: the templates, the jq
// programs through the jq command line tool, the branches, and a stand-in host
// for objects_read, the batch artifact_content_read and run_refuse) and compare
// the answer with a copy of the send start's own reading of the same two objects
// (cinatra src/lib/trigger-email-send-use-cases.ts at c35e539a6, runInitialSend:
// the drafts under `drafts`, the address from recipientEmailFor, the body as
// `draft.body ?? draft.bodyHtml ?? ""`, a draft without an address not mailed).
//
// What these arms prove about the recipients: the card lists the addresses the
// send start hands to the email pipeline for the drafts of the bundle and the
// list. They do not prove whom the pipeline finally mails. When the workspace's
// development-mode recipient override is on, the pipeline replaces every
// address with the configured override address (and empties cc and bcc); no
// step of the read can read that setting, so the copy below models the send
// start only, up to the address it hands on.
//
// The card's values are bound to the send. Each approved body the read hands
// on carries the address and the subject of its draft as the read found them,
// the same address and subject the card's Recipients row shows for that draft.
// The send start compares, entry for entry, the contact, the address it
// resolves (outer white space removed, then exactly, the case included) and the
// subject it mails with the approved entry, and refuses the whole send before
// any mail on a difference. The copy below models that comparison too.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra", "oas.json"), "utf8"));

// ---- the runner of the flow's send steps ----
//
// Runs the flow's read of what the send mails (cinatra-ai/cinatra#5107; before,
// the declared module send-contents.mjs) and its recipient filing
// (cinatra-ai/cinatra#5278; before, the declared module recipient-records.mjs)
// as the runtime wires them: it follows the control and data edges,
// renders the template steps, runs the extract steps' jq programs with the jq
// command line tool, takes the branch the mapping names, and answers each host
// call from a stand-in:
//
//   objects_read           the objects port's own read (cinatra
//                          src/lib/extension-scoped-tools.ts, runObjectsRead):
//                          { objectId, type, data } of the object the port
//                          returns, as JSON;
//   artifact_content_read  the batch form (extension-artifact-reads.ts,
//                          extensionArtifactContentsRead): one single read per
//                          reference, in order, with the named type, each bounded
//                          to the per-read cap and to what the 1 MiB total still
//                          allows; an entry the single read refuses answers a null
//                          text and a reason, an entry past the total answers
//                          `total-cap`;
//   objects_save_many      the ready-made records form (extension-objects-port.ts,
//                          createExtensionObjectsSaveMany): `items` arrives as
//                          JSON text and is parsed first; a list of 1 to 100
//                          records, each saved through the objects port's own
//                          save in order, as { type, data };
//   run_refuse             the step's sentence, thrown as the refusal the run
//                          fails with.
//
// The runtime's extract step splits its text at code fences and takes the first
// value of each jq program; an output whose program answers null or fails keeps
// its declared default. An input whose source did not run takes its default.
//
// `sendContents({ input, ports })` has the shape of the removed module's call:
// the input names the two references, the bodies and the call to action; the
// ports answer the objects (`objects.read`) and the body texts
// (`artifacts.contentRead`). It answers { recipients, emailBodies, callToAction }
// or throws RunRefused with the sentence the run fails with; a failure of a
// port's read reaches the caller unchanged, as it fails the read step and the run.
// `fileRecipients({ input, ports })` has the shape of the removed filing
// module's call: the input names the list and the campaign; the ports answer
// the list (`objects.read`) and keep each record (`objects.save`). It answers
// { ok, filed, skipped } or throws RunRefused with the sentence the run fails
// with.

const refs = oas.$referenced_components;

/** The steps of the read, in their order on the road. */
const READ_STEPS = Object.freeze([
  "send_inputs_wrap", "send_inputs", "send_inputs_branch", "send_inputs_refuse", "send_inputs_refused",
  "read_send_list", "send_list_wrap", "send_list", "send_list_branch", "send_list_refuse", "send_list_refused",
  "read_send_bundle", "send_join_wrap", "send_join", "send_join_branch", "send_join_refuse", "send_join_refused",
  "read_send_bodies", "resolve_send_wrap", "resolve_send", "resolve_send_branch", "resolve_send_refuse", "resolve_send_refused",
]);
/** The steps of the recipient filing, in their order on the road. */
const FILE_STEPS = Object.freeze([
  "file_ref_wrap", "file_ref", "file_ref_branch", "file_ref_refuse", "file_ref_refused",
  "read_file_list", "file_list_wrap", "file_list", "file_list_branch", "file_list_refuse", "file_list_refused",
  "file_recipients",
]);
const RECIPIENT_TYPE = "@cinatra-ai/email:recipient";
/** The most records one many-save takes (extension-objects-port.ts). */
const SAVE_MANY_MAX_ITEMS = 100;

/** The four checks, each with the step its ok branch goes on to. */
const CHECKS = Object.freeze([
  ["send_inputs", "read_send_list"],
  ["send_list", "read_send_bundle"],
  ["send_join", "read_send_bodies"],
  ["resolve_send", "test_address_gate"],
]);

const BODY_TYPE = "@cinatra-ai/email:body";
/** The host's cap of one text read and of a batch in all (extension-artifact-reads.ts). */
const READ_CAP_BYTES = 256 * 1024;
const BATCH_TOTAL_BYTES = 4 * READ_CAP_BYTES;

class RunRefused extends Error {
  constructor(sentence) {
    super(sentence);
    this.name = "RunRefused";
  }
}

const refOf = (r) => r?.$component_ref;
const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

/** Jinja's `tojson` (htmlsafe_json_dumps): JSON with <, >, & and ' as \u escapes. */
const jinjaToJson = (value) =>
  JSON.stringify(value ?? null).replace(/[<>&']/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

function renderTemplate(step, inputs) {
  if (/\{\{|\{%|\{#/.test(step.template.replace(TEMPLATE_SLOT, ""))) {
    throw new Error(`${step.id}: a template form this trace does not render`);
  }
  return step.template.replace(TEMPLATE_SLOT, (_, name) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`${step.id}: the slot ${name} has no input`);
    return jinjaToJson(inputs[name]).replace(/`/g, "\\u0060");
  });
}

function jq(program, text) {
  try {
    return JSON.parse(execFileSync("jq", ["-c", program], {
      input: text, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024,
    }));
  } catch {
    return null;
  }
}

function extract(step, text) {
  assert.equal(text.includes("```"), false, `${step.id} is given no code fence`);
  JSON.parse(text);
  const outputs = {};
  for (const output of step.outputs) {
    const answer = jq(step.output_values[output.title], text);
    outputs[output.title] = answer === null ? output.default : answer;
  }
  return outputs;
}

/** An ApiNode's call body: comments dropped, `{{ x | tojson }}` as Jinja's JSON, `{{ x }}` as text. */
function fill(value, inputs) {
  if (typeof value === "string") {
    const has = (name) => {
      if (!Object.hasOwn(inputs, name)) throw new Error(`the slot ${name} has no input`);
      return inputs[name];
    };
    return value
      .replace(/\{#[\s\S]*?#\}/g, "")
      .replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(\|\s*tojson)?\s*\}\}/g,
        (_, name, json) => json ? jinjaToJson(has(name)) : String(has(name)));
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, inputs));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, inputs)]));
  return value;
}

/**
 * Runs the steps from `from` until one of `stops` (not run) or a run_refuse.
 * `given` holds the values of steps outside the traced stretch ("step.output").
 */
async function trace(host, from, stops, given = {}, showMessage) {
  const produced = new Map(Object.entries(given));
  const visited = [];
  const inputsOf = (id) => {
    const node = refs[id];
    const inputs = {};
    for (const input of node.inputs ?? []) {
      const edges = oas.data_flow_connections.filter(
        (e) => refOf(e.destination_node) === id && e.destination_input === input.title,
      );
      assert.ok(edges.length <= 1, `${id}.${input.title} has one source`);
      const key = edges[0] && `${refOf(edges[0].source_node)}.${edges[0].source_output}`;
      if (key && produced.has(key)) inputs[input.title] = produced.get(key);
      else if (Object.hasOwn(input, "default")) inputs[input.title] = input.default;
      else throw new Error(`${id}.${input.title} has no value`);
    }
    return inputs;
  };
  const next = (id, branch) => {
    const edges = oas.control_flow_connections.filter(
      (e) => refOf(e.from_node) === id && (branch === undefined ? e.from_branch == null : e.from_branch === branch),
    );
    assert.equal(edges.length, 1, `${id} has one edge for ${branch ?? "next"}`);
    return refOf(edges[0].to_node);
  };
  let id = from;
  for (let steps = 0; steps < 60; steps += 1) {
    if (stops.includes(id)) return { stop: id, produced, visited };
    visited.push(id);
    const node = refs[id];
    const inputs = inputsOf(id);
    const set = (outputs) => {
      for (const [k, v] of Object.entries(outputs)) produced.set(`${id}.${k}`, v);
    };
    if (node.component_type === "OutputMessageNode" && showMessage) {
      showMessage(fill(node.message, inputs));
      id = next(id);
    } else if (node.component_type === "PluginTemplateNode") {
      set({ output: renderTemplate(node, inputs) });
      id = next(id);
    } else if (node.component_type === "PluginExtractNode") {
      set(extract(node, inputs.text));
      id = next(id);
    } else if (node.component_type === "BranchingNode") {
      const branch = Object.hasOwn(node.mapping, inputs.verdict) ? node.mapping[inputs.verdict] : "default";
      id = next(id, branch);
    } else if (node.component_type === "ApiNode") {
      const body = fill(node.data, inputs);
      let answer;
      try {
        answer = await host(body.tool, body.input);
      } catch (e) {
        if (e instanceof RunRefused) {
          assert.equal(next(id), `${id}d`, `${id} is followed by its closing message`);
          assert.equal(next(`${id}d`), "end");
        }
        throw e;
      }
      const outputs = {};
      for (const o of node.outputs) {
        if (answer?.[o.title] !== undefined) outputs[o.title] = answer[o.title];
        else if (Object.hasOwn(o, "default")) outputs[o.title] = o.default;
        else throw new Error(`${id}: the answer has no ${o.title} and the output no default`);
      }
      set(outputs);
      id = next(id);
    } else {
      throw new Error(`${id}: a step this trace does not run (${node.component_type})`);
    }
  }
  throw new Error("the trace did not stop");
}

/** The host's batch content read over `ports.artifacts.contentRead`, as extensionArtifactContentsRead answers. */
async function batchRead(ports, input) {
  assert.equal(typeof input.references, "string", "a flow hands the references as JSON text");
  assert.ok(input.references.length <= 100 * 512, "the references text is within the host's bound");
  const references = JSON.parse(input.references);
  assert.ok(Array.isArray(references) && references.length >= 1 && references.length <= 100);
  assert.equal(input.objectType, BODY_TYPE);
  const entryCap = Math.min(Math.max(1, input.maxBytes ?? READ_CAP_BYTES), READ_CAP_BYTES);
  let spent = 0;
  const contents = [];
  for (const reference of references) {
    assert.equal(typeof reference.artifactId, "string");
    const requested = reference.representationRevisionId ?? null;
    const room = BATCH_TOTAL_BYTES - spent;
    if (room <= 0) {
      contents.push({ artifactId: reference.artifactId, representationRevisionId: requested, text: null, truncated: false, reason: "total-cap" });
      continue;
    }
    const maxBytes = Math.min(entryCap, room);
    try {
      const read = await ports.artifacts.contentRead({
        artifactId: reference.artifactId,
        ...(reference.representationRevisionId ? { representationRevisionId: reference.representationRevisionId } : {}),
        objectType: input.objectType,
        maxBytes,
      });
      // The single read checks the named type on the row it reads (extensionArtifactGet).
      if (!read || read.objectType !== input.objectType) {
        contents.push({ artifactId: reference.artifactId, representationRevisionId: requested, text: null, truncated: false, reason: "type-mismatch" });
        continue;
      }
      if (typeof read.text !== "string") {
        contents.push({ artifactId: reference.artifactId, representationRevisionId: requested, text: null, truncated: false, reason: "not-text" });
        continue;
      }
      // The host reads at most maxBytes of the representation and says so.
      const bytes = Buffer.from(read.text, "utf8");
      const cut = bytes.length > maxBytes;
      const text = cut ? bytes.subarray(0, maxBytes).toString("utf8") : read.text;
      spent += Math.min(bytes.length, maxBytes);
      contents.push({
        artifactId: reference.artifactId,
        representationRevisionId: read.representationRevisionId ?? requested,
        text,
        truncated: cut || read.truncated === true,
      });
    } catch {
      contents.push({ artifactId: reference.artifactId, representationRevisionId: requested, text: null, truncated: false, reason: "read-failed" });
    }
  }
  return JSON.parse(JSON.stringify({ contents }));
}

/** The many-save's ready-made records form over `ports.objects.save`: every record is checked before the first save. */
async function saveMany(ports, input) {
  const items = typeof input.items === "string" ? JSON.parse(input.items) : input.items;
  assert.ok(Array.isArray(items) && items.length >= 1 && items.length <= SAVE_MANY_MAX_ITEMS, "items is a list of 1 to 100 records");
  for (const data of items) {
    assert.ok(data && typeof data === "object" && !Array.isArray(data), "a record is an object");
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === "object") assert.deepEqual(value, { boundRun: true }, `${key} is the run marker or plain data`);
    }
  }
  const saved = [];
  for (const data of items) saved.push(await ports.objects.save({ type: input.type, data }));
  return { type: input.type, saved };
}

/** The host stand-in: objects_read, the batch content read and the many-save over the ports, run_refuse as the refusal. */
function hostOf(ports, calls = []) {
  return async (tool, input) => {
    calls.push({ tool, input });
    if (tool === "run_refuse") throw new RunRefused(input.sentence);
    if (tool === "objects_read") {
      const row = await ports.objects.read({ objectId: input.objectId });
      return JSON.parse(JSON.stringify({ objectId: input.objectId, type: row?.type, data: row?.data }) ?? "{}");
    }
    if (tool === "artifact_content_read") return batchRead(ports, input);
    if (tool === "objects_save_many") return saveMany(ports, input);
    throw new Error(`tool ${tool} is not used by the read`);
  };
}

/**
 * The start's value of the bodies for a module-style input: the removed step
 * rendered the start's value with tojson and the module parsed that text, so a
 * text here stands for the value it parses to.
 */
function bodiesValue(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** The read, called as the removed module was called. `calls` collects the host calls. */
async function sendContents({ input, ports }, calls = []) {
  const given = { "start.agent_run_id": "run-under-test" };
  given["start.confirmedRecipientsRef"] = input?.recipientsRef ?? "";
  given["start.approvedDraftBundleRef"] = input?.draftBundleRef ?? "";
  given["start.emailBodies"] = input?.emailBodies === undefined ? [] : bodiesValue(input.emailBodies);
  given["start.callToAction"] = input?.callToAction ?? null;
  const r = await trace(hostOf(ports, calls), "send_inputs_wrap", ["test_address_gate"], given);
  return {
    recipients: r.produced.get("resolve_send.recipients"),
    emailBodies: r.produced.get("resolve_send.emailBodies"),
    callToAction: r.produced.get("resolve_send.callToAction"),
  };
}

/** The recipient filing, called as the removed module was called. `calls` collects the host calls. */
async function fileRecipients({ input, ports }, calls = []) {
  const given = { "start.agent_run_id": "run-under-test" };
  given["start.confirmedRecipientsRef"] = input?.recipientsRef ?? "";
  given["start.campaignId"] = input?.campaignId ?? "";
  const r = await trace(hostOf(ports, calls), "file_ref_wrap", ["send_inputs_wrap"], given);
  return {
    ok: r.produced.get("file_list.ok"),
    filed: r.produced.get("file_list.filed"),
    skipped: r.produced.get("file_list.skipped"),
    visited: r.visited,
  };
}

// ---- the send read's cases (cinatra-ai/cinatra#3089) ----

const extensionTool = sendContents;

const BUNDLE_REF = "6f1c2a9e-3b4d-4e5f-8a7b-1c2d3e4f5a6b";
const LIST_REF = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const LIST = {
  objectId: LIST_REF,
  type: "@cinatra-ai/campaigns:recipients",
  data: {
    confirmedRecipients: [
      { contactId: "c-1", name: "Ada Lovelace", email: "ada@example.com", company: "Example One" },
      { contactId: "c-2", firstName: "Ben", lastName: "Hill", email: "ben@example.com", companyName: "Example Two" },
      { contactId: "c-3", name: "Cy Noaddress", company: "Example Three" },
    ],
  },
};
const BUNDLE = {
  objectId: BUNDLE_REF,
  type: "@cinatra-ai/campaigns:email-draft-bundle",
  data: {
    drafts: [
      { recipientId: "c-1", recipientName: "Ada Lovelace", recipientEmail: "ada@example.com", subject: "One", body: "Hello Ada,\n\nOne idea. Book a call." },
      { contactId: "c-2", subject: "Two", body: "Hello Ben,\n\nAnother idea. Book a call." },
      { recipientId: "c-3", recipientName: "Cy Noaddress", recipientEmail: "", subject: "Three", body: "Hello Cy." },
    ],
  },
};
const BODIES = [
  { artifactId: "a-1", representationRevisionId: "r-1" },
  { artifactId: "a-2", representationRevisionId: "r-2" },
  { artifactId: "a-3", representationRevisionId: "r-3" },
];
// The draft without an address (c-3) does not carry the call to action: the send does not mail it.
const CALL_TO_ACTION = "Book a call.";
const TEXTS = { "a-1": "Hello Ada,\n\nOne idea. Book a call.\n", "a-2": "Hello Ben,\n\nAnother idea. Book a call.", "a-3": "Hello Cy." };

function ports({ objects = { [LIST_REF]: LIST, [BUNDLE_REF]: BUNDLE }, texts = TEXTS, type = BODY_TYPE, truncated = false } = {}) {
  const reads = [];
  return {
    reads,
    objects: {
      async read({ objectId }) {
        reads.push(objectId);
        const found = objects[objectId];
        if (!found) throw new Error("not an object of this run");
        return structuredClone(found);
      },
      async save() {
        throw new Error("the read step saved a record");
      },
    },
    artifacts: {
      async contentRead({ artifactId, representationRevisionId, objectType }) {
        assert.equal(objectType, BODY_TYPE, "the read names the body type it expects");
        if (!(artifactId in texts)) throw new Error("not an artifact this run's organisation can see");
        return { artifactId, representationRevisionId, objectType: type, mime: "text/markdown", text: texts[artifactId], truncated };
      },
      async list() {
        throw new Error("the read step listed artifacts");
      },
    },
  };
}

const call = (input, p = ports()) => extensionTool({ input, ports: p });
const fullInput = (emailBodies = JSON.stringify(BODIES), callToAction = CALL_TO_ACTION) => ({ recipientsRef: LIST_REF, draftBundleRef: BUNDLE_REF, emailBodies, callToAction });

/** The contact key of a draft as the sender derives it: contactId, else recipientId, each trimmed first, a blank one absent. */
const senderContactOf = (item) => {
  for (const value of [item.contactId, item.recipientId]) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
};

/** A copy of the send start's reading: the address it hands on for each draft, with which contact, subject and body (before any override of the pipeline). */
function sendMails(bundle, list) {
  const recipients = list.data.confirmedRecipients ?? list.data.recipients ?? [];
  const drafts = bundle.data.drafts ?? bundle.data.confirmedRecipients ?? [];
  const mails = [];
  for (const draft of drafts) {
    const contact = senderContactOf(draft);
    let to = null;
    if (draft.recipientEmail) to = draft.recipientEmail;
    else if (draft.email) to = draft.email;
    else if (contact !== undefined) {
      const match = recipients.find((r) => senderContactOf(r) === contact);
      to = match?.email || match?.recipientEmail || null;
    }
    to = typeof to === "string" ? to.trim() : "";
    if (to === "") continue;
    mails.push({ to, contact, subject: draft.subject, body: draft.body ?? draft.bodyHtml ?? "" });
  }
  return mails;
}

/**
 * A copy of the send start's comparison of the approved bodies with what it mails: the list is compared with the
 * messages entry for entry, and each entry must name the contact, the address (outer white space removed, then
 * byte for byte) and the subject of its message. One difference refuses the whole send, before any mail.
 * Returns the refusal, or null when the send goes.
 */
function sendRefusal(mails, approvedBodies) {
  if (approvedBodies.length !== mails.length) return `${approvedBodies.length} approved bodies for ${mails.length} messages`;
  for (const [index, mail] of mails.entries()) {
    const entry = approvedBodies[index];
    if (entry.contactId !== mail.contact) return `the contact of message ${index + 1} differs`;
    if (String(entry.recipientEmail).trim() !== mail.to) return `the address of contact ${mail.contact} differs`;
    if (entry.subject !== mail.subject) return `the subject of contact ${mail.contact} differs`;
  }
  return null;
}

async function refusal(promise) {
  const error = await promise.then(
    () => assert.fail("the call was not refused"),
    (e) => e,
  );
  assert.equal(error.name, "RunRefused");
  return error.message;
}

test("the package declares no send_contents module and no step calls one: the read is the flow's own generic steps", () => {
  assert.equal((pkg.cinatra.tools ?? []).some((t) => t.name === "send_contents"), false);
  assert.ok(!JSON.stringify(oas).includes("send_contents"), "a step still names send_contents");
  assert.ok(!JSON.stringify(pkg).includes("send-contents"), "the manifest still names the module");
});

test("the card's recipients and bodies are exactly the drafts the send mails, from the same two references", async () => {
  const p = ports();
  const answer = await call(fullInput(), p);
  assert.deepEqual(p.reads.sort(), [BUNDLE_REF, LIST_REF].sort(), "the step reads the two references the send start reads");
  assert.deepEqual(answer, {
    recipients: [
      { artifactId: BODIES[0].artifactId, name: "Ada Lovelace", email: "ada@example.com", company: "Example One", subject: "One" },
      { artifactId: BODIES[1].artifactId, name: "Ben Hill", email: "ben@example.com", company: "Example Two", subject: "Two" },
    ],
    emailBodies: [
      { ...BODIES[0], contactId: "c-1", recipientEmail: "ada@example.com", subject: "One" },
      { ...BODIES[1], contactId: "c-2", recipientEmail: "ben@example.com", subject: "Two" },
    ],
    callToAction: CALL_TO_ACTION,
  });
  const mails = sendMails(BUNDLE, LIST);
  assert.deepEqual(answer.recipients.map((r) => r.email), mails.map((m) => m.to), "the card lists the addresses the send start addresses, from the bundle and the list");
  const shown = answer.emailBodies.map((b) => TEXTS[b.artifactId].replace(/\s+$/, ""));
  assert.deepEqual(shown, mails.map((m) => m.body.replace(/\s+$/, "")), "the card shows the bodies the send mails");
  assert.deepEqual(answer.recipients.map((r) => r.subject), mails.map((m) => m.subject), "the card shows the subjects the send mails");
  assert.equal(sendRefusal(mails, answer.emailBodies), null, "the send refuses the bodies the card showed");
});

// ---- the address and the subject of each email ----

// cinatra#4860: the host fills each email_send call's address and subject from the Recipients line whose artifactId is
// the call's item, so every line names the artifact id of the mail body at its own position.
test("each Recipients line carries the artifact id of the mail body at the same position, and the two lists have one length and order", async () => {
  for (const input of [fullInput()]) {
    const answer = await call(input);
    assert.equal(answer.recipients.length, answer.emailBodies.length);
    assert.deepEqual(answer.recipients.map((r) => r.artifactId), answer.emailBodies.map((b) => b.artifactId));
    assert.equal(new Set(answer.recipients.map((r) => r.artifactId)).size, answer.recipients.length, "two lines name one mail body");
    for (const line of answer.recipients) assert.deepEqual(Object.keys(line), ["artifactId", "name", "email", "company", "subject"]);
  }
});

test("the Recipients item schema declares artifactId on both sides of the edge into the send", () => {
  const steps = oas.$referenced_components;
  for (const list of [steps.resolve_send.outputs, steps.send.inputs]) {
    const recipients = list.find((entry) => entry.title === "recipients");
    assert.deepEqual(recipients.json_schema.items.properties.artifactId, { type: "string" });
  }
});

test("each approved body carries the address and the subject that the card's Recipients row shows for the same draft", async () => {
  const answer = await call(fullInput());
  assert.equal(answer.emailBodies.length, answer.recipients.length);
  answer.emailBodies.forEach((body, index) => {
    const line = answer.recipients[index];
    assert.equal(body.recipientEmail, line.email, `body ${index + 1}: the address differs from the card's line`);
    assert.equal(body.subject, line.subject, `body ${index + 1}: the subject differs from the card's line`);
    assert.deepEqual(Object.keys(body).sort(), ["artifactId", "contactId", "recipientEmail", "representationRevisionId", "subject"]);
  });
});

test("the address a draft takes from the recipient list is the one its approved body carries", async () => {
  // Ben's draft has no address of its own; the send takes the list's address for his contact.
  const answer = await call(fullInput());
  assert.equal(answer.emailBodies[1].recipientEmail, "ben@example.com");
  assert.equal(answer.recipients[1].email, "ben@example.com");
});

test("an address or a subject that changes after the card was shown refuses the send in the model of the send start", async () => {
  const answer = await call(fullInput());
  // The same address with outer space is the same address; the same letters in another case are not.
  const spaced = structuredClone(BUNDLE);
  spaced.data.drafts[0].recipientEmail = "  ada@example.com ";
  assert.equal(sendRefusal(sendMails(spaced, LIST), answer.emailBodies), null);
  for (const recasedAddress of ["ADA@example.com", "Ada@example.com", "ada@EXAMPLE.com", "  ada@Example.com "]) {
    const recased = structuredClone(BUNDLE);
    recased.data.drafts[0].recipientEmail = recasedAddress;
    assert.match(sendRefusal(sendMails(recased, LIST), answer.emailBodies), /address of contact c-1/, recasedAddress);
  }
  const readdressed = structuredClone(LIST);
  readdressed.data.confirmedRecipients[1].email = "someone-else@example.com";
  assert.match(sendRefusal(sendMails(BUNDLE, readdressed), answer.emailBodies), /address of contact c-2/);
  const resubjected = structuredClone(BUNDLE);
  resubjected.data.drafts[0].subject = "One, changed";
  assert.match(sendRefusal(sendMails(resubjected, LIST), answer.emailBodies), /subject of contact c-1/);
});

test("a mailed draft whose subject is missing or blank is refused before the card", async () => {
  for (const subject of [undefined, "", "   ", 7]) {
    const bundle = structuredClone(BUNDLE);
    if (subject === undefined) delete bundle.data.drafts[1].subject;
    else bundle.data.drafts[1].subject = subject;
    const message = await refusal(call(fullInput(), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle } })));
    assert.match(message, /^SUBJECT_MISSING: /);
    assert.match(message, /draft 2 /);
  }
});

test("a draft the send does not mail needs no subject", async () => {
  const bundle = structuredClone(BUNDLE);
  delete bundle.data.drafts[2].subject;
  const answer = await call(fullInput(), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle } }));
  assert.equal(answer.emailBodies.length, 2);
});

test("the subject is handed on as the draft holds it, which is the subject the send mails", async () => {
  const bundle = structuredClone(BUNDLE);
  bundle.data.drafts[0].subject = "  One  ";
  const answer = await call(fullInput(), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle } }));
  assert.equal(answer.emailBodies[0].subject, "  One  ");
  assert.equal(answer.recipients[0].subject, "  One  ");
  assert.equal(sendRefusal(sendMails(bundle, LIST), answer.emailBodies), null);
});

test("a list already parsed is taken as it is", async () => {
  const answer = await call(fullInput(structuredClone(BODIES)));
  assert.equal(answer.emailBodies.length, 2);
});

test("a run without email bodies, or with a body short, is refused before the card", async () => {
  await refusal(call({ recipientsRef: LIST_REF, draftBundleRef: BUNDLE_REF, callToAction: CALL_TO_ACTION }));
  for (const bodies of [null, "", "[]", "not json", JSON.stringify(BODIES.slice(0, 2)), JSON.stringify({ a: 1 })]) {
    await refusal(call(fullInput(bodies)));
  }
  await refusal(call(fullInput(JSON.stringify([BODIES[0], { artifactId: "a-2" }, BODIES[2]]))));
});

test("a run without either reference is refused before any read", async () => {
  for (const input of [{ draftBundleRef: BUNDLE_REF, emailBodies: "[]" }, { recipientsRef: LIST_REF, emailBodies: "[]" }, { recipientsRef: " ", draftBundleRef: BUNDLE_REF }]) {
    const p = ports();
    await refusal(call(input, p));
    assert.deepEqual(p.reads, []);
  }
});

test("a body revision that is not the body of its draft is refused, so the card never shows an email the send would not mail", async () => {
  const message = await refusal(call(fullInput(), ports({ texts: { ...TEXTS, "a-2": "Hello Ben,\n\nAn older idea. Book a call." } })));
  assert.match(message, /Email body 2 /);
  // Bodies handed in out of draft order are refused too.
  await refusal(call(fullInput(JSON.stringify([BODIES[1], BODIES[0], BODIES[2]]))));
});

test("a revision of another type, or one that is cut, is refused", async () => {
  await refusal(call(fullInput(), ports({ type: "@cinatra-ai/blog-post-artifact:post" })));
  await refusal(call(fullInput(), ports({ truncated: true })));
});

test("references that are not a draft bundle and a recipient list are refused", async () => {
  await refusal(call(fullInput(), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: { ...BUNDLE, type: "@cinatra-ai/other:thing" } } })));
  await refusal(call(fullInput(), ports({ objects: { [LIST_REF]: { ...LIST, type: "@cinatra-ai/other:thing" }, [BUNDLE_REF]: BUNDLE } })));
  await refusal(call(fullInput("[]"), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: { ...BUNDLE, data: { drafts: [] } } } })));
});

test("a bundle whose drafts have no address is refused: the send would mail nothing", async () => {
  const bundle = { ...BUNDLE, data: { drafts: [BUNDLE.data.drafts[2]] } };
  await refusal(call(fullInput(JSON.stringify([BODIES[2]])), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle } })));
});

// ---- the call to action ----
//
// The card's "Call to action" row shows the call to action this step hands on,
// and this step hands on only a call to action that every email the send mails
// carries in its text. The text is compared as the bodies are compared with
// their drafts: trailing white space is not part of it.

test("the call to action is handed on only when every mailed body carries it", async () => {
  const answer = await call(fullInput(undefined, `  ${CALL_TO_ACTION}  `));
  assert.equal(answer.callToAction, CALL_TO_ACTION);
  for (const body of answer.emailBodies) assert.ok(TEXTS[body.artifactId].includes(answer.callToAction), body.artifactId);
});

test("a call to action that a mailed body does not carry stops the run before the card", async () => {
  const bundle = structuredClone(BUNDLE);
  bundle.data.drafts[1].body = "Hello Ben,\n\nAnother idea. Reply to this email.";
  const p = ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle }, texts: { ...TEXTS, "a-2": "Hello Ben,\n\nAnother idea. Reply to this email." } });
  const message = await refusal(call(fullInput(), p));
  assert.match(message, /^CALL_TO_ACTION_NOT_IN_EMAIL: /);
  assert.match(message, /email body 2 /i);
  assert.ok(!message.includes(CALL_TO_ACTION), "the refusal repeats the call to action");
  // A call to action that no mailed body carries is refused too.
  await refusal(call(fullInput(undefined, "Visit our booth.")));
});

test("a run without a call to action is refused before the card", async () => {
  const { callToAction: _left, ...without } = fullInput();
  for (const input of [without, ...["", "   ", 42].map((callToAction) => ({ ...without, callToAction }))]) {
    const message = await refusal(call(input));
    assert.match(message, /^CALL_TO_ACTION_MISSING: /);
  }
});

test("a call to action the calling agent hands in reaches the send, and the start's own default ends the run with the plain refusal, nothing read", async () => {
  const declared = [oas, refs.start].map((owner) => owner.inputs.find((input) => input.title === "callToAction"));
  for (const input of declared) {
    const given = { ...fullInput(), callToAction: input.default };
    assert.equal(given.callToAction, "");
    const p = ports();
    assert.equal(
      await refusal(call(given, p)),
      "CALL_TO_ACTION_MISSING: The run names no call to action, so the publish card cannot show the call to action of the emails.",
    );
    assert.deepEqual(p.reads, []);
  }
  // Hidden from the person, the input is still the flow's own, so a value the caller gives takes the default's place.
  assert.ok(refs.start.metadata.cinatra.hidden.includes("callToAction"));
  assert.equal((await call(fullInput())).callToAction, CALL_TO_ACTION);
});

test("a body that is not mailed need not carry the call to action", async () => {
  assert.ok(!TEXTS["a-3"].includes(CALL_TO_ACTION));
  assert.equal((await call(fullInput())).callToAction, CALL_TO_ACTION);
});

// ---- the address is the exact string a person approved ----

test("the card shows an address exactly as the draft writes it, outer white space removed, and the send takes no other case", async () => {
  const bundle = structuredClone(BUNDLE);
  bundle.data.drafts[0].recipientEmail = "  Ada.Lovelace@Example.COM ";
  const objects = { [LIST_REF]: LIST, [BUNDLE_REF]: bundle };
  const answer = await call(fullInput(), ports({ objects }));
  assert.equal(answer.recipients[0].email, "Ada.Lovelace@Example.COM");
  assert.equal(answer.emailBodies[0].recipientEmail, "Ada.Lovelace@Example.COM");
  assert.equal(sendRefusal(sendMails(bundle, LIST), answer.emailBodies), null, "the exact address is sent");
  for (const changed of ["ada.lovelace@example.com", "ada.lovelace@Example.COM", "Ada.Lovelace@example.com", "Ada.Lovelace@Example.COM.", "Ada.Lovelace@Example.CO"]) {
    const after = structuredClone(bundle);
    after.data.drafts[0].recipientEmail = changed;
    assert.match(sendRefusal(sendMails(after, LIST), answer.emailBodies), /address of contact c-1/, changed);
  }
});

test("a list row gives its name and company to a draft only for exactly the draft's address", async () => {
  const list = structuredClone(LIST);
  list.data.confirmedRecipients = [{ contactId: "c-other", name: "Row Name", email: "ada@example.com", company: "Row Company" }];
  const draftWith = (recipientEmail) => ({ contactId: "c-9", recipientEmail, subject: "S", body: ONE_TEXT });
  const bodies = JSON.stringify([{ artifactId: "a-1", representationRevisionId: "r-1", contactId: "c-9" }]);
  const run = (recipientEmail) =>
    call(fullInput(bodies), ports({ objects: { [LIST_REF]: list, [BUNDLE_REF]: { objectId: BUNDLE_REF, type: BUNDLE.type, data: { drafts: [draftWith(recipientEmail)] } } }, texts: { "a-1": ONE_TEXT } }));
  const same = await run(" ada@example.com ");
  assert.deepEqual([same.recipients[0].name, same.recipients[0].company], ["Row Name", "Row Company"]);
  const recased = await run("Ada@example.com");
  assert.deepEqual([recased.recipients[0].name, recased.recipients[0].company], ["", ""], "another case is another address, so no row is its row");
  assert.equal(recased.recipients[0].email, "Ada@example.com");
});

// ---- one rule for the contact key ----

/** The rule, written out: trim first, a blank is absent, then the fallback. */
const keyRule = (contactId, recipientId) => {
  const text = (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
  return text(contactId) ?? text(recipientId);
};
const KEY_ROWS = [
  [" c-1 ", undefined],
  ["", "c-2"],
  ["   ", " c-3 "],
  [undefined, "c-4"],
  [null, " c-5"],
  ["c-6", "c-7"],
  [7, "c-8"],
  [undefined, undefined],
  ["  ", "  "],
  ["", ""],
];
const withKeys = (item, contactId, recipientId) => {
  const out = { ...item };
  if (contactId !== undefined) out.contactId = contactId;
  if (recipientId !== undefined) out.recipientId = recipientId;
  return out;
};
const oneList = (rows) => ({ objectId: LIST_REF, type: LIST.type, data: { confirmedRecipients: rows } });
const oneBundle = (draft) => ({ objectId: BUNDLE_REF, type: BUNDLE.type, data: { drafts: [draft] } });
const ONE_TEXT = "Hello.\n\nBook a call.";
const onePorts = (list, bundle) => ports({ objects: { [LIST_REF]: list, [BUNDLE_REF]: bundle }, texts: { "a-1": ONE_TEXT } });
const oneBody = JSON.stringify([{ artifactId: "a-1", representationRevisionId: "r-1" }]);
test("every place that derives a contact key derives the same one from the same rows", async () => {
  for (const [contactId, recipientId] of KEY_ROWS) {
    const expected = keyRule(contactId, recipientId);
    const label = JSON.stringify([contactId, recipientId]);

    // The read step, for a draft that has its own address.
    const draft = withKeys({ subject: "S", body: ONE_TEXT, recipientEmail: "x@example.com" }, contactId, recipientId);
    const own = call(fullInput(oneBody, "Book a call."), onePorts(oneList([]), oneBundle(draft)));
    if (expected === undefined) assert.match(await refusal(own), /names no contact/, label);
    else assert.equal((await own).emailBodies[0].contactId, expected, label);

    // The sender's derivation (the copy of it in this file).
    assert.equal(senderContactOf(withKeys({}, contactId, recipientId)), expected, label);
    if (expected !== undefined) assert.equal(sendMails(oneBundle(draft), oneList([]))[0].contact, expected, label);

    // The read step, for the address a draft without one takes from the list row of its contact.
    if (expected !== undefined) {
      const row = withKeys({ email: "row@example.com", name: "Row" }, contactId, recipientId);
      const decoy = { contactId: "someone-else", email: "decoy@example.com" };
      const bare = { subject: "S", body: ONE_TEXT, contactId: expected };
      const answer = await call(fullInput(oneBody, "Book a call."), onePorts(oneList([decoy, row]), oneBundle(bare)));
      assert.equal(answer.recipients[0].email, "row@example.com", label);
      assert.equal(sendMails(oneBundle(bare), oneList([decoy, row]))[0].to, "row@example.com", label);
    }

    // The filing step, for a row with an address.
    const saved = [];
    const filingPorts = {
      objects: {
        read: async () => oneList([withKeys({ email: "r@example.com" }, contactId, recipientId)]),
        save: async ({ data }) => saved.push(data),
      },
    };
    await fileRecipients({ input: { recipientsRef: "list" }, ports: filingPorts });
    assert.equal(saved[0].contactKey, expected === undefined ? "email:r@example.com" : `contact:${expected}`, label);
  }
});

test("a draft with a blank contactId and a valid recipientId reaches the card with its recipientId and the send finds its approved body", async () => {
  for (const blank of ["", "   "]) {
    const bundle = structuredClone(BUNDLE);
    bundle.data.drafts[0].contactId = blank;
    const objects = { [LIST_REF]: LIST, [BUNDLE_REF]: bundle };
    for (const bodies of [BODIES, BODIES.map((b, i) => ({ ...b, contactId: ["c-1", "c-2", "c-3"][i] }))]) {
      const answer = await call(fullInput(JSON.stringify(bodies)), ports({ objects }));
      assert.equal(answer.emailBodies[0].contactId, "c-1");
      assert.equal(sendMails(bundle, LIST)[0].contact, "c-1");
      assert.equal(sendRefusal(sendMails(bundle, LIST), answer.emailBodies), null, `blank ${JSON.stringify(blank)}`);
    }
  }
});

// ---- the generic steps themselves (cinatra-ai/cinatra#5107) ----

test("G1 the read is the flow's generic steps: objects_read, the batch artifact_content_read, jq checks and run_refuse; no step calls a declared tool", () => {
  const steps = oas.$referenced_components;
  const tools = Object.fromEntries(READ_STEPS.filter((id) => steps[id].component_type === "ApiNode").map((id) => [id, steps[id].data.tool]));
  assert.deepEqual(tools, {
    send_inputs_refuse: "run_refuse",
    read_send_list: "objects_read",
    send_list_refuse: "run_refuse",
    read_send_bundle: "objects_read",
    send_join_refuse: "run_refuse",
    read_send_bodies: "artifact_content_read",
    resolve_send_refuse: "run_refuse",
  });
  const calling = Object.values(steps).filter((c) => c.data?.tool === "extension_tool").map((c) => c.id);
  assert.deepEqual(calling, []);
  assert.equal(Object.hasOwn(pkg.cinatra, "tools"), false);
  for (const [check] of CHECKS) {
    assert.equal(steps[check].component_type, "PluginExtractNode");
    assert.equal(steps[check].llm_config, null, `${check} is not a model step`);
    assert.equal(steps[`${check}_refuse`].data.input.sentence, "{{ sentence }}");
  }
  const bodies = steps.read_send_bodies.data.input;
  assert.equal(bodies.objectType, "@cinatra-ai/email:body");
  assert.equal(bodies.maxBytes, READ_CAP_BYTES);
  assert.match(bodies.references, /\{\{ references \| tojson \}\}$/);
});

test("G2 a list that is not a recipient list is refused before the bundle is read, and a refused join reads no body", async () => {
  const notList = ports({ objects: { [LIST_REF]: { ...LIST, type: "@cinatra-ai/other:thing" }, [BUNDLE_REF]: BUNDLE } });
  await refusal(call(fullInput(), notList));
  assert.deepEqual(notList.reads, [LIST_REF]);
  const calls = [];
  await assert.rejects(sendContents({ input: fullInput(JSON.stringify(BODIES.slice(0, 2))), ports: ports() }, calls), RunRefused);
  assert.deepEqual(calls.map((c) => c.tool), ["objects_read", "objects_read", "run_refuse"]);
});

test("G3 a body the host cannot read is refused as not an email body (the module failed with the port's own error)", async () => {
  const message = await refusal(call(fullInput(), ports({ texts: { "a-1": TEXTS["a-1"], "a-3": TEXTS["a-3"] } })));
  assert.equal(message, "Email body 2 of this run is not an email body.");
});

test("G4 a draft body that is not text is refused as not the body of its draft (stricter: the module compared its JavaScript text form)", async () => {
  for (const body of [5, true, ["Hello"], { text: "Hello" }]) {
    const bundle = structuredClone(BUNDLE);
    bundle.data.drafts[0].body = body;
    const message = await refusal(call(fullInput(), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle }, texts: { ...TEXTS, "a-1": String(body) } })));
    assert.equal(message, "Email body 1 of this run is not the body of approved draft 1, which is the body the send mails.");
  }
});

test("G5 the white space trimmed is JavaScript's, the text passes through the templates unchanged, and a run without a reference is refused before any read", async () => {
  const padded = await call({ ...fullInput(), recipientsRef: `　${LIST_REF}﻿`, draftBundleRef: ` ${BUNDLE_REF} `, callToAction: ` ${CALL_TO_ACTION}\t` });
  assert.equal(padded.callToAction, CALL_TO_ACTION);
  const odd = "Hello Ada,\n\nA `code` <b>bold</b> & 'quoted' é \u{1F600} idea. Book a call.";
  const bundle = structuredClone(BUNDLE);
  bundle.data.drafts[0].body = odd;
  const answer = await call(fullInput(), ports({ objects: { [LIST_REF]: LIST, [BUNDLE_REF]: bundle }, texts: { ...TEXTS, "a-1": `${odd}　\n` } }));
  assert.equal(answer.emailBodies.length, 2);
  const p = ports();
  await refusal(call({ ...fullInput(), recipientsRef: "　﻿" }, p));
  assert.deepEqual(p.reads, []);
});

// ---- the bounds of the read: counted before it reads (cinatra-ai/cinatra#3089) ----
//
// The read reads one artifact revision for each body of a mailed draft, in one
// batch read of the host. Everything it is handed is counted first, against a
// named limit, and the artifacts are read only after every check that needs no
// content has passed. The arms RUN the flow's steps (the runner above) over
// stand-in ports that COUNT their reads.

{
  const refs = oas.$referenced_components ?? {};
  const CTA = "Book a call.";

  const draftOf = (i, { address = true } = {}) => ({
    recipientId: `k-${i}`,
    recipientName: `Person ${i}`,
    recipientEmail: address ? `p${i}@example.com` : "",
    subject: `Subject ${i}`,
    body: `Body ${i}. ${CTA}`,
  });
  const bodyOf = (i) => ({ artifactId: `b-${i}`, representationRevisionId: `v-${i}` });
  const textsOf = (count) => Object.fromEntries(Array.from({ length: count }, (_, k) => [`b-${k + 1}`, `Body ${k + 1}. ${CTA}`]));
  const range = (count) => Array.from({ length: count }, (_, k) => k + 1);

  /** Stand-in ports that count every read, of an object and of an artifact. */
  function ports({ drafts, rows = [], texts = textsOf(drafts.length), truncated = false }) {
    const objects = {
      [LIST_REF]: { objectId: LIST_REF, type: "@cinatra-ai/campaigns:recipients", data: { confirmedRecipients: rows } },
      [BUNDLE_REF]: { objectId: BUNDLE_REF, type: "@cinatra-ai/campaigns:email-draft-bundle", data: { drafts } },
    };
    const reads = { objects: [], artifacts: [], requests: [] };
    return {
      reads,
      objects: {
        async read({ objectId }) {
          reads.objects.push(objectId);
          return structuredClone(objects[objectId]);
        },
      },
      artifacts: {
        async contentRead(request) {
          reads.artifacts.push(request.artifactId);
          reads.requests.push(request);
          if (!(request.artifactId in texts)) throw new Error("not an artifact this run's organisation can see");
          return { ...request, objectType: BODY_TYPE, text: texts[request.artifactId], truncated };
        },
      },
    };
  }

  const run = (bodies, p) =>
    extensionTool({
      input: { recipientsRef: LIST_REF, draftBundleRef: BUNDLE_REF, emailBodies: JSON.stringify(bodies), callToAction: CTA },
      ports: p,
    });

  async function refused(promise, pattern) {
    const error = await promise.then(
      () => assert.fail("the call was not refused"),
      (e) => e,
    );
    assert.equal(error.name, "RunRefused");
    if (pattern) assert.match(error.message, pattern);
    return error.message;
  }

  test("51 mailed drafts are refused with no read of any artifact, and the refusal names the code, the limit and the count", async () => {
    const drafts = range(51).map((i) => draftOf(i));
    const p = ports({ drafts });
    const message = await refused(run(range(51).map(bodyOf), p), /^TOO_MANY_BODIES: /);
    assert.match(message, /\b50\b/);
    assert.match(message, /\b51\b/);
    assert.equal(p.reads.artifacts.length, 0);
    // Bodies that name their contact, one fewer than the drafts: the drafts are counted on their own.
    const named = ports({ drafts });
    const message2 = await refused(run(range(50).map((i) => ({ ...bodyOf(i), contactId: `k-${i}` })), named), /^TOO_MANY_DRAFTS: /);
    assert.match(message2, /\b50\b/);
    assert.match(message2, /\b51\b/);
    assert.equal(named.reads.artifacts.length, 0);
  });

  test("a bundle of more than 50 drafts is refused with no read when only a few have an address", async () => {
    const drafts = range(60).map((i) => draftOf(i, { address: i <= 5 }));
    const p = ports({ drafts });
    const message = await refused(run(range(5).map((i) => ({ ...bodyOf(i), contactId: `k-${i}` })), p), /^TOO_MANY_DRAFTS: /);
    assert.match(message, /\b60\b/);
    assert.equal(p.reads.artifacts.length, 0);
  });

  test("200 supplied bodies are refused with no read at all, of an artifact or of an object", async () => {
    const drafts = range(3).map((i) => draftOf(i));
    const p = ports({ drafts });
    const message = await refused(run(range(200).map(bodyOf), p), /^TOO_MANY_BODIES: /);
    assert.match(message, /\b50\b/);
    assert.match(message, /\b200\b/);
    assert.equal(p.reads.artifacts.length, 0);
    assert.equal(p.reads.objects.length, 0);
  });

  test("a standalone run, with every hidden input at its default, is refused by the read step with a plain reason and reads nothing", async () => {
    // The flow gives emailBodies the default [] (the step renders it with tojson) and the two references the default "".
    const bodiesDefault = oas.inputs.find((input) => input.title === "emailBodies").default;
    assert.deepEqual(bodiesDefault, []);
    const refsDefault = oas.inputs.find((input) => input.title === "approvedDraftBundleRef").default;
    assert.equal(refsDefault, "");
    const p = ports({ drafts: range(2).map((i) => draftOf(i)) });
    await refused(
      extensionTool({
        input: { recipientsRef: refsDefault, draftBundleRef: refsDefault, emailBodies: JSON.stringify(bodiesDefault), callToAction: CTA },
        ports: p,
      }),
      /names no approved draft bundle or no confirmed recipient list, so there is nothing to send/,
    );
    // With the two references handed in and only the bodies left at their default, the step still refuses, before any read.
    await refused(run(bodiesDefault, p), /hands in no email bodies/);
    assert.equal(p.reads.objects.length, 0);
    assert.equal(p.reads.artifacts.length, 0);
  });

  test("a confirmed recipient list of more than 50 rows is refused with no read of any artifact", async () => {
    const drafts = range(3).map((i) => draftOf(i));
    const rows = range(120).map((i) => ({ contactId: `k-${i}`, name: `Person ${i}`, email: `p${i}@example.com` }));
    const p = ports({ drafts, rows });
    const message = await refused(run(range(3).map(bodyOf), p), /^TOO_MANY_RECIPIENTS: /);
    assert.match(message, /\b50\b/);
    assert.match(message, /\b120\b/);
    assert.equal(p.reads.artifacts.length, 0);
  });

  test("a bundle of 10 drafts of which 3 have an address reads exactly 3 bodies, the bodies of the mailed drafts", async () => {
    const drafts = range(10).map((i) => draftOf(i, { address: i === 2 || i === 5 || i === 9 }));
    const p = ports({ drafts });
    const answer = await run(range(10).map(bodyOf), p);
    assert.deepEqual(p.reads.artifacts, ["b-2", "b-5", "b-9"]);
    assert.deepEqual(answer.emailBodies.map((entry) => entry.artifactId), ["b-2", "b-5", "b-9"]);
    assert.equal(answer.recipients.length, 3);
  });

  test("a body for a draft that is not mailed is not read, so its text is not compared, but its shape and its place still are", async () => {
    const drafts = range(4).map((i) => draftOf(i, { address: i !== 3 }));
    // The body of the unmailed draft names an artifact the read would fail on and holds other text.
    const p = ports({ drafts, texts: { ...textsOf(4), "b-3": "Another text altogether." } });
    const answer = await run(range(4).map(bodyOf), p);
    assert.deepEqual(p.reads.artifacts, ["b-1", "b-2", "b-4"]);
    assert.equal(answer.emailBodies.length, 3);
    // No revision named: refused for its shape, with no read.
    const shape = ports({ drafts });
    const bodies = range(4).map(bodyOf);
    bodies[2] = { artifactId: "b-3" };
    await refused(run(bodies, shape), /Email body 3 .*no artifact revision/);
    assert.equal(shape.reads.artifacts.length, 0);
    // A body for a contact no draft names: refused for its place, with no read.
    const place = ports({ drafts });
    const named = [1, 2, 4].map((i) => ({ ...bodyOf(i), contactId: `k-${i}` }));
    named.push({ ...bodyOf(3), contactId: "k-99" });
    await refused(run(named, place), /k-99/);
    assert.equal(place.reads.artifacts.length, 0);
  });

  test("a mismatch that needs no content is refused with no read of any artifact", async () => {
    const drafts = range(3).map((i) => draftOf(i));
    const named = (list) => list.map(([i, contact]) => ({ ...bodyOf(i), contactId: contact }));
    const cases = [
      ["a body for an unknown contact", named([[1, "k-1"], [2, "k-2"], [3, "k-9"]]), /k-9/],
      ["two bodies for one contact", named([[1, "k-1"], [2, "k-2"], [3, "k-2"]]), /both for contact k-2/],
      ["one artifact named twice", [bodyOf(1), bodyOf(1), bodyOf(3)], /a second time/],
      ["bodies that do not line up with the drafts", [bodyOf(1), bodyOf(2)], /2 email bodies for 3 approved drafts/],
      ["a mailed draft without a body", named([[1, "k-1"], [2, "k-2"]]), /no approved body/],
      ["contacts named by some bodies only", [{ ...bodyOf(1), contactId: "k-1" }, bodyOf(2), bodyOf(3)], /some .*contact/i],
    ];
    for (const [name, bodies, pattern] of cases) {
      const p = ports({ drafts });
      await refused(run(bodies, p), pattern);
      assert.equal(p.reads.artifacts.length, 0, `${name}: an artifact was read`);
    }
    // A mailed draft without a subject, a mailed draft without a contact and a bundle that mails nothing.
    const noSubject = ports({ drafts: [draftOf(1), { ...draftOf(2), subject: " " }, draftOf(3)] });
    await refused(run(range(3).map(bodyOf), noSubject), /^SUBJECT_MISSING: /);
    assert.equal(noSubject.reads.artifacts.length, 0);
    const noContact = ports({ drafts: [draftOf(1), { recipientEmail: "x@example.com", subject: "S", body: "B" }, draftOf(3)] });
    await refused(run(range(3).map(bodyOf), noContact), /names no contact/);
    assert.equal(noContact.reads.artifacts.length, 0);
    const nothing = ports({ drafts: range(3).map((i) => draftOf(i, { address: false })) });
    await refused(run(range(3).map(bodyOf), nothing), /mail nothing/);
    assert.equal(nothing.reads.artifacts.length, 0);
  });

  test("each read is bounded by a maximum number of bytes, and a body that comes back cut off is still refused", async () => {
    const drafts = range(2).map((i) => draftOf(i));
    const p = ports({ drafts });
    await run(range(2).map(bodyOf), p);
    assert.equal(p.reads.requests.length, 2);
    for (const request of p.reads.requests) {
      assert.ok(Number.isInteger(request.maxBytes) && request.maxBytes > 0 && request.maxBytes <= 256 * 1024, "the read names no byte bound");
      assert.equal(request.objectType, BODY_TYPE);
    }
    const cut = ports({ drafts, truncated: true });
    await refused(run(range(2).map(bodyOf), cut), /^Email body 1 of this run is too long/);
    // The bodies of the mailed drafts are read in one batch, so both are read; the first cut one is refused.
    assert.deepEqual(cut.reads.artifacts, ["b-1", "b-2"]);
  });

  test("50 mailed drafts are still sent: the limit is not reached", async () => {
    const drafts = range(50).map((i) => draftOf(i));
    const p = ports({ drafts });
    const answer = await run(range(50).map(bodyOf), p);
    assert.equal(answer.emailBodies.length, 50);
    assert.equal(p.reads.artifacts.length, 50);
  });

  test("the host's batch takes at most 1 MiB of body text in all: mailed bodies past it are refused as too long, never shown", async () => {
    // Stated limit of the generic read (cinatra-ai/cinatra#5107): the module read each body on its own under 256 KiB;
    // the batch read of the host caps the texts of one call at 1 MiB in all, so a run whose mailed bodies together pass
    // it is refused before the card. Nothing the module refused gets through.
    const big = (i) => `${"x".repeat(300 * 1024)} Body ${i}. ${CTA}`;
    const drafts = range(5).map((i) => ({ ...draftOf(i), body: i <= 4 ? `Body ${i}. ${CTA}` : big(i) }));
    const small = ports({ drafts, texts: Object.fromEntries(range(5).map((i) => [`b-${i}`, drafts[i - 1].body])) });
    await refused(run(range(5).map(bodyOf), small), /^Email body 5 of this run is too long to compare with its draft\.$/);
    const many = range(5).map((i) => ({ ...draftOf(i), body: `${"y".repeat(250 * 1024)} Body ${i}. ${CTA}` }));
    const total = ports({ drafts: many, texts: Object.fromEntries(range(5).map((i) => [`b-${i}`, many[i - 1].body])) });
    await refused(run(range(5).map(bodyOf), total), /^Email body 5 of this run is too long to compare with its draft\.$/);
  });

  // ---- the flow's schemas ----

  const inputOf = (owner, title) => (owner.inputs ?? []).find((entry) => entry.title === title);
  const outputOf = (owner, title) => (owner.outputs ?? []).find((entry) => entry.title === title);

  test("the flow's schemas bound the lists the read and the send take: at most 50, at least 1", () => {
    const bounded = [
      ["the flow's bodies input", inputOf(oas, "emailBodies")],
      ["the start step's bodies input", inputOf(refs.start, "emailBodies")],
      ["the read's bodies input", inputOf(refs.send_inputs_wrap, "emailBodies")],
      ["the join's bodies input", inputOf(refs.send_join_wrap, "emailBodies")],
      ["the read step's bodies output", outputOf(refs.resolve_send, "emailBodies")],
      ["the read step's recipients output", outputOf(refs.resolve_send, "recipients")],
      ["the send step's bodies input", inputOf(refs.send, "emailBodies")],
      ["the send step's recipients input", inputOf(refs.send, "recipients")],
    ];
    for (const [name, entry] of bounded) {
      assert.ok(entry, `${name} is missing`);
      assert.equal(entry.json_schema.maxItems, 50, `${name} has no maximum of 50`);
      assert.equal(entry.json_schema.minItems, 1, `${name} has no minimum of 1`);
    }
  });
}

// ---- the approved bodies the send mails: the publish card's values (cinatra-ai/cinatra#3089) ----
//
// The publish decision a person released for the send step holds the approved
// list: one `{ artifactId, representationRevisionId, contactId, recipientEmail,
// subject }` per mailed draft, where `contactId` is the draft's `contactId`,
// else its `recipientId`, and `recipientEmail` and `subject` are the address
// and the subject the card showed for that draft. The send step calls
// email_send once per entry with its two ids (cinatra#4860), and the host fills
// the call's text from that entry's revision and its address and subject from
// the Recipients line that names the entry's artifact id.
//
// The read step in front of the send joins each body to its draft exactly:
// by the contact a body names, or, when the bodies name no contact, by its
// position among ALL drafts of the bundle (the drafting pack files one body
// per draft, in draft order). It refuses the run before the card when a body
// cannot be joined to exactly one draft, when a mailed draft has no body, or
// when a contact occurs twice. The card's Emails row and the list the
// publish decision holds are the one output of that step, through one input of
// the send step.

{
  const refs = oas.$referenced_components ?? {};

  const LIST = {
    objectId: LIST_REF,
    type: "@cinatra-ai/campaigns:recipients",
    data: {
      confirmedRecipients: [
        { contactId: "c-1", name: "Ada Lovelace", email: "ada@example.com", company: "Example One" },
        { contactId: "c-2", name: "Ben Hill", email: "ben@example.com", company: "Example Two" },
        { contactId: "c-3", name: "Cy Noaddress", company: "Example Three" },
      ],
    },
  };
  // The draft without an address sits between the two mailed drafts.
  const DRAFTS = [
    { recipientId: "c-1", recipientName: "Ada Lovelace", recipientEmail: "ada@example.com", subject: "One", body: "Hello Ada. Book a call." },
    { recipientId: "c-3", recipientName: "Cy Noaddress", recipientEmail: "", subject: "Three", body: "Hello Cy. Book a call." },
    { contactId: "c-2", subject: "Two", body: "Hello Ben. Book a call." },
  ];
  const bundleOf = (drafts) => ({ objectId: BUNDLE_REF, type: "@cinatra-ai/campaigns:email-draft-bundle", data: { drafts } });
  const TEXTS = { "a-1": "Hello Ada. Book a call.", "a-3": "Hello Cy. Book a call.", "a-2": "Hello Ben. Book a call." };
  const POSITIONAL = [
    { artifactId: "a-1", representationRevisionId: "r-1" },
    { artifactId: "a-3", representationRevisionId: "r-3" },
    { artifactId: "a-2", representationRevisionId: "r-2" },
  ];
  const withContact = (body, contactId) => ({ ...body, contactId });

  function ports({ drafts = DRAFTS, texts = TEXTS } = {}) {
    const objects = { [LIST_REF]: LIST, [BUNDLE_REF]: bundleOf(drafts) };
    return {
      objects: {
        async read({ objectId }) {
          if (!objects[objectId]) throw new Error("not an object of this run");
          return structuredClone(objects[objectId]);
        },
      },
      artifacts: {
        async contentRead({ artifactId, representationRevisionId }) {
          if (!(artifactId in texts)) throw new Error("not an artifact this run's organisation can see");
          return { artifactId, representationRevisionId, objectType: BODY_TYPE, text: texts[artifactId], truncated: false };
        },
      },
    };
  }

  const call = (bodies, p = ports()) =>
    extensionTool({ input: { recipientsRef: LIST_REF, draftBundleRef: BUNDLE_REF, emailBodies: JSON.stringify(bodies), callToAction: "Book a call." }, ports: p });

  async function refusal(promise, pattern) {
    const error = await promise.then(
      () => assert.fail("the call was not refused"),
      (e) => e,
    );
    assert.equal(error.name, "RunRefused");
    if (pattern) assert.match(error.message, pattern);
    return error.message;
  }

  const EXPECTED_BODIES = [
    { artifactId: "a-1", representationRevisionId: "r-1", contactId: "c-1", recipientEmail: "ada@example.com", subject: "One" },
    { artifactId: "a-2", representationRevisionId: "r-2", contactId: "c-2", recipientEmail: "ben@example.com", subject: "Two" },
  ];

  test("each mailed draft gets one body entry with its draft's contact; the draft without an address gets none and shifts nothing", async () => {
    const answer = await call(POSITIONAL);
    assert.deepEqual(answer.emailBodies, EXPECTED_BODIES);
    assert.deepEqual(answer.recipients.map((r) => r.email), ["ada@example.com", "ben@example.com"]);
  });

  test("bodies that name their contact are joined by the contact, in any order, and need no body for a draft without an address", async () => {
    const shuffled = [withContact(POSITIONAL[2], "c-2"), withContact(POSITIONAL[0], "c-1")];
    assert.deepEqual((await call(shuffled)).emailBodies, EXPECTED_BODIES);
    const all = [withContact(POSITIONAL[1], "c-3"), ...shuffled];
    assert.deepEqual((await call(all)).emailBodies, EXPECTED_BODIES);
  });

  test("a body joined to the wrong draft by its contact is refused by the text check", async () => {
    await refusal(call([withContact(POSITIONAL[0], "c-2"), withContact(POSITIONAL[2], "c-1")]), /not the body of approved draft/);
  });

  test("a body whose contact names no draft is refused before the card", async () => {
    await refusal(call([withContact(POSITIONAL[0], "c-1"), withContact(POSITIONAL[2], "c-2"), withContact(POSITIONAL[1], "c-9")]), /c-9/);
  });

  test("two bodies for one contact are refused before the card", async () => {
    await refusal(
      call([withContact(POSITIONAL[0], "c-1"), withContact(POSITIONAL[2], "c-2"), withContact({ artifactId: "a-4", representationRevisionId: "r-4" }, "c-2")], ports({ texts: { ...TEXTS, "a-4": "Hello Ben. Book a call." } })),
      /both for contact c-2/,
    );
  });

  test("one artifact named twice is refused before the card", async () => {
    await refusal(call([withContact(POSITIONAL[0], "c-1"), withContact(POSITIONAL[0], "c-2")]), /a second time/);
    await refusal(call([POSITIONAL[0], POSITIONAL[0], POSITIONAL[2]]), /a second time/);
  });

  test("a mailed draft without a body is refused before the card", async () => {
    await refusal(call([withContact(POSITIONAL[0], "c-1")]), /draft 3 .*no approved body|has an address but no/);
    // Positional bodies for the mailed drafts only do not line up with the drafts, so they are refused.
    await refusal(call([POSITIONAL[0], POSITIONAL[2]]));
  });

  test("two drafts for one contact are refused before the card", async () => {
    const drafts = [DRAFTS[0], { ...DRAFTS[2], contactId: "c-1", recipientEmail: "ben@example.com" }];
    await refusal(call([POSITIONAL[0], POSITIONAL[2]], ports({ drafts })), /one contact c-1|contact c-1/);
  });

  test("a mailed draft that names no contact is refused before the card: the send cannot join a body to it", async () => {
    const drafts = [DRAFTS[0], { recipientEmail: "ben@example.com", subject: "Two", body: "Hello Ben. Book a call." }];
    await refusal(call([POSITIONAL[0], POSITIONAL[2]], ports({ drafts })), /names no contact/);
  });

  test("bodies that name a contact mixed with bodies that do not are refused before the card", async () => {
    await refusal(call([withContact(POSITIONAL[0], "c-1"), POSITIONAL[1], POSITIONAL[2]]), /some .*contact/i);
  });

  test("more mailed drafts than one send takes are refused before the card", async () => {
    const drafts = [];
    const texts = {};
    const bodies = [];
    for (let i = 1; i <= 51; i += 1) {
      drafts.push({ recipientId: `k-${i}`, recipientEmail: `p${i}@example.com`, subject: "S", body: `Body ${i}. Book a call.` });
      texts[`b-${i}`] = `Body ${i}. Book a call.`;
      bodies.push({ artifactId: `b-${i}`, representationRevisionId: `v-${i}` });
    }
    await refusal(call(bodies, ports({ drafts, texts })), /50/);
  });

  // ---- the flow ----

  const dataEdges = oas.data_flow_connections ?? [];
  const inputOf = (owner, title) => (owner.inputs ?? []).find((entry) => entry.title === title);
  function sourceOf(step, input) {
    const into = dataEdges.filter((e) => refOf(e.destination_node) === step && e.destination_input === input);
    assert.equal(into.length, 1, `${step}.${input} is fed by ${into.length} data-flow edges, not one`);
    return `${refOf(into[0].source_node)}.${into[0].source_output}`;
  }

  test("the send step passes no list of its own: the approved list is the one input the card's Emails row shows, and no contentDigest", () => {
    const send = refs.send;
    assert.ok(!JSON.stringify(send.data).includes("approvedBodies"), "the send step still passes approvedBodies");
    assert.ok(!JSON.stringify(send.data).includes("contentDigest"), "the send step still names the digest");
    assert.equal(inputOf(send, "contentDigest"), undefined, "the send step still takes the digest");
    assert.equal(dataEdges.filter((e) => refOf(e.destination_node) === "send" && e.destination_input === "contentDigest").length, 0);
    // The list is the input the Emails row shows; the send step surfaces it with its other inputs, and the host fills
    // each email_send call from the released decision.
    const emails = send.metadata.cinatra.publishRows.find((row) => row.label === "Emails");
    assert.equal(emails.kind, "artifacts");
    assert.equal(emails.input, "emailBodies");
    // That input is the read's output. The read's last check runs right before the test email, which is reached only on
    // its ok branch (the read is generic steps since cinatra-ai/cinatra#5107), and the send is reached only on the ok
    // branch of the check of the test send (cinatra-ai/cinatra#4860).
    assert.equal(sourceOf("send", emails.input), "resolve_send.emailBodies");
    const into = (id) => (oas.control_flow_connections ?? []).filter((e) => refOf(e.to_node) === id).map((e) => [refOf(e.from_node), e.from_branch]);
    assert.deepEqual(into("test_address_gate"), [["resolve_send_branch", "ok"]], "a run reaches the test email other than through the read's ok branch");
    assert.deepEqual(into("send"), [["test_sent_branch", "ok"]], "a run reaches the send other than through the successful test email");
  });

  // What the host reads from the released decision (cinatra#4860). The publish gate
  // surfaces every data-edge input of the publishing step, so the values below are
  // what the decision holds. For each email_send call the host takes the item from
  // the card's Emails row (emailBodies) and the address and the subject from the
  // Recipients line whose artifactId is the call's item.
  async function surfacedValues(bodies = POSITIONAL, p = ports()) {
    const answer = await call(bodies, p);
    const values = {
      senderEmail: "sender@example.com",
      recipients: answer.recipients,
      emailBodies: answer.emailBodies,
      callToAction: answer.callToAction,
      testAddress: "me@example.com",
    };
    return { answer, values };
  }

  test("the send step surfaces every input once: the four values the card shows and the call to action, and each Recipients line names its email's artifact id", async () => {
    const { values } = await surfacedValues([withContact(POSITIONAL[2], "c-2"), withContact(POSITIONAL[0], "c-1")]);
    assert.deepEqual(Object.keys(values).sort(), (refs.send.inputs ?? []).map((entry) => entry.title).sort(), "a surfaced value is not an input of the send step, or the reverse");
    assert.deepEqual(values.recipients.map((r) => r.artifactId), values.emailBodies.map((b) => b.artifactId));
    // The schema of the list of emails says it: the five members and no other.
    for (const entry of [inputOf(refs.send, "emailBodies"), (refs.resolve_send.outputs ?? []).find((o) => o.title === "emailBodies")]) {
      assert.equal(entry.json_schema.items.additionalProperties, false, "the list's records may carry other members");
    }
  });

  test("the card's list row shows the address and the subject of every record of the list, in the same order, with the same strings", async () => {
    const { values } = await surfacedValues([withContact(POSITIONAL[2], "c-2"), withContact(POSITIONAL[0], "c-1")]);
    const row = refs.send.metadata.cinatra.publishRows.find((r) => r.kind === "list");
    assert.deepEqual(row.columns.map((c) => c.field), ["name", "email", "company", "subject"]);
    const shown = values[row.input];
    assert.equal(shown.length, values.emailBodies.length);
    values.emailBodies.forEach((entry, i) => {
      assert.equal(shown[i].email, entry.recipientEmail, `row ${i + 1}: the address`);
      assert.equal(shown[i].subject, entry.subject, `row ${i + 1}: the subject`);
    });
  });

  test("the send step takes no campaign and no reference: the host fills each call from the released decision", () => {
    for (const name of ["campaignId", "approvedDraftBundleRef", "confirmedRecipientsRef", "agent_run_id"]) {
      assert.equal(inputOf(refs.send, name), undefined, `the send step takes ${name}`);
    }
  });

  test("the model's text prints none of the card's values but the two ids of each email", () => {
    const user = refs.send.data.user.replace(/\{#[\s\S]*?#\}/g, "");
    const printed = [...user.matchAll(/\{\{\s*([\s\S]*?)\s*\}\}/g)].map((m) => m[1]);
    for (const name of ["recipients", "callToAction", "senderEmail", "testAddress", "recipientEmail", "subject", "contactId"]) {
      for (const expression of printed) assert.ok(!expression.includes(name), `the text prints ${name}`);
    }
  });

  // An empty list never reaches the send: the send step is reached only from the
  // read step and takes its bodies only from it, and the read step refuses (the
  // passthrough road answers a refusal with an error, which ends the run) every
  // run whose list would be empty. A list it hands on holds one body per mailed
  // draft, so it is never empty.
  test("a run whose list of bodies would be empty ends at the read step, so the send never takes an empty list", async () => {
    await refusal(call([]), /./);
    await refusal(
      extensionTool({ input: { recipientsRef: LIST_REF, draftBundleRef: BUNDLE_REF, callToAction: "Book a call." }, ports: ports() }),
      /./,
    );
    await refusal(call(POSITIONAL, ports({ drafts: [] })), /nothing to send/);
    const noAddress = DRAFTS.map((draft) => ({ ...draft, recipientEmail: "" })).map(({ contactId, ...rest }) => ({ ...rest, recipientId: rest.recipientId ?? contactId }));
    const unaddressed = { ...LIST, data: { confirmedRecipients: LIST.data.confirmedRecipients.map(({ email, ...rest }) => rest) } };
    const p = ports({ drafts: noAddress });
    p.objects.read = async ({ objectId }) => structuredClone(objectId === LIST_REF ? unaddressed : bundleOf(noAddress));
    await refusal(call(POSITIONAL, p), /mail nothing|address/);
    const answer = await call(POSITIONAL);
    assert.ok(answer.emailBodies.length >= 1);
    assert.equal(answer.emailBodies.length, answer.recipients.length);
    assert.equal(Object.hasOwn(inputOf(refs.send, "emailBodies"), "default"), false, "the send step can start without the read step's list");
  });

  test("the read step's bodies and the send's bodies carry the contact, the address and the subject the card shows", () => {
    const output = (refs.resolve_send.outputs ?? []).find((entry) => entry.title === "emailBodies");
    const input = inputOf(refs.send, "emailBodies");
    for (const entry of [output, input]) {
      assert.deepEqual(entry.json_schema.items.required, ["artifactId", "representationRevisionId", "contactId", "recipientEmail", "subject"]);
      assert.deepEqual(Object.keys(entry.json_schema.items.properties), ["artifactId", "representationRevisionId", "contactId", "recipientEmail", "subject"]);
      assert.equal(entry.json_schema.maxItems, 50);
    }
    // The bodies the run hands in may name their contact.
    for (const owner of [oas, refs.start, refs.send_inputs_wrap, refs.send_join_wrap]) {
      const items = inputOf(owner, "emailBodies").json_schema.items;
      assert.deepEqual(Object.keys(items.properties), ["artifactId", "representationRevisionId", "contactId"]);
      assert.deepEqual(items.required, ["artifactId", "representationRevisionId"]);
    }
  });
}

// ---- the recipient filing as generic flow steps (cinatra-ai/cinatra#5278, cinatra-ai/cinatra#5107) ----
//
// A jq check of the list reference, the host's object read, a jq check that
// builds one recipient record per recipient, and the host's many-save of those
// ready-made records. Before, the declared module recipient-records.mjs did
// this; every case below is one that module answered, run through the flow's own
// steps with the jq command line tool.
//
// Two differences from the module are intended and pinned here:
//   - the domain of an address is lower-cased in ASCII only: a domain with a
//     non-ASCII capital letter keeps that letter as written in its key (such a
//     label is not a valid domain form);
//   - jq refuses to read text in which an escape names a lone surrogate (the
//     module took such a value as it was), so a list with such a value answers
//     no verdict and the run is refused with the check's fallback sentence
//     before anything is saved.

{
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

  test("D4 the road: start, the sender check, the reference check, the read, the list check, then the save or (no records) the read in front of the send; each refusal ends the run", () => {
    const edges = oas.control_flow_connections.map((e) => `${e.from_node.$component_ref}>${e.from_branch ?? ""}>${e.to_node.$component_ref}`);
    for (const edge of [
      "start>>sender_given_wrap", "sender_branch>ok>file_ref_wrap", "file_ref_wrap>>file_ref", "file_ref>>file_ref_branch",
      "file_ref_branch>ok>read_file_list", "file_ref_branch>default>file_ref_refuse", "file_ref_refuse>>file_ref_refused", "file_ref_refused>>end",
      "read_file_list>>file_list_wrap", "file_list_wrap>>file_list", "file_list>>file_list_branch",
      "file_list_branch>ok>file_recipients", "file_list_branch>none>send_inputs_wrap", "file_list_branch>default>file_list_refuse",
      "file_list_refuse>>file_list_refused", "file_list_refused>>end", "file_recipients>>send_inputs_wrap",
    ]) assert.ok(edges.includes(edge), edge);
    assert.deepEqual(steps.file_list_branch.mapping, { none: "none", ok: "ok" });
    // The sender's steps (cinatra-ai/cinatra#6461) come right after the start, then the filing's.
    const ids = oas.nodes.map((n) => n.$component_ref);
    const first = ids.indexOf(FILE_STEPS[0]);
    assert.ok(ids.slice(1, first).every((id) => id.startsWith("sender_")), "a step other than the sender's sits between the start and the filing");
    assert.deepEqual(ids.slice(first, first + FILE_STEPS.length), [...FILE_STEPS]);
    assert.equal(ids[first + FILE_STEPS.length], READ_STEPS[0]);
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
}

async function finishSend(rows, emails, decisionUsedWhole = false) {
  const records = extract(refs.file_list, JSON.stringify({
    type: "@cinatra-ai/campaigns:recipients", campaignId: "campaign", data: { confirmedRecipients: rows },
  })).items;
  const items = emails.map(({ result }, i) => ({
    artifactId: `a${i}`, representationRevisionId: `r${i}`, used: true, ...result,
  }));
  const bodies = emails.map(({ email, contactId }, i) => ({
    artifactId: items[i].artifactId, representationRevisionId: items[i].representationRevisionId,
    contactId, recipientEmail: email, subject: "Hello",
  }));
  const recipients = bodies.map(({ artifactId, recipientEmail }) => ({ artifactId, email: recipientEmail }));
  const messages = [];
  const saves = [];
  const host = async (tool, input) => {
    if (tool === "run_decision_items_used") {
      assert.deepEqual(input, { stepId: "send" });
      return { items, decisionUsedWhole };
    }
    assert.equal(tool, "objects_save_many");
    assert.equal(messages.length, 1, "the report must already be visible when the save starts");
    saves.push(input);
    return {};
  };
  await trace(host, "read_items_used", ["end"], {
    "start.agent_run_id": "run-under-test",
    "file_list.items": records,
    "resolve_send.emailBodies": bodies.reverse(),
    "resolve_send.recipients": recipients.reverse(),
  }, (message) => messages.push(message));
  assert.equal(messages.length, 1);
  assert.equal(saves.length, records.length ? 1 : 0);
  if (saves.length) assert.equal(saves[0].type, RECIPIENT_TYPE);
  return { message: messages[0], records, saved: saves.length ? JSON.parse(saves[0].items) : [] };
}

test("mixed results count approved emails, show literal reasons and update the original records", async () => {
  const error = "Rejected {{ items }} {% if true %} ```";
  const { message, records, saved } = await finishSend([
    { contactId: "a" }, { email: "Ben@example.org" }, { contactId: "c", email: "old@example.org" },
    { contactId: "d" }, { contactId: "e" }, { email: "ben@example.org" },
  ], [
    { contactId: "a", email: "a@example.org", result: { outcome: "ok" } },
    { contactId: "b", email: "Ben@EXAMPLE.org", result: { outcome: "error", error } },
    { contactId: "c", email: "c@example.org", result: { outcome: "error" } },
    { contactId: "d", email: "d@example.org", result: { used: false } },
    { contactId: "e", email: "e@example.org", result: { outcome: "unknown" } },
  ]);
  assert.equal(message, [
    "Sent: 1", "Failed: 2", `Ben@EXAMPLE.org: ${error}`, "c@example.org: No reason given.",
    "Not tried: 1", "Result not known: 1",
  ].join("\n"));
  assert.deepEqual(saved, ["sent", "failed", "failed", "not_tried", "unknown", "not_tried"].map((sendStatus, i) => ({
    ...records[i], sendStatus, ...(i === 1 ? { sendFailureReason: error } : {}),
  })));
});

test("whole decision preserves explicit outcomes and leaves every other result unknown", async () => {
  const { message, saved } = await finishSend([{ contactId: "d" }], [
    { contactId: "a", email: "a@example.org", result: { outcome: "ok" } },
    { contactId: "b", email: "b@example.org", result: { outcome: "error" } },
    { contactId: "d", email: "d@example.org", result: { used: false } },
  ], true);
  assert.equal(message, "Sent: 1\nFailed: 1\nb@example.org: No reason given.\nResult not known: 1");
  assert.equal(saved[0].sendStatus, "unknown");
});

test("the worst result for a shared address wins, including a used email with no outcome", async () => {
  const email = "shared@example.org";
  const results = [{ outcome: "ok" }, { used: false }, { outcome: "error" }, { outcome: "error", error: "Blocked" }, {}];
  for (const [i, sendStatus] of ["sent", "not_tried", "failed", "failed", "unknown"].entries()) {
    const { records, saved } = await finishSend([{ email }], results.slice(0, i + 1).map((result, j) => ({
      contactId: `c${j}`, email, result,
    })));
    assert.deepEqual(saved, [{ ...records[0], sendStatus, ...(i === 3 ? { sendFailureReason: "Blocked" } : {}) }]);
  }
});

test("no filed records skips the save and still shows the statement", async () => {
  const { message } = await finishSend([], [{ contactId: "a", email: "a@example.org", result: {} }]);
  assert.equal(message, "Sent: 0\nResult not known: 1");
});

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
// This file is a helper of the tests, not a test itself.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const oas = JSON.parse(readFileSync(join(root, "cinatra", "oas.json"), "utf8"));
const refs = oas.$referenced_components;

/** The steps of the read, in their order on the road. */
export const READ_STEPS = Object.freeze([
  "send_inputs_wrap", "send_inputs", "send_inputs_branch", "send_inputs_refuse", "send_inputs_refused",
  "read_send_list", "send_list_wrap", "send_list", "send_list_branch", "send_list_refuse", "send_list_refused",
  "read_send_bundle", "send_join_wrap", "send_join", "send_join_branch", "send_join_refuse", "send_join_refused",
  "read_send_bodies", "resolve_send_wrap", "resolve_send", "resolve_send_branch", "resolve_send_refuse", "resolve_send_refused",
]);
/** The steps of the recipient filing, in their order on the road. */
export const FILE_STEPS = Object.freeze([
  "file_ref_wrap", "file_ref", "file_ref_branch", "file_ref_refuse", "file_ref_refused",
  "read_file_list", "file_list_wrap", "file_list", "file_list_branch", "file_list_refuse", "file_list_refused",
  "file_recipients",
]);
export const RECIPIENT_TYPE = "@cinatra-ai/email:recipient";
/** The most records one many-save takes (extension-objects-port.ts). */
export const SAVE_MANY_MAX_ITEMS = 100;

/** The four checks, each with the step its ok branch goes on to. */
export const CHECKS = Object.freeze([
  ["send_inputs", "read_send_list"],
  ["send_list", "read_send_bundle"],
  ["send_join", "read_send_bodies"],
  ["resolve_send", "send"],
]);

export const BODY_TYPE = "@cinatra-ai/email:body";
/** The host's cap of one text read and of a batch in all (extension-artifact-reads.ts). */
export const READ_CAP_BYTES = 256 * 1024;
export const BATCH_TOTAL_BYTES = 4 * READ_CAP_BYTES;

export class RunRefused extends Error {
  constructor(sentence) {
    super(sentence);
    this.name = "RunRefused";
  }
}

const refOf = (r) => r?.$component_ref;
const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

/** Jinja's `tojson` (htmlsafe_json_dumps): JSON with <, >, & and ' as \u escapes. */
export const jinjaToJson = (value) =>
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
      .replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\}\}/g, (_, name) => jinjaToJson(has(name)))
      .replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, name) => String(has(name)));
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, inputs));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, inputs)]));
  return value;
}

/**
 * Runs the steps from `from` until one of `stops` (not run) or a run_refuse.
 * `given` holds the values of steps outside the traced stretch ("step.output").
 */
export async function trace(host, from, stops, given = {}) {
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
    if (node.component_type === "OutputMessageNode") throw new Error(`${id}: a closing message was reached`);
    const inputs = inputsOf(id);
    const set = (outputs) => {
      for (const [k, v] of Object.entries(outputs)) produced.set(`${id}.${k}`, v);
    };
    if (node.component_type === "PluginTemplateNode") {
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
export function hostOf(ports, calls = []) {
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
export async function sendContents({ input, ports }, calls = []) {
  const given = { "start.agent_run_id": "run-under-test" };
  given["start.confirmedRecipientsRef"] = input?.recipientsRef ?? "";
  given["start.approvedDraftBundleRef"] = input?.draftBundleRef ?? "";
  given["start.emailBodies"] = input?.emailBodies === undefined ? [] : bodiesValue(input.emailBodies);
  given["start.callToAction"] = input?.callToAction ?? null;
  const r = await trace(hostOf(ports, calls), "send_inputs_wrap", ["send"], given);
  return {
    recipients: r.produced.get("resolve_send.recipients"),
    emailBodies: r.produced.get("resolve_send.emailBodies"),
    callToAction: r.produced.get("resolve_send.callToAction"),
  };
}

/** The recipient filing, called as the removed module was called. `calls` collects the host calls. */
export async function fileRecipients({ input, ports }, calls = []) {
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

// Lifecycle D W8 — the email delivery agent's plain ending (cinatra#3096 item 19, cinatra#4860).
//
// (19) A delivery run closes with a plain message after the send: how many
// approved emails were handed to the mail connector and how many were not sent,
// counted from the host's own record of the send's calls (the step
// read_items_used, the host's run_decision_items_used), never from the model's
// answer. Handed over is not delivered: the host records an email before the
// call runs, so an email whose send failed after the handover still counts as
// handed over, and the message says so. The host's answer is also handed on at
// the end for an agent that started the run.
//
// Three more arms check this flow against the rules the runtime applies when
// it mounts a flow, the same rules cinatra-ai/email-outreach-agent checks for
// its own flow: (A) each input a step needs gets a value on each path to that
// step, (B) a closing statement declares no input its sentence does not read,
// and (C) each declared default is of the type its entry declares.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), "utf8"));
const oas = read("cinatra/oas.json");
const pkg = read("package.json");

const refs = oas.$referenced_components;
const nodesOfType = (type) => Object.values(refs).filter((n) => n.component_type === type);
const controlEdges = (oas.control_flow_connections ?? []).map((e) => ({
  from: e.from_node.$component_ref,
  to: e.to_node.$component_ref,
  branch: e.from_branch,
}));
const hasEdge = (from, to, branch) =>
  controlEdges.some((e) => e.from === from && e.to === to && (branch === undefined || e.branch === branch));
const dataEdges = (oas.data_flow_connections ?? []).map((e) => [
  e.source_node.$component_ref + "." + e.source_output,
  e.destination_node.$component_ref + "." + e.destination_input,
]);
const countDataEdges = (from, to) => dataEdges.filter(([f, t]) => f === from && t === to).length;
const outsideComment = (message) => String(message ?? "").replace(/\{#[\s\S]*?#\}/g, "");

/**
 * A renderer for the subset of the template language the closing message uses:
 * comments, `set name` ... `endset` blocks, `for name in list` loops, if / elif /
 * else / endif blocks, `{{ expression }}` output, and expressions built from
 * names, quoted text, numbers, true, false, `x['member']`, `x | length`,
 * `x is mapping`, ==, !=, and, or, not and brackets. It is not Jinja itself; a
 * construct outside the subset throws, so the message cannot grow one that this
 * test does not render.
 */
function renderTemplate(source, context) {
  const tokens = [];
  const pattern = /\{#[\s\S]*?#\}|\{%\s*([\s\S]*?)\s*%\}|\{\{\s*([\s\S]*?)\s*\}\}/g;
  let at = 0;
  for (let m; (m = pattern.exec(source)); at = pattern.lastIndex) {
    if (m.index > at) tokens.push({ text: source.slice(at, m.index) });
    if (!m[0].startsWith("{#")) tokens.push(m[1] !== undefined ? { tag: m[1] } : { out: m[2] });
  }
  if (at < source.length) tokens.push({ text: source.slice(at) });

  const evaluate = (expression, scope) => {
    const piece = /\s*('[^']*'|"[^"]*"|\d+|==|!=|\[|\]|\||[()]|[A-Za-z_]\w*)/y;
    const words = [];
    let end = 0;
    for (let m; (m = piece.exec(expression)); end = piece.lastIndex) words.push(m[1]);
    if (expression.slice(end).trim() !== "") throw new Error(`unsupported expression: ${expression}`);
    let js = "";
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      if (word === "|" && words[i + 1] === "length") { js = `(${js}).length`; i += 1; continue; }
      if (word === "is" && words[i + 1] === "mapping") { js = js.replace(/(\S+)\s*$/, "isMapping($1)"); i += 1; continue; }
      if (word === "==") js += "===";
      else if (word === "!=") js += "!==";
      else if (word === "and") js += "&&";
      else if (word === "or") js += "||";
      else if (word === "not") js += "!";
      else if (word === "true" || word === "false" || /^['"\d\[\]()]/.test(word)) js += word;
      else if (Object.hasOwn(scope, word)) js += `scope.${word}`;
      else throw new Error(`the template reads ${word}, which is not an input`);
      js += " ";
    }
    const isMapping = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    return Function("scope", "isMapping", `return (${js});`)(scope, isMapping);
  };

  let cursor = 0;
  const block = (on, stops, scope) => {
    let out = "";
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (token.tag !== undefined && stops.includes(token.tag.split(" ")[0])) return out;
      cursor += 1;
      if (token.text !== undefined) {
        if (on) out += token.text;
      } else if (token.out !== undefined) {
        if (on) out += String(evaluate(token.out, scope));
      } else if (/^set \w+$/.test(token.tag)) {
        const value = block(on, ["endset"], scope);
        if (tokens[cursor++]?.tag !== "endset") throw new Error("a set block is not closed");
        if (on) scope[token.tag.slice(4)] = value;
      } else if (/^for \w+ in \w+$/.test(token.tag)) {
        const [, name, , list] = token.tag.split(" ");
        const begin = cursor;
        const items = on ? evaluate(list, scope) : [];
        if (on && !Array.isArray(items)) throw new Error(`${list} is not a list`);
        if (items.length === 0) block(false, ["endfor"], scope);
        for (const item of items) {
          cursor = begin;
          out += block(true, ["endfor"], { ...scope, [name]: item });
        }
        if (tokens[cursor++]?.tag !== "endfor") throw new Error("a for loop is not closed");
      } else if (token.tag.startsWith("if ")) {
        let taken = on && Boolean(evaluate(token.tag.slice(3), scope));
        out += block(taken, ["elif", "else", "endif"], scope);
        for (;;) {
          const tag = tokens[cursor++]?.tag;
          if (tag === undefined) throw new Error("an if block is not closed");
          if (tag === "endif") break;
          const wanted = tag === "else" ? on && !taken : tag.startsWith("elif ") ? on && !taken && Boolean(evaluate(tag.slice(5), scope)) : null;
          if (wanted === null) throw new Error(`unsupported tag: ${tag}`);
          out += block(wanted, ["elif", "else", "endif"], scope);
          taken = taken || wanted;
        }
      } else {
        throw new Error(`unsupported tag: ${token.tag}`);
      }
    }
    return out;
  };
  return block(true, [], { ...context });
}

const item = (n, used) => ({
  artifactId: `item-${n}`,
  representationRevisionId: `rev-${n}`,
  used,
  ...(used ? { usedAt: "2026-12-01T09:00:00.000Z" } : {}),
});
const render = (items, decisionUsedWhole = false) =>
  renderTemplate(refs.delivery_summary.message, { items, decisionUsedWhole });
const CAVEAT =
  "\n\nAn email handed to the mail connector is not confirmed as delivered: when its send failed after the handover, it is still counted as handed over.";

test("(19) the run ends in plain language after the host's record of the send, never in the envelope", () => {
  const summary = refs.delivery_summary;
  assert.ok(summary, "the run has no closing statement");
  assert.equal(summary.component_type, "OutputMessageNode");
  assert.ok(oas.nodes.some((n) => n.$component_ref === "delivery_summary"), "the closing statement is not a step of the flow");
  assert.ok(hasEdge("send", "read_items_used"), "the send does not lead to the host read");
  assert.ok(hasEdge("read_items_used", "delivery_summary"), "the host read does not lead to the closing statement");
  assert.ok(hasEdge("delivery_summary", "end"), "the closing statement does not lead to the end");
  assert.ok(!hasEdge("send", "end") && !hasEdge("send", "delivery_summary"), "the run skips the host read after the send");
  // The host's answer is handed on at the end, for an agent that started the run.
  assert.deepEqual(refs.end.outputs.map((o) => o.title), ["sendItems", "decisionUsedWhole"]);
  assert.deepEqual(oas.outputs.map((o) => o.title), refs.end.outputs.map((o) => o.title));
  assert.equal(countDataEdges("read_items_used.items", "end.sendItems"), 1);
  assert.equal(countDataEdges("read_items_used.decisionUsedWhole", "end.decisionUsedWhole"), 1);
});

test("(19) the closing statement takes its numbers from the host read's answer, not from the send step's output", () => {
  const summary = refs.delivery_summary;
  assert.equal(summary.metadata?.cinatra?.purpose, "plain-language-delivery-ending");
  assert.deepEqual(summary.inputs, [
    { title: "decisionUsedWhole", type: "boolean", default: false },
    { title: "items", type: "array" },
  ]);
  const into = dataEdges.filter(([, to]) => to.startsWith("delivery_summary.")).map(([from, to]) => `${from}>${to}`).sort();
  assert.deepEqual(into, [
    "read_items_used.decisionUsedWhole>delivery_summary.decisionUsedWhole",
    "read_items_used.items>delivery_summary.items",
  ]);
  assert.deepEqual(dataEdges.filter(([from]) => from.startsWith("send.")), [], "an edge takes the model's answer");
});

test("(19) no approved email used: none handed over, every one not sent", () => {
  assert.equal(render([item(1, false), item(2, false)]), "No approved email was handed to the mail connector. 2 approved emails were not sent.");
  assert.equal(render([item(1, false)]), "No approved email was handed to the mail connector. 1 approved email was not sent.");
});

test("(19) some approved emails used: the two counts, then that handed over is not delivered", () => {
  assert.equal(
    render([item(1, true), item(2, false), item(3, true)]),
    "2 approved emails were handed to the mail connector. 1 approved email was not sent." + CAVEAT,
  );
});

test("(19) every approved email used: only the count handed over, then that handed over is not delivered", () => {
  assert.equal(render([item(1, true)]), "1 approved email was handed to the mail connector." + CAVEAT);
  assert.equal(render([item(1, true), item(2, true), item(3, true)]), "3 approved emails were handed to the mail connector." + CAVEAT);
});

test("(19) a decision used as a whole is named, since the counts may then miss what that call handed over", () => {
  assert.equal(
    render([item(1, false)], true),
    "No approved email was handed to the mail connector. 1 approved email was not sent." +
      " One call used the whole approved send at once, so these counts may not show every email it handed over.",
  );
});

test("(19) the closing statement never claims a delivery, and counts an entry that is not a record as not sent", () => {
  for (const items of [[], [item(1, true)], [item(1, true), item(2, false)]]) {
    assert.doesNotMatch(render(items), /\b(was|were) (sent|delivered)\b/);
  }
  assert.equal(render([]), "No approved email was handed to the mail connector.");
  assert.equal(render(["x", null, item(1, true)]), "1 approved email was handed to the mail connector. 2 approved emails were not sent." + CAVEAT);
});

test("(19) the closing statement follows the host read, the host read the send, the send the confirmed test email, the test email the read step, the read step the filing step", () => {
  const into = (id) => controlEdges.filter((e) => e.to === id).map((e) => e.from).sort();
  assert.deepEqual(into("delivery_summary"), ["read_items_used"]);
  assert.deepEqual(into("read_items_used"), ["send"]);
  // The send follows the ok branch of the question about the test email, and the test email follows the read
  // (cinatra-ai/cinatra#4860). The read is generic steps (cinatra-ai/cinatra#5107): the test address follows its last
  // check's ok branch, and its first step follows the filing step. The end is reached after the closing statement, or from a refused check's closing
  // message, which runs only if that check's run_refuse step did not fail the run.
  assert.deepEqual(into("send"), ["test_confirm_branch"]);
  assert.ok(hasEdge("test_confirm_branch", "send", "ok"), "the send is not on the ok branch of the question about the test email");
  assert.deepEqual(into("test_confirm_gate"), ["test_sent_branch"]);
  assert.ok(hasEdge("test_sent_branch", "test_confirm_gate", "ok"), "the question is asked without the host's record of the test email");
  assert.deepEqual(into("test_items_used"), ["test_send"]);
  assert.deepEqual(into("test_send"), ["test_address_branch"]);
  assert.ok(hasEdge("test_address_branch", "test_send", "ok"), "the test send is not on the address check's ok branch");
  assert.deepEqual(into("test_address_gate"), ["resolve_send_branch"]);
  assert.ok(hasEdge("resolve_send_branch", "test_address_gate", "ok"), "the test email is not on the read's ok branch");
  // The filing is generic steps (cinatra-ai/cinatra#5278): its save, or its check's branch for a list with nothing to
  // save, goes on to the read.
  assert.deepEqual(into("send_inputs_wrap"), ["file_list_branch", "file_recipients"]);
  assert.deepEqual(into("file_recipients"), ["file_list_branch"]);
  // The filing follows the sender check's ok branch (cinatra-ai/cinatra#6461), which the start reaches first.
  assert.deepEqual(into("file_ref_wrap"), ["sender_branch"]);
  assert.ok(hasEdge("sender_branch", "file_ref_wrap", "ok"), "the filing is not on the sender check's ok branch");
  assert.deepEqual(into("sender_given_wrap"), ["start"]);
  assert.deepEqual(
    into("end"),
    ["delivery_summary", "file_list_refused", "file_ref_refused", "resolve_send_refused", "send_inputs_refused", "send_join_refused", "send_list_refused", "sender_refused", "test_address_refused", "test_confirm_refused", "test_sent_refused"],
  );
});

// ---------------------------------------------------------------------------
// (A) every required step input has a source on every path that reaches it
// ---------------------------------------------------------------------------

/** The inputs a node CONSUMES: an EndNode names them under `outputs`, every
 *  other node declares `inputs`. */
function consumedInputs(node) {
  if (node.component_type === "EndNode") return node.outputs ?? [];
  return node.inputs ?? [];
}

/** Walk the flow the way the runtime loader does, returning each input it
 *  would demand from the StartStep. */
function unsourcedInputs() {
  const steps = new Map();
  for (const ref of oas.nodes ?? []) steps.set(ref.$component_ref, refs[ref.$component_ref]);
  const beginId = oas.start_node.$component_ref;
  const startTitles = new Set((steps.get(beginId)?.inputs ?? []).map((i) => i.title));
  const flowDataEdges = (oas.data_flow_connections ?? []).map((e) => ({
    from: e.source_node.$component_ref,
    key: `${e.destination_node.$component_ref}.${e.destination_input}`,
  }));
  const successors = (id) => controlEdges.filter((e) => e.from === id).map((e) => e.to);

  const violations = [];
  const visited = new Map();
  const queue = [[beginId, new Set()]];
  while (queue.length > 0) {
    const [id, incoming] = queue.pop();
    let produced = incoming;
    if (visited.has(id)) {
      const seen = visited.get(id);
      if ([...seen].every((k) => produced.has(k))) continue;
      produced = new Set([...produced].filter((k) => seen.has(k)));
    }
    visited.set(id, produced);

    const node = steps.get(id);
    if (!node) continue;
    if (id !== beginId) {
      for (const descriptor of consumedInputs(node)) {
        const key = `${id}.${descriptor.title}`;
        if (produced.has(key)) continue;
        if (Object.hasOwn(descriptor, "default")) continue;
        if (startTitles.has(descriptor.title)) continue;
        violations.push(key);
      }
    }

    const next = new Set(produced);
    for (const edge of flowDataEdges) if (edge.from === id) next.add(edge.key);
    for (const child of successors(id)) queue.push([child, new Set(next)]);
  }
  return violations;
}

test("every required step input has a source on every path that reaches it", () => {
  const found = unsourcedInputs();
  assert.deepEqual(
    found,
    [],
    "the runtime refuses to mount a flow whose step requires an input the StartStep does not carry: " + found.join(", "),
  );
});

// ---------------------------------------------------------------------------
// (B) an OutputMessageNode declares only inputs its template reads
// ---------------------------------------------------------------------------

test("an output message declares only inputs its template reads", () => {
  const offenders = [];
  for (const node of nodesOfType("OutputMessageNode")) {
    const rendered = outsideComment(node.message);
    for (const { title } of node.inputs ?? []) {
      if (!new RegExp(`\\b${title}\\b`).test(rendered)) offenders.push(`${node.id}.${title}`);
    }
  }
  assert.deepEqual(offenders, [], "the runtime rejects an input the template never reads: " + offenders.join(", "));
});

// ---------------------------------------------------------------------------
// (C) every declared default fits its declared type
// ---------------------------------------------------------------------------

/** Whether a default fits a declared JSON schema type, by the rule the
 *  runtime's spec loader applies at mount: null only where the type carries
 *  "null", an object only a plain object, an array only a list, a string only a
 *  string, and the numeric types (number, integer, boolean) a number or a
 *  boolean. A type written as a list is read as any of its members. */
function defaultFitsType(value, type) {
  if (Array.isArray(type)) return type.some((member) => defaultFitsType(value, member));
  if (value === null) return type === "null";
  switch (type) {
    case "object":
      return typeof value === "object" && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
    case "integer":
    case "boolean":
      return typeof value === "number" || typeof value === "boolean";
    default:
      return false;
  }
}

test("(19) every declared default fits its declared type", () => {
  assert.ok(nodesOfType("OutputMessageNode").length > 0, "the flow has no closing statement to check");
  const misfits = [];
  const check = (owner, descriptors) => {
    for (const d of descriptors ?? []) {
      if (!Object.hasOwn(d, "default") || d.type === undefined) continue;
      if (!defaultFitsType(d.default, d.type)) misfits.push(`${owner}.${d.title}`);
    }
  };
  check(oas.id, oas.inputs);
  check(oas.id, oas.outputs);
  for (const [id, component] of Object.entries(refs)) {
    check(id, component.outputs);
    // The runtime's loader drops a gate's declared inputs before the load.
    if (component.component_type !== "InputMessageNode") check(id, component.inputs);
  }
  assert.deepEqual(
    misfits,
    [],
    "the runtime refuses a default its declared type does not allow: " + misfits.join(", "),
  );

  const message = String(refs.delivery_summary?.message ?? "");
  assert.ok(message.includes("{% for i in items %}"), "the closing sentence does not count over the host's items");
});

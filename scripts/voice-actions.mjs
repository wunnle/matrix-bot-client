// Jane's own writes (BEN-395): small, exact actions that voice mode does
// itself instead of asking an agent, so they take a second, not a minute.
// The client has Sinan confirm each one out loud first (src/lib/voice/actions.ts);
// this side only checks the shape. POST /voice-action in construct-api.mjs.
//
//   { kind: "discord", id, action: "done" | "pend" | "undone" | "unpend" }
//       The kept/done list the home page's Discord widget, the morning card and
//       the digests all read (~/.hermes/state/discord/room.json); same rules as
//       the home page's discordAction (homepage server/sources/discord.mjs).
//   { kind: "task", title, due?, work?, note? }   Fastmail task (Colonist list when work)
//   { kind: "complete_task", uid }                mark a Fastmail task done
//   { kind: "issue", title, description? }        Linear issue in BEN
//   { kind: "needs", act: { kind: "discord" | "linear", ids }, undo? }
//       Not Jane: a row ticked off in the "Needs you" panel (src/lib/needsAct.ts).
//       Discord as above; Linear notifications are marked read. The rest, and
//       taking the row out of the pinned list, is colonist-copilot's needs-act.mjs.
//   { kind: "question", id, text } | { kind: "question", act: "react" | "remind", id, on }
//       Not Jane: a question card (src/lib/question.ts). Puts the reply or a 👍
//       under the question as Sinan, or sets a Fastmail reminder;
//       colonist-copilot's question-reply.mjs only takes questions its own
//       cards asked, and one reply for each.
//   { kind: "triage", proposal }
//       Not Jane: Apply on a triage card (src/lib/triageAct.ts). The change was
//       stored by colonist-copilot's triage.mjs; the card only sends its id.
// Sinan calls Fastmail reminders "tasks" and Linear items "issues".
import { execFile } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";

const HOME = homedir();
const SCRIPTS = `${HOME}/.hermes/scripts`;
const ROOM_LIST = process.env.DISCORD_ROOM_LIST || `${HOME}/.hermes/state/discord/room.json`;
const LINEAR = `${HOME}/.local/bin/linear`;
const DONE_KEEP_MS = 30 * 864e5;

function run(cmd, args, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: SCRIPTS, timeout, maxBuffer: 8 << 20, env: process.env }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split("\n").pop()));
      else resolve(stdout);
    });
  });
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function loadRoom() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(ROOM_LIST, "utf8")); } catch { /* none yet */ }
  return { ...s, pending: s.pending || {}, done: s.done || {} };
}

function saveRoom(store) {
  const cutoff = Date.now() - DONE_KEEP_MS;
  for (const [id, at] of Object.entries(store.done)) if (at < cutoff) delete store.done[id];
  const tmp = `${ROOM_LIST}.voice.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 1));
  fs.renameSync(tmp, ROOM_LIST);
}

const label = (r) => (r ? `${r.author} in ${r.thread_name || r.channel_name || "?"}: ${String(r.content || "").replace(/\s+/g, " ").slice(0, 80)}` : null);

async function openAlerts() {
  return JSON.parse(await run("python3", [`${SCRIPTS}/discord_digest.py`, "alerts", "--since", "7d", "--json"], 30_000));
}

async function discord(b) {
  const id = str(b.id, 40);
  const action = str(b.action, 10);
  if (!/^\d{5,25}$/.test(id)) throw bad("id must be a Discord message id");
  if (!["done", "pend", "undone", "unpend"].includes(action)) throw bad("action is done, pend, undone or unpend");
  const store = loadRoom();
  let record = store.pending[id]?.record;
  if (!record) record = (await openAlerts()).find((r) => r.id === id);
  if (action === "pend") {
    if (!record) throw Object.assign(new Error("That message is no longer in the list."), { status: 409 });
    store.pending[id] = { ...store.pending[id], record, at: Date.now(), note: store.pending[id]?.note ?? null };
    delete store.done[id];
  } else if (action === "unpend") {
    delete store.pending[id];
  } else if (action === "done") {
    delete store.pending[id];
    store.done[id] = Date.now();
  } else {
    delete store.done[id];
  }
  saveRoom(store);
  return { done: `Discord ${action}`, what: label(record) || id };
}

const NEEDS_ACT = process.env.NEEDS_ACT_MODULE || `${HOME}/projects/colonist-copilot/src/needs-act.mjs`;

/** Done (or not) by id alone: no need to know the message, unlike "pend". */
async function markPings(ids, undo) {
  const store = loadRoom();
  for (const id of ids) {
    if (undo) delete store.done[id];
    else {
      delete store.pending[id];
      store.done[id] = Date.now();
    }
  }
  saveRoom(store);
}

async function needs(b) {
  const { act } = await import(NEEDS_ACT);
  return act({ act: b.act, undo: b.undo === true }, { discord: markPings });
}

const QUESTION_REPLY = process.env.QUESTION_REPLY_MODULE || `${HOME}/projects/colonist-copilot/src/question-reply.mjs`;

async function question(b) {
  const { answer, react, remind } = await import(QUESTION_REPLY);
  const id = str(b.id, 200);
  if (b.act === undefined) return answer({ id, text: str(b.text, 8000) });
  const act = b.act === "react" ? react : b.act === "remind" ? remind : undefined;
  if (!act || typeof b.on !== "boolean") throw bad("act is react or remind, with on true or false.");
  return act({ id, on: b.on });
}

const TRIAGE = process.env.TRIAGE_MODULE || `${HOME}/projects/colonist-copilot/src/triage.mjs`;

async function triage(b) {
  if (typeof b.proposal !== "string" || !/^[0-9a-f]{16}$/.test(b.proposal)) throw bad("Not a proposal id.");
  try {
    const { apply } = await import(TRIAGE);
    const { done, what, url } = await apply(b.proposal);
    return { done, what, url };
  } catch (err) {
    // The card shows the message in full; without a status the API would cut it.
    const status = [400, 409, 502].includes(err?.status) ? err.status : 502;
    throw Object.assign(new Error(String(err?.message || err)), { status });
  }
}

async function task(b) {
  const title = str(b.title, 200);
  if (!title) throw bad("title is required");
  const due = str(b.due, 30);
  if (due && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(due)) throw bad("due is YYYY-MM-DD or YYYY-MM-DDTHH:MM");
  const args = [`${SCRIPTS}/fastmail_tasks.py`, "add", "--title", title, "--json"];
  if (due) args.push("--due", due);
  if (b.work === true) args.push("--work");
  const note = str(b.note, 2000);
  if (note) args.push("--body", note);
  const out = JSON.parse(await run("python3", args, 45_000));
  return { done: "task", what: `${out.title} (${out.list}${due ? `, due ${due}` : ""})`, uid: out.uid };
}

async function completeTask(b) {
  const uid = str(b.uid, 200);
  if (!/^[\w.@:+-]{6,200}$/.test(uid)) throw bad("uid must be the [uid …] from the tasks briefing");
  let out;
  try {
    out = await run("python3", [`${SCRIPTS}/fastmail_tasks.py`, "complete", "--uid", uid], 45_000);
  } catch (err) {
    if (/not found/i.test(err.message)) throw Object.assign(new Error("No open task with that uid."), { status: 409 });
    throw err;
  }
  return { done: "task completed", what: out.trim().replace(/^Completed:\s*/, "") };
}

async function issue(b) {
  const title = str(b.title, 200);
  if (!title) throw bad("title is required");
  const args = ["create", "--team", "BEN", "--title", title];
  const description = str(b.description, 4000);
  if (description) args.push("--description", description);
  const out = JSON.parse(await run(LINEAR, args, 20_000));
  const made = out.issue || out;
  return { done: "issue", what: `${made.identifier} ${made.title}`, url: made.url };
}

const KINDS = { discord, needs, question, triage, task, complete_task: completeTask, issue };

/** Runs one action; throws with `.status` 400/409 for a bad request. */
export async function voiceAction(body) {
  const fn = Object.hasOwn(KINDS, body?.kind ?? "") && KINDS[body.kind];
  if (!fn) throw bad(`kind is one of ${Object.keys(KINDS).join(", ")}`);
  return fn(body);
}

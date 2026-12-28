import { appendFile } from 'node:fs/promises';

const RULES = new Set(['allow', 'ask', 'deny']);

/** Thrown when a call is refused. `code` is one of: denied, refused, over_budget, unknown_tool, bad_cost. */
export class Blocked extends Error {
  constructor(code, tool, message) {
    super(message);
    this.name = 'Blocked';
    this.code = code;
    this.tool = tool;
  }
}

/** Appends every decision to a file, one JSON object per line. */
export const fileLog = (path) => (entry) => appendFile(path, JSON.stringify(entry) + '\n');

/**
 * Wrap a set of tools with rules that live in code, not in the prompt.
 *
 * @param {object} options
 * @param {Record<string, { run: Function, rule?: any, cost?: any, redact?: string[] }>} options.tools
 *   rule: 'allow' | 'ask' | 'deny', or (input) => one of those. A tool without a rule is denied.
 *   cost: a number, or (input) => number. Counts towards the budget.
 *   redact: input fields to hide in the log.
 * @param {(request: object) => Promise<boolean | { ok: boolean, by?: string }>} [options.approve] Asks a person.
 * @param {number} [options.budget] The most this gate may spend in its lifetime. No budget means no cap.
 * @param {(entry: object) => any} [options.log] Called for every attempt. If it fails, the tool does not run.
 * @param {number} [options.approveTimeoutMs] No answer in this time counts as a no. Default: 10 minutes.
 */
export function gate({ tools, approve, budget = Infinity, log = () => {}, approveTimeoutMs = 600_000 }) {
  if (Number.isNaN(Number(budget)) || budget < 0) throw new TypeError('budget must be zero or more');
  const names = Object.keys(tools);
  let spent = 0;

  const resolve = async (value, input) => (typeof value === 'function' ? value(input) : value);

  async function askPerson(request) {
    if (!approve) return { ok: false, by: 'nobody to ask' };
    let timer;
    const timeout = new Promise((done) => { timer = setTimeout(() => done({ ok: false, by: 'timeout' }), approveTimeoutMs); });
    try {
      const answer = await Promise.race([approve(request), timeout]);
      if (answer === true) return { ok: true };
      return answer && answer.ok === true ? answer : { ok: false, by: answer?.by };
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(name, input = {}) {
    // Freeze a copy: the person approves exactly what the tool receives, even if the caller changes its object meanwhile.
    const args = deepFreeze(structuredClone(input));
    const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
    const shown = tool?.redact ? hide(args, tool.redact) : args;
    const write = (decision, extra = {}) => log({ at: new Date().toISOString(), tool: name, input: shown, decision, spent, ...extra });

    if (!tool) {
      await write('unknown_tool');
      throw new Blocked('unknown_tool', name, `There is no tool called "${name}".`);
    }

    const rule = (await resolve(tool.rule, args)) ?? 'deny';
    if (!RULES.has(rule) || rule === 'deny') {
      await write('denied');
      throw new Blocked('denied', name, `"${name}" is not allowed. Do not try again; hand this to a person.`);
    }

    const cost = (await resolve(tool.cost, args)) ?? 0;
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
      await write('bad_cost');
      throw new Blocked('bad_cost', name, `The cost of "${name}" could not be worked out, so it was not run.`);
    }
    if (spent + cost > budget) {
      await write('over_budget', { cost });
      throw new Blocked('over_budget', name, `"${name}" would go over the budget.`);
    }

    // Reserve before waiting for a person, so two calls in flight cannot both fit under the cap.
    spent += cost;
    let by;
    try {
      if (rule === 'ask') {
        const answer = await askPerson({ tool: name, input: args, cost });
        by = answer.by;
        if (!answer.ok) {
          spent -= cost;
          await write('refused', { cost, by });
          throw new Blocked('refused', name, `A person did not approve "${name}". Do not try again; explain and stop.`);
        }
      }
      await write(rule === 'ask' ? 'approved' : 'allowed', { cost, by });
    } catch (error) {
      if (!(error instanceof Blocked)) spent -= cost;
      throw error;
    }

    // From here the money may be gone even if the tool throws, so the reservation stays.
    let result;
    try {
      result = await tool.run(args);
    } catch (error) {
      await afterwards('failed', { cost, error: String(error?.message ?? error) });
      throw error;
    }
    await afterwards('done', { cost });
    return result;

    // The tool has already run. A log error here must not look like a failed tool, or the agent would run it again.
    async function afterwards(decision, extra) {
      try { await write(decision, extra); } catch { /* the decision before the run is already logged */ }
    }
  }

  return { call, names, get spent() { return spent; } };
}

function hide(input, fields) {
  const copy = { ...input };
  for (const field of fields) if (field in copy) copy[field] = '[hidden]';
  return copy;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

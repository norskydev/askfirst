# askfirst

Decide in code what your AI agent may do alone, what needs a person's yes, and what it may never do. It also keeps a spending cap and a log of every attempt. One file, no dependencies, Node 20 or newer.

"Always ask before refunding" in a prompt is a request, and a customer's email can talk the model out of it. A rule here runs outside the model, so the text it reads can't change it.

```bash
npm install github:norskydev/askfirst
```

```js
import { gate, fileLog } from 'askfirst';

const agent = gate({
  budget: 100,
  log: fileLog('agent-log.jsonl'),
  approve: async ({ tool, input, cost }) => askOnSlack(tool, input, cost), // your code; return true or false
  tools: {
    find_order: { rule: 'allow', run: findOrder },
    refund: {
      rule: ({ amount }) => (amount <= 20 ? 'allow' : 'ask'),
      cost: ({ amount }) => amount,
      run: refund,
    },
    delete_customer: { rule: 'deny', run: deleteCustomer },
  },
});

const result = await agent.call(toolName, toolInput); // both come from the model
```

Try the example, which asks you in the terminal: `node examples/support.js`

## The rules

| Rule | What happens |
|---|---|
| `allow` | Runs |
| `ask` | Waits for `approve`. Anything except `true` or `{ ok: true }` is a no, and so is no answer within 10 minutes |
| `deny` | Never runs |
| nothing set | Never runs. A tool you forgot to think about is a tool the agent can't use |

A rule can be a function of the input, so a $12 refund goes through and a $42 one waits.

## When a call is blocked

`call` throws a `Blocked` error with a `code`: `denied`, `refused`, `over_budget`, `unknown_tool` or `bad_cost`. Its message is written for the model. Send it back as the tool result, so the agent explains itself and stops trying.

## Details worth knowing

- The person approves a frozen copy of the input. Nothing can change it between the yes and the run.
- Money is reserved before anyone is asked, so two refunds in flight can't both squeeze under the cap. A no gives it back. A tool that crashes doesn't, because the payment may have gone out.
- If the log can't be written, the tool doesn't run.
- `redact: ['password']` keeps top-level fields out of the log. It doesn't look inside nested objects.

## What it doesn't do

- The budget lives in memory, per gate. Several processes, or a restart, each start from zero. For a daily cap across servers, keep the total in your database.
- It can't tell whether an allowed action is a good idea. Keep the `allow` list to things you can undo.
- It doesn't replace permissions. Give the agent its own API key with the smallest access that works, and treat this as the second lock.

I [build AI agents for small businesses](https://norsky.dev/services/ai-agent-development), and this is how I'd set up the risky part. The longer version is in [AI agents for small business: rent one, build one, or write a script](https://norsky.dev/blog/ai-agents-for-small-business).

## License

MIT

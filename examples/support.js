// node examples/support.js
import { createInterface } from 'node:readline/promises';
import { gate, fileLog } from '../index.js';

const agent = gate({
  budget: 100,
  log: fileLog('agent-log.jsonl'),
  approve: async ({ tool, input }) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`The agent wants to run ${tool} with ${JSON.stringify(input)}. OK? (y/n) `);
    rl.close();
    return answer.trim().toLowerCase() === 'y';
  },
  tools: {
    find_order: { rule: 'allow', run: async ({ id }) => ({ id, status: 'shipped', total: 42 }) },
    refund: { rule: ({ amount }) => (amount <= 20 ? 'allow' : 'ask'), cost: ({ amount }) => amount, run: async ({ id, amount }) => `Refunded $${amount} on ${id}` },
    delete_customer: { rule: 'deny', run: async () => {} },
  },
});

// Stand-ins for the tool calls a model would make.
for (const [name, input] of [['find_order', { id: 'A-1041' }], ['refund', { id: 'A-1041', amount: 12 }], ['refund', { id: 'A-1041', amount: 42 }], ['delete_customer', { id: 7 }]]) {
  try {
    console.log(name, '->', await agent.call(name, input));
  } catch (error) {
    // Send error.message back to the model as the tool result, so it can explain itself instead of retrying.
    console.log(name, '-> blocked:', error.code, '|', error.message);
  }
}
console.log('Spent', agent.spent);

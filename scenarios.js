/** Each scenario is real code: the page runs it, and so do the tests. */
export const scenarios = [
  {
    id: 'last-ticket',
    title: 'The last ticket',
    story: 'One ticket is left. Three people press Buy at the same moment.',
    fix: 'Check and take the ticket in one step that nothing can interrupt.',
    broken: `const tickets = world.value('tickets', 1);
let sold = 0;

const buy = async () => {
  const left = await tickets.get();
  if (left > 0) {
    await tickets.set(left - 1);
    sold++;
  }
};

world.task('Asha', buy);
world.task('Ben', buy);
world.task('Chitra', buy);

return () => assert(sold <= 1, \`Sold \${sold} tickets, had 1\`);`,
    fixed: `const tickets = world.value('tickets', 1);
let sold = 0;

const buy = async () => {
  // Like: UPDATE … SET left = left - 1 WHERE left > 0
  let got = false;
  await tickets.update((left) => {
    got = left > 0;
    return got ? left - 1 : left;
  });
  if (got) sold++;
};

world.task('Asha', buy);
world.task('Ben', buy);
world.task('Chitra', buy);

return () => assert(sold <= 1, \`Sold \${sold} tickets, had 1\`);`,
  },
  {
    id: 'double-refund',
    title: 'The double refund',
    story: 'Support presses Refund while an automatic refund is already on its way.',
    fix: 'Hold a lock on the order from the check until the refund is recorded.',
    broken: `const order = world.value('order', 'paid');
let refunded = 0;

const refund = async () => {
  if ((await order.get()) !== 'paid') return;
  await world.step('send ₹500 back', () => { refunded += 500; });
  await order.set('refunded');
};

world.task('Support', refund);
world.task('Autopilot', refund);

return () => assert(refunded === 500, \`Refunded ₹\${refunded} for a ₹500 order\`);`,
    fixed: `const order = world.value('order', 'paid');
const row = world.mutex('order row');
let refunded = 0;

const refund = () => row.hold(async () => {
  if ((await order.get()) !== 'paid') return;
  await world.step('send ₹500 back', () => { refunded += 500; });
  await order.set('refunded');
});

world.task('Support', refund);
world.task('Autopilot', refund);

return () => assert(refunded === 500, \`Refunded ₹\${refunded} for a ₹500 order\`);`,
  },
  {
    id: 'deadlock',
    title: 'The polite deadlock',
    story: 'Asha sends money to Ben while Ben sends money to Asha. Both lock carefully.',
    fix: 'Always take the locks in the same order, whoever is paying.',
    broken: `const locks = { asha: world.mutex("Asha's account"), ben: world.mutex("Ben's account") };
const money = { asha: 100, ben: 100 };

const send = (from, to, amount) =>
  locks[from].hold(() =>
    locks[to].hold(() => {
      money[from] -= amount;
      money[to] += amount;
    }));

world.task('Asha', () => send('asha', 'ben', 30));
world.task('Ben', () => send('ben', 'asha', 10));

return () => assert(money.asha === 80 && money.ben === 120, 'Money went missing');`,
    fixed: `const locks = { asha: world.mutex("Asha's account"), ben: world.mutex("Ben's account") };
const money = { asha: 100, ben: 100 };

const send = (from, to, amount) => {
  const [first, second] = [from, to].sort();
  return locks[first].hold(() =>
    locks[second].hold(() => {
      money[from] -= amount;
      money[to] += amount;
    }));
};

world.task('Asha', () => send('asha', 'ben', 30));
world.task('Ben', () => send('ben', 'asha', 10));

return () => assert(money.asha === 80 && money.ben === 120, 'Money went missing');`,
  },
  {
    id: 'logged-out',
    title: 'The surprise logout',
    story: 'Two requests find the session expired. Each renews it with a key that works once.',
    fix: 'Take a lock, then look again: someone may have renewed it already.',
    broken: `const session = world.value('session', { key: 1, fresh: false });
let serverKey = 1;

const request = async () => {
  const { key, fresh } = await session.get();
  if (fresh) return;
  const next = await world.step(\`renew with key \${key}\`, () => {
    assert(key === serverKey, \`Key \${key} was already used, so the user is logged out\`);
    return ++serverKey;
  });
  await session.set({ key: next, fresh: true });
};

world.task('Load profile', request);
world.task('Load orders', request);`,
    fixed: `const session = world.value('session', { key: 1, fresh: false });
const renewing = world.mutex('renewal');
let serverKey = 1;

const request = () => renewing.hold(async () => {
  const { key, fresh } = await session.get();
  if (fresh) return;
  const next = await world.step(\`renew with key \${key}\`, () => {
    assert(key === serverKey, \`Key \${key} was already used, so the user is logged out\`);
    return ++serverKey;
  });
  await session.set({ key: next, fresh: true });
});

world.task('Load profile', request);
world.task('Load orders', request);`,
  },
  {
    id: 'stale-search',
    title: 'The stale search',
    story: 'You type “cat”, then “cats”. The answers come back in any order they like.',
    fix: 'Before showing an answer, check that it is still the one being asked for.',
    broken: `let shown = '';

const search = async (text) => {
  await world.step(\`answer for "\${text}" arrives\`);
  shown = text;
};

world.task('Typing "cat"', () => search('cat'));
world.task('Typing "cats"', () => search('cats'));

return () => assert(shown === 'cats', \`The box says "cats", the results say "\${shown}"\`);`,
    fixed: `let shown = '';
let latest = '';

const search = async (text) => {
  latest = text;
  await world.step(\`answer for "\${text}" arrives\`);
  if (latest === text) shown = text;
};

world.task('Typing "cat"', () => search('cat'));
world.task('Typing "cats"', () => search('cats'));

return () => assert(shown === 'cats', \`The box says "cats", the results say "\${shown}"\`);`,
  },
  {
    id: 'helpful-retry',
    title: 'The helpful retry',
    story: 'One customer, one payment, and a network that may lose the reply.',
    fix: 'Send the same key with every try, so the bank can spot a repeat.',
    broken: `let charged = 0;

const pay = async () => {
  const network = await world.choose('network', ['fine', 'request lost', 'reply lost']);
  if (network === 'request lost') return false;
  await world.step('bank charges ₹900', () => { charged += 900; });
  return network === 'fine';
};

world.task('Checkout', async () => {
  for (let tries = 0; tries < 3; tries++) {
    if (await pay()) return;
  }
});

return () => assert(charged <= 900, \`Charged ₹\${charged} for a ₹900 basket\`);`,
    fixed: `let charged = 0;
const seen = new Set();

const pay = async (key) => {
  const network = await world.choose('network', ['fine', 'request lost', 'reply lost']);
  if (network === 'request lost') return false;
  await world.step(\`bank gets key \${key}\`, () => {
    if (!seen.has(key)) charged += 900;
    seen.add(key);
  });
  return network === 'fine';
};

world.task('Checkout', async () => {
  for (let tries = 0; tries < 3; tries++) {
    if (await pay('basket-7')) return;
  }
});

return () => assert(charged <= 900, \`Charged ₹\${charged} for a ₹900 basket\`);`,
  },
];

export function assert(condition, message = 'Assertion failed') {
  if (!condition) throw new Error(message);
}

/** Turn scenario source into a function `explore` can run. */
export function compile(source) {
  const scenario = new Function('world', 'assert', `"use strict";\n${source}`);
  return (world) => scenario(world, assert);
}

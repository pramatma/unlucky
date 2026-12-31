// Testing ordinary code: `withdraw` knows nothing about unlucky.
// Run it with: node --test examples/wallet.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, UnluckyError } from '../src/index.ts';

interface Accounts {
  balance(): Promise<number>;
  save(balance: number): Promise<void>;
  take(amount: number): Promise<boolean>;
}

async function withdraw(accounts: Accounts, amount: number): Promise<void> {
  const balance = await accounts.balance();
  if (balance < amount) return;
  await accounts.save(balance - amount);
}

async function withdrawSafely(accounts: Accounts, amount: number): Promise<void> {
  await accounts.take(amount);
}

/** Stands in for the database. */
class MemoryAccounts implements Accounts {
  now = 100;
  async balance() {
    return this.now;
  }
  async save(balance: number) {
    this.now = balance;
  }
  async take(amount: number) {
    if (this.now < amount) return false;
    this.now -= amount;
    return true;
  }
}

const withdrawTwice = (work: typeof withdraw) =>
  check((world) => {
    const store = new MemoryAccounts();
    const accounts = world.wrap('accounts', store, { reads: ['balance'] });
    world.task('phone', () => work(accounts, 30));
    world.task('laptop', () => work(accounts, 50));
    return () => assert.equal(store.now, 20);
  });

test('the simple version loses a withdrawal', async () => {
  await assert.rejects(withdrawTwice(withdraw), UnluckyError);
});

test('the safe version survives every order', async () => {
  await withdrawTwice(withdrawSafely);
});

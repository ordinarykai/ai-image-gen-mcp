import { describe, expect, it } from 'vitest'
import { RequestBudget, type RequestLease } from '../requestBudget.js'

async function release(lease: RequestLease): Promise<void> {
  await lease.release()
}

describe('RequestBudget', () => {
  it('admits work within simultaneous activity and byte limits', async () => {
    const budget = new RequestBudget({
      maxActive: 2,
      maxActiveBytes: 8,
      maxRequestBytes: 8,
      maxWaiting: 2,
      maxInFlight: 4,
    })
    const first = await budget.acquire(4)
    const second = await budget.acquire(4)
    expect(budget.snapshot()).toMatchObject({ active: 2, activeBytes: 8, waiting: 0, inFlight: 2 })
    await release(first)
    await release(second)
    expect(budget.snapshot()).toMatchObject({ active: 0, activeBytes: 0, inFlight: 0 })
  })

  it('admits generation jobs without input reference bytes', async () => {
    const budget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 8,
      maxRequestBytes: 8,
      maxWaiting: 1,
      maxInFlight: 2,
    })
    const lease = await budget.acquire(0, { timeoutMs: 10 })
    expect(budget.snapshot()).toMatchObject({ active: 1, activeBytes: 0, inFlight: 1 })
    await lease.release()
  })

  it('grants queued requests in FIFO order', async () => {
    const budget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 32,
      maxRequestBytes: 32,
      maxWaiting: 3,
      maxInFlight: 4,
    })
    const first = await budget.acquire(1)
    const order: number[] = []
    const second = budget.acquire(1).then((lease) => {
      order.push(2)
      return lease
    })
    const third = budget.acquire(1).then((lease) => {
      order.push(3)
      return lease
    })
    await Promise.resolve()
    expect(budget.snapshot().waiting).toBe(2)
    await first.release()
    const secondLease = await second
    expect(order).toEqual([2])
    await secondLease.release()
    const thirdLease = await third
    expect(order).toEqual([2, 3])
    await thirdLease.release()
  })

  it('waits for byte capacity rather than bypassing the queue', async () => {
    const budget = new RequestBudget({
      maxActive: 2,
      maxActiveBytes: 8,
      maxRequestBytes: 8,
      maxWaiting: 2,
      maxInFlight: 4,
    })
    const first = await budget.acquire(7)
    const second = budget.acquire(2)
    await Promise.resolve()
    expect(budget.snapshot()).toMatchObject({ active: 1, activeBytes: 7, waiting: 1 })
    await first.release()
    const lease = await second
    expect(budget.snapshot().activeBytes).toBe(2)
    await lease.release()
  })

  it('returns immediate BUSY when work slots or the metadata queue are full', async () => {
    const budget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 4,
      maxRequestBytes: 4,
      maxWaiting: 1,
      maxInFlight: 2,
    })
    const first = await budget.acquire(1)
    const second = budget.acquire(1)
    await expect(budget.acquire(1)).rejects.toMatchObject({ code: 'BUSY' })
    await expect(budget.acquire(5)).rejects.toMatchObject({ code: 'INPUT_LIMIT' })
    await expect(budget.acquire(-1)).rejects.toMatchObject({ code: 'INPUT_LIMIT' })
    await first.release()
    await (await second).release()
    expect(budget.snapshot()).toMatchObject({ active: 0, waiting: 0, inFlight: 0 })
  })

  it('removes a cancelled waiter and releases all resources', async () => {
    const budget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 4,
      maxRequestBytes: 4,
      maxWaiting: 2,
      maxInFlight: 3,
    })
    const active = await budget.acquire(2)
    const controller = new AbortController()
    const waiting = budget.acquire(1, { signal: controller.signal })
    controller.abort(new Error('caller cancelled'))
    await expect(waiting).rejects.toThrow('caller cancelled')
    expect(budget.snapshot()).toMatchObject({ waiting: 0, inFlight: 1, activeBytes: 2 })
    await active.release()
    expect(budget.snapshot()).toMatchObject({ active: 0, activeBytes: 0, inFlight: 0 })
  })

  it('applies one total deadline while waiting and during activity', async () => {
    const budget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 4,
      maxRequestBytes: 4,
      maxWaiting: 2,
      maxInFlight: 3,
    })
    const active = await budget.acquire(1)
    await expect(budget.acquire(1, { timeoutMs: 5 })).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(budget.snapshot().waiting).toBe(0)
    const waitingLease = budget.acquire(1)
    await active.release()
    const lease = await waitingLease
    const timeoutBudget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 4,
      maxRequestBytes: 4,
      maxWaiting: 2,
      maxInFlight: 2,
    })
    const timed = await timeoutBudget.acquire(1, { timeoutMs: 5 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(timed.signal.aborted).toBe(true)
    expect(timed.signal.reason).toMatchObject({ code: 'TIMEOUT' })
    await lease.release()
    await timed.release()
    expect(timeoutBudget.snapshot()).toMatchObject({ active: 0, waiting: 0, inFlight: 0 })
  })

  it('releases the lease and advances the queue if metadata processing fails', async () => {
    const budget = new RequestBudget({
      maxActive: 1,
      maxActiveBytes: 4,
      maxRequestBytes: 4,
      maxWaiting: 1,
      maxInFlight: 2,
    })
    const first = await budget.acquire(2)
    const second = budget.acquire(1)
    await first.release()
    await (await second).release()
    const next = await budget.acquire(1)
    await next.release()
    expect(budget.snapshot()).toMatchObject({ active: 0, activeBytes: 0, waiting: 0, inFlight: 0 })
  })
})

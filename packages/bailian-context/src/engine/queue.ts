export class SequentialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private inflight = new Map<string, Promise<unknown>>();
  private activeCount = 0;

  get pending(): number {
    return this.activeCount;
  }

  enqueue<T>(jobKey: string, task: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(jobKey);
    if (existing) {
      return existing as Promise<T>;
    }

    this.activeCount += 1;
    const run = this.tail.then(async () => {
      try {
        return await task();
      } finally {
        this.activeCount -= 1;
        this.inflight.delete(jobKey);
      }
    });

    this.inflight.set(jobKey, run);
    // Prevent unhandled rejections from poisoning subsequent queued tasks
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async drain(): Promise<void> {
    await this.tail;
  }
}

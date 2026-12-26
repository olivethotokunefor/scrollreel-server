export class QueueFullError extends Error {
  constructor(message = 'Capture queue is full. Please try again shortly.') {
    super(message);
    this.name = 'QueueFullError';
  }
}

export class QueueAbortedError extends Error {
  constructor(message = 'Capture request was cancelled before starting.') {
    super(message);
    this.name = 'QueueAbortedError';
  }
}

interface QueueEntry<T> {
  task: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export interface QueueStats {
  active: boolean;
  queued: number;
  maxQueue: number;
}

/**
 * Serializes async jobs so only one executes at a time (concurrency = 1),
 * bounding pending jobs so a small 512MB instance cannot run out of memory.
 */
export class SerialQueue {
  private readonly maxQueueSize: number;
  private readonly pending: QueueEntry<unknown>[] = [];
  private active = false;

  constructor(maxQueueSize = 5) {
    this.maxQueueSize = maxQueueSize;
  }

  getStats(): QueueStats {
    return {
      active: this.active,
      queued: this.pending.length,
      maxQueue: this.maxQueueSize,
    };
  }

  enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new QueueAbortedError());
    }

    if (this.active && this.pending.length >= this.maxQueueSize) {
      return Promise.reject(new QueueFullError());
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueueEntry<T> = { task, resolve, reject, signal };

      if (signal) {
        const onAbort = () => {
          const index = this.pending.indexOf(entry as QueueEntry<unknown>);
          if (index !== -1) {
            this.pending.splice(index, 1);
            reject(new QueueAbortedError());
          }
        };
        entry.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pending.push(entry as QueueEntry<unknown>);
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.active) return;

    const next = this.pending.shift();
    if (!next) return;

    this.active = true;
    if (next.signal && next.onAbort) {
      next.signal.removeEventListener('abort', next.onAbort);
    }

    try {
      if (next.signal?.aborted) {
        next.reject(new QueueAbortedError());
      } else {
        const result = await next.task();
        next.resolve(result);
      }
    } catch (err) {
      next.reject(err);
    } finally {
      this.active = false;
      void this.drain();
    }
  }
}

export const captureQueue = new SerialQueue(5);

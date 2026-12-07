// JobEventsListener (табл. 2.11): BullMQ QueueEvents черг generation і maintenance →
// ProgressPublisher процесу Backend API (доставка подій між процесами, §2.1.1).
import { QueueEvents } from 'bullmq';

/**
 * @param {{ connectionFactory: () => import('ioredis').Redis,
 *   progressPublisher: import('../../core/modules/monitoring/index.js').ProgressPublisher }} deps
 */
export function startJobEventsListener({ connectionFactory, progressPublisher }) {
  const listeners = ['generation', 'maintenance'].map((queue) => {
    const events = new QueueEvents(queue, { connection: connectionFactory() });
    events.on('error', () => {}); // помилки з'єднання журналює connectionFactory
    events.on('completed', ({ jobId, returnvalue }) =>
      progressPublisher.emit(`${queue}.completed`, { jobId, result: returnvalue }),
    );
    events.on('failed', ({ jobId, failedReason }) =>
      progressPublisher.emit(`${queue}.failed`, { jobId, failedReason }),
    );
    return events;
  });
  return { close: () => Promise.all(listeners.map((l) => l.close())) };
}

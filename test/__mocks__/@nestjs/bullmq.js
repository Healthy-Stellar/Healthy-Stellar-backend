/**
 * Manual mock for @nestjs/bullmq.
 * @nestjs/bullmq is not installed; this mock satisfies imports in unit tests.
 */

const { Inject } = require('@nestjs/common');

const getQueueToken = (name) => `BullQueue_${name ?? 'default'}`;

// Inject by the same token getQueueToken() produces, so test modules can
// provide queues with `{ provide: getQueueToken(name), useValue: mockQueue }`.
const InjectQueue = (name) => Inject(getQueueToken(name));

const Processor = (queueName) => (target) => target;

class WorkerHost {
  async process() {}
}

const BullModule = {
  registerQueue: (..._args) => ({ module: class BullQueueModule {}, imports: [], exports: [] }),
  forRoot: (_options) => ({ module: class BullRootModule {}, imports: [], exports: [] }),
};

module.exports = { getQueueToken, InjectQueue, Processor, WorkerHost, BullModule };

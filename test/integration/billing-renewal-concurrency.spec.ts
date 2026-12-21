import { randomUUID } from 'node:crypto';
import { Body, Controller, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { DataSource } from 'typeorm';
import { Billing } from '../../src/billing/entities/billing.entity';
import { BillingLineItem } from '../../src/billing/entities/billing-line-item.entity';
import { Payment } from '../../src/billing/entities/payment.entity';
import { PatientSubscription } from '../../src/billing/entities/patient-subscription.entity';
import { SubscriptionPlan } from '../../src/billing/entities/subscription-plan.entity';
import { PaymentService } from '../../src/billing/services/payment.service';
import { SubscriptionService } from '../../src/billing/services/subscription.service';
import { CreatePaymentDto } from '../../src/billing/dto/payment.dto';
import { PaymentMethod, PaymentStatus, SubscriptionCadence, SubscriptionStatus } from '../../src/common/enums';
import { SubscriptionRenewalTask } from '../../src/jobs/subscription-renewal.task';
import { HttpIdempotencyEntity } from '../../src/idempotency/idempotency.entity';
import { IdempotencyInterceptor } from '../../src/idempotency/idempotency.interceptor';
import { TenantContext } from '../../src/tenant/context/tenant.context';

@Controller('payments')
class TestPaymentsController {
  constructor(private readonly payments: PaymentService) {}

  @Post()
  create(@Body() dto: CreatePaymentDto) {
    return this.payments.create(dto);
  }
}

jest.mock('uuid', () => ({ v4: require('node:crypto').randomUUID }));

const databaseUrl = process.env.BILLING_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite('billing with PostgreSQL', () => {
  const entities = [Billing, BillingLineItem, Payment, PatientSubscription, SubscriptionPlan, HttpIdempotencyEntity];
  const schema = 'billing_test_' + randomUUID().replace(/-/g, '');
  const patientId = randomUUID();
  let admin: DataSource;
  let database: DataSource;
  let payments: PaymentService;
  let app: INestApplication;

  beforeAll(async () => {
    admin = await new DataSource({ type: 'postgres', url: databaseUrl }).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    database = await new DataSource({
      type: 'postgres', url: databaseUrl, entities, schema, synchronize: true,
      extra: { options: `-c search_path=${schema},public -c lock_timeout=1500` },
    }).initialize();
    await database.query('CREATE SEQUENCE billing_invoice_seq');
    payments = new PaymentService(database.getRepository(Payment), database.getRepository(Billing),
      database.getRepository(BillingLineItem), database);
    const module = await Test.createTestingModule({
      controllers: [TestPaymentsController],
      providers: [{ provide: PaymentService, useValue: payments }],
    }).compile();
    app = module.createNestApplication();
    app.use((req: any, _res: any, next: () => void) => {
      req.user = { userId: 'test-principal' };
      TenantContext.run({ tenantId: 'test-tenant', tenantSlug: 'test', schemaName: schema }, next);
    });
    app.useGlobalInterceptors(new IdempotencyInterceptor(database.getRepository(HttpIdempotencyEntity), database));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (database?.isInitialized) await database.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.destroy();
    }
  });

  async function invoice() {
    return database.getRepository(Billing).save({
      invoiceNumber: randomUUID(), patientId, patientName: 'Fixture Patient',
      providerId: 'fixture', providerName: 'Fixture Provider', serviceDate: new Date(),
      totalCharges: 100, balance: 100, patientResponsibility: 100, status: 'open',
      dueDate: new Date(),
    });
  }

  async function completedPayment() {
    const billing = await invoice();
    return payments.create({
      billingId: billing.id, patientId, amount: 100,
      paymentMethod: PaymentMethod.PATIENT_PORTAL, paymentDate: new Date().toISOString(),
    } as CreatePaymentDto);
  }

  it('commits one renewal payment through the same connection', async () => {
    const plan = await database.getRepository(SubscriptionPlan).save({
      name: 'Plan', cadence: SubscriptionCadence.MONTHLY, price: 25,
    });
    const yesterday = new Date(Date.now() - 86400000);
    const subscription = await database.getRepository(PatientSubscription).save({
      patientId, patientName: 'Fixture Patient', planId: plan.id, currentPrice: 25,
      startDate: yesterday, currentPeriodStart: yesterday, currentPeriodEnd: yesterday,
      nextBillingDate: yesterday, cadence: SubscriptionCadence.MONTHLY,
      status: SubscriptionStatus.ACTIVE, autoRenew: true,
    });
    const service = new SubscriptionService(database.getRepository(SubscriptionPlan),
      database.getRepository(PatientSubscription), database.getRepository(Billing));
    const lock = { acquireLock: async () => true, releaseLock: async () => undefined };
    const task = new SubscriptionRenewalTask(database.getRepository(PatientSubscription), service, database, lock as any);
    Object.assign(task, { paymentGateway: { charge: async () => 'success' } });
    const flag = process.env.SUBSCRIPTION_RENEWAL_CHARGING_ENABLED;
    process.env.SUBSCRIPTION_RENEWAL_CHARGING_ENABLED = 'true';
    try {
      await task.processRenewals();
      const rows = await database.getRepository(Payment).findBy({ billing: { subscriptionId: subscription.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe(PaymentStatus.COMPLETED);
    } finally {
      if (flag === undefined) delete process.env.SUBSCRIPTION_RENEWAL_CHARGING_ENABLED;
      else process.env.SUBSCRIPTION_RENEWAL_CHARGING_ENABLED = flag;
    }
  });

  it('allows two partial refunds to reach the full amount', async () => {
    const payment = await completedPayment();
    await payments.refund({ paymentId: payment.id, refundAmount: 40, reason: 'fixture' });
    await payments.refund({ paymentId: payment.id, refundAmount: 60, reason: 'fixture' });
    expect((await payments.findById(payment.id)).status).toBe(PaymentStatus.REFUNDED);
  });

  it('rejects one concurrent over-refund with 400', async () => {
    const payment = await completedPayment();
    const results = await Promise.allSettled([60, 60].map((refundAmount) =>
      payments.refund({ paymentId: payment.id, refundAmount, reason: 'fixture' }),
    ));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.getStatus()).toBe(400);
    expect(Number((await payments.findById(payment.id)).refundedAmount)).toBe(60);
  });

  it('claims a pending payment only once across concurrent processors', async () => {
    const billing = await invoice();
    const payment = await database.getRepository(Payment).save({
      paymentNumber: randomUUID(), billingId: billing.id, patientId, amount: 20,
      paymentMethod: PaymentMethod.PATIENT_PORTAL, paymentDate: new Date(),
      status: PaymentStatus.PENDING, isPatientPayment: true,
    });
    const results = await Promise.allSettled([
      payments.processPayment(payment.id), payments.processPayment(payment.id),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(Number((await database.getRepository(Billing).findOneByOrFail({ id: billing.id })).balance)).toBe(80);
  });

  it('replays POST /payments for the same authenticated key', async () => {
    const billing = await invoice();
    const dto = { billingId: billing.id, patientId, amount: 20,
      paymentMethod: PaymentMethod.PATIENT_PORTAL, paymentDate: new Date().toISOString() };
    const send = () => request(app.getHttpServer()).post('/payments').set('Idempotency-Key', 'fixture-replay').send(dto);
    const first = await send().expect(201);
    const replay = await send().expect(201).expect('Idempotent-Replayed', 'true');
    expect(replay.body).toEqual(first.body);
    expect(await database.getRepository(Payment).countBy({ billingId: billing.id })).toBe(1);
  });
});

import { GraphQLSchemaBuilderModule, GraphQLSchemaFactory } from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import { AccessControlService } from '../access-control/services/access-control.service';
import { AuditLogService } from '../common/services/audit-log.service';
import { GdprService } from '../gdpr/services/gdpr.service';
import { MedicalRecordsService } from '../medical-records/services/medical-records.service';
import { PatientsService } from '../patients/patients.service';
import { RecordsService } from '../records/services/records.service';
import { UsersService } from '../users/users.service';
import { GraphqlPubSubService } from '../pubsub/services/graphql-pubsub.service';
import { IdempotencyService } from './services/idempotency.service';
import { UserDataLoader } from './dataloaders/user.dataloader';
import { RecordDataLoader } from './dataloaders/record.dataloader';
import {
  AccessGrantFieldResolver,
  AuditLogFieldResolver,
  MedicalRecordFieldResolver,
  QueryResolver,
} from './resolvers/query.resolver';
import { MutationResolver } from './resolvers/mutation.resolver';
import { PatientResolver } from './resolvers/patient.resolver';
import { RealtimeEventsResolver } from './resolvers/realtime-events.resolver';
import { RecordEventsResolver } from './subscriptions/record-events.resolver';

describe('GraphQL schema', () => {
  it('builds from the registered resolver types', async () => {
    const resolvers = [
      QueryResolver,
      MedicalRecordFieldResolver,
      AccessGrantFieldResolver,
      AuditLogFieldResolver,
      MutationResolver,
      PatientResolver,
      RealtimeEventsResolver,
      RecordEventsResolver,
    ];

    const moduleRef = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
      providers: [
        ...resolvers,
        ...[
          AccessControlService,
          AuditLogService,
          GdprService,
          MedicalRecordsService,
          PatientsService,
          RecordsService,
          UsersService,
          GraphqlPubSubService,
          IdempotencyService,
          UserDataLoader,
          RecordDataLoader,
        ].map((provider) => ({ provide: provider, useValue: {} })),
      ],
    }).compile();

    const schema = await moduleRef.get(GraphQLSchemaFactory).create(resolvers);

    expect(schema.getQueryType()?.getFields()).toHaveProperty('records');
    expect(schema.getMutationType()?.getFields()).toHaveProperty('grantAccess');
  });
});

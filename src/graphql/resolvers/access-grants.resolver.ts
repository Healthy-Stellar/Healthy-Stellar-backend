import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { AccessControlService } from '../../access-control/services/access-control.service';
import { AccessLevel } from '../../access-control/entities/access-grant.entity';
import { AccessGrantType } from '../types/schema.types';
import { GrantAccessInput } from '../inputs';
import { GqlAuthGuard, CurrentUser } from '../guards/gql-auth.guard';

@Resolver(() => AccessGrantType)
@UseGuards(GqlAuthGuard)
export class AccessGrantsResolver {
  constructor(private readonly accessControlService: AccessControlService) {}

  @Query(() => [AccessGrantType])
  async accessGrants(
    @Args('patientId', { type: () => ID }) patientId: string,
  ): Promise<AccessGrantType[]> {
    return this.accessControlService.getPatientGrants(patientId) as any;
  }

  @Mutation(() => AccessGrantType)
  async grantAccess(
    @Args('input') input: GrantAccessInput,
    @CurrentUser() user: { sub: string },
  ): Promise<AccessGrantType> {
    return this.accessControlService.grantAccess(user.sub, {
      granteeId: input.providerId,
      recordIds: [input.recordId],
      accessLevel: AccessLevel.READ,
      expiresAt: input.expiresAt?.toISOString(),
    }) as any;
  }

  @Mutation(() => Boolean)
  async revokeAccess(
    @Args('grantId', { type: () => ID }) grantId: string,
    @CurrentUser() user: { sub: string },
  ): Promise<boolean> {
    await this.accessControlService.revokeAccess(grantId, user.sub);
    return true;
  }
}

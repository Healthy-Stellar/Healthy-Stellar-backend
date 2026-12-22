import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../../auth/entities/user.entity';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { CriticalValuesController } from './critical-values.controller';

describe('CriticalValuesController', () => {
  it('does not allow a patient to acknowledge a critical value', () => {
    const guard = new RolesGuard(new Reflector());
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ user: { role: UserRole.PATIENT } }),
      }),
      getHandler: () => CriticalValuesController.prototype.acknowledge,
      getClass: () => CriticalValuesController,
    } as ExecutionContext;

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });
});

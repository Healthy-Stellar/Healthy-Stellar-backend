import { Reflector } from '@nestjs/core';
import { AuditChainController } from './audit-chain.controller';
import { UserRole } from '../../auth/entities/user.entity';

describe('AuditChainController', () => {
  let controller: AuditChainController;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    controller = new AuditChainController();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should restrict verification endpoint to admin roles', () => {
    const roles = reflector.get<UserRole[]>(
      'roles',
      AuditChainController.prototype.verifyChain,
    );

    expect(roles).toBeDefined();
    expect(roles).toContain(UserRole.ADMIN);
  });
});

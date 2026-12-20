import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Patient } from '../entities/patient.entity';

@Injectable()
export class PatientOwnerGuard implements CanActivate {
  constructor(
    @InjectRepository(Patient)
    private readonly patientRepository: Repository<Patient>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    const address = request.params?.address;

    if (!user) throw new ForbiddenException('User not authenticated');
    if (!address) throw new ForbiddenException('Patient address is required');

    const targetPatient = await this.patientRepository.findOne({
      where: { stellarAddress: address },
    });

    if (!targetPatient) {
      throw new ForbiddenException('You can only update your own profile');
    }

    if (user.role === 'admin' || user.role === 'super_admin') {
      if (targetPatient.tenantId === user.organizationId) {
        return true;
      }
      throw new ForbiddenException('You can only update patients in your organization');
    }

    const callerPatient = await this.patientRepository.findOne({
      where: { userId: user.userId },
    });

    if (callerPatient && callerPatient.id === targetPatient.id) {
      return true;
    }

    throw new ForbiddenException('You can only update your own profile');
  }
}
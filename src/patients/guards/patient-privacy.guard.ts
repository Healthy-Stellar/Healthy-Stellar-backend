import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Patient } from '../entities/patient.entity';
import { PatientsService } from '../patients.service';
import { AccessControlService } from '../../access-control/access-control.service';

@Injectable()
export class PatientPrivacyGuard implements CanActivate {
  constructor(
    private readonly patientsService: PatientsService,
    private readonly accessControlService: AccessControlService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    // Only read route params, never the request body
    const patientIdentifier =
      request?.params?.id ||
      request?.params?.address ||
      request?.params?.patientId;

    if (!patientIdentifier) {
      throw new ForbiddenException('You do not have permission to access this patient');
    }

    let patient: Patient | null = null;
    try {
      patient = await this.patientsService.findById(patientIdentifier);
    } catch (err) {
      patient = null;
    }

    if (!patient) {
      throw new ForbiddenException('You do not have permission to access this patient');
    }

    // Admin / super_admin: scoped to their own tenant
    if (user.role === 'admin' || user.role === 'super_admin') {
      if (patient.tenantId && user.organizationId && patient.tenantId === user.organizationId) {
        return true;
      }
      throw new ForbiddenException('You do not have permission to access this patient');
    }

    // Patient accessing their own record: resolve the caller's patient profile by user.userId
    if (user.role === 'patient' && user.userId) {
      try {
        const callerPatient = await this.patientsService.findByUserId(user.userId);
        if (
          callerPatient &&
          (callerPatient.id === patient.id ||
            (callerPatient.stellarAddress &&
              patient.stellarAddress &&
              callerPatient.stellarAddress === patient.stellarAddress))
        ) {
          return true;
        }
      } catch (err) {
        // Fall through to clinician check / forbidden
      }
    }

    // Clinicians: allow when an active AccessGrant or ProviderPatientRelationship exists
    if (user.userId) {
      try {
        const canAccess = await this.accessControlService.canAccessRecord(
          user.userId,
          patient.id,
          'read',
        );
        if (canAccess) {
          return true;
        }
      } catch (err) {
        // Fall through to forbidden
      }
    }

    throw new ForbiddenException('You do not have permission to access this patient');
  }
}

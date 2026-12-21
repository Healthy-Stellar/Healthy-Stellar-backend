import { User } from '../entities/user.entity';

/**
 * Safe, explicit projection of a User returned by endpoints such as
 * `GET /auth/me`. Never expose secrets (mfaSecret, passwordHash,
 * stellarSecretKey, ...) or sensitive PII through this DTO.
 */
export class UserProfileDto {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
  role?: string;
  isActive?: boolean;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
  createdAt?: Date;
  updatedAt?: Date;

  static fromUser(user: User): UserProfileDto {
    const dto = new UserProfileDto();
    dto.id = user.id;
    dto.email = user.email;
    dto.firstName = user.firstName;
    dto.lastName = user.lastName;
    dto.role = user.role;
    dto.isActive = user.isActive;
    dto.emailVerified = user.emailVerified;
    dto.mfaEnabled = user.mfaEnabled;
    dto.createdAt = user.createdAt;
    dto.updatedAt = user.updatedAt;
    return dto;
  }
}

import {
  Controller,
  Post,
  Delete,
  Body,
  UseGuards,
  Get,
  Req,
  Param,
  BadRequestException,
  NotFoundException,
  Inject,
  Optional,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MAILER_SERVICE } from '../../notifications/services/notifications.service';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { API_BEARER_AUTH_SCHEME } from '../../common/constants/swagger.constants';
import { Request } from 'express';
import { AuthService, AuthResponse } from '../services/auth.service';
import { MfaService } from '../services/mfa.service';
import { SessionManagementService } from '../services/session-management.service';
import { AuthTokenService } from '../services/auth-token.service';
import { RefreshTokenStoreService } from '../services/refresh-token-store.service';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from '../decorators/roles.decorator';
import { JwtPayload } from '../services/auth-token.service';
import { RegisterDto, RegisterStaffDto, LoginDto, ChangePasswordDto, ResetPasswordDto, ResetPasswordConfirmDto } from '../dto/auth.dto';
import { RefreshTokenDto } from '../dto/session.dto';
import { User, UserRole } from '../entities/user.entity';
import { AuthRateLimit } from '../../common/throttler/throttler.decorator';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private authService: AuthService,
    private mfaService: MfaService,
    private sessionManagementService: SessionManagementService,
    private authTokenService: AuthTokenService,
    private refreshTokenStore: RefreshTokenStoreService,
    @Optional() private configService?: ConfigService,
    @Optional() @Inject(MAILER_SERVICE) private mailerService?: any,
  ) {}

  /**
   * Register new user (healthcare staff or patient)
   */
  @Post('register')
  @AuthRateLimit() // 10 requests per minute
  @ApiOperation({ summary: 'Register new user' })
  @ApiResponse({ status: 201, description: 'User registered successfully' })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 409, description: 'Email already registered' })
  async register(@Body() registerDto: RegisterDto, @Req() req: Request): Promise<AuthResponse> {
    return this.authService.register(
      registerDto,
      UserRole.PATIENT,
      this.getIpAddress(req),
      req.get('user-agent'),
    );
  }

  /**
   * Register healthcare staff (admin / super admin only)
   */
  @Post('register/staff')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @AuthRateLimit() // 10 requests per minute
  @ApiOperation({ summary: 'Register healthcare staff with role (admin only)' })
  @ApiResponse({ status: 201, description: 'Staff registered successfully' })
  @ApiResponse({ status: 401, description: 'Not authenticated' })
  @ApiResponse({ status: 403, description: 'Caller may not create this role' })
  async registerStaff(
    @Body() body: RegisterStaffDto,
    @Req() req: Request,
  ): Promise<{ user: AuthResponse['user'] }> {
    return this.authService.registerStaff(body, req.user as JwtPayload, this.getIpAddress(req));
  }

  /**
   * Login user
   */
  @Post('login')
  @AuthRateLimit() // 10 requests per minute
  @ApiOperation({ summary: 'Login user' })
  @ApiResponse({ status: 200, description: 'Login successful' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  async login(@Body() loginDto: LoginDto, @Req() req: Request): Promise<AuthResponse> {
    return this.authService.login(loginDto, this.getIpAddress(req), req.get('user-agent'));
  }

  /**
   * Refresh access token — full rotation with reuse detection
   */
  @Post('refresh')
  @AuthRateLimit()
  @ApiOperation({ summary: 'Refresh access token (rotates refresh token)' })
  @ApiResponse({ status: 200, description: 'New token pair issued' })
  @ApiResponse({ status: 401, description: 'Invalid, expired, or replayed refresh token' })
  async refreshToken(
    @Body() { refreshToken }: RefreshTokenDto,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    // 1. Verify JWT signature and expiry
    const payload = this.authTokenService.verifyRefreshToken(refreshToken);
    if (!payload || payload.type !== 'refresh') {
      throw new BadRequestException('Invalid refresh token');
    }

    // 2. Validate against Redis store — detects reuse attacks, marks old token consumed
    await this.refreshTokenStore.consumeAndValidate(payload.sessionId, refreshToken);

    // 3. Load user
    const user = await this.authService.getUserById(payload.userId);
    if (!user || !user.isActive) {
      throw new BadRequestException('User not found or inactive');
    }

    // 4. Load the session: it must still be active, and its recorded MFA state
    //    (not the account-level user.mfaEnabled flag) carries over to the new
    //    access token.
    const session = await this.sessionManagementService.getRefreshableSession(
      payload.sessionId,
      user.id,
    );

    // 5. Issue new token pair
    const tokens = this.authTokenService.generateTokenPair(
      user,
      session.id,
      session.mfaVerified === true,
    );

    // 6. Persist new refresh token in Redis and update DB session
    await this.refreshTokenStore.store(payload.sessionId, tokens.refreshToken);

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const refreshTokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.sessionManagementService.refreshSession(
      payload.sessionId,
      tokens.accessToken,
      tokens.refreshToken,
      expiresAt,
      refreshTokenExpiresAt,
    );

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    };
  }

  /**
   * Revoke all sessions for the authenticated user and clear Redis tokens
   */
  @Delete('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Revoke all sessions (logout everywhere)' })
  @ApiResponse({ status: 200, description: 'All sessions revoked' })
  async revokeAllSessionsDelete(@Req() req: Request): Promise<{ message: string }> {
    const user = req.user as JwtPayload;
    const sessions = await this.sessionManagementService.getUserSessions(user.userId);
    await Promise.all(
      sessions.map((s) =>
        Promise.all([
          this.sessionManagementService.revokeSession(s.id),
          this.refreshTokenStore.revokeSession(s.id),
        ]),
      ),
    );
    return { message: 'All sessions revoked' };
  }

  /**
   * Request password reset — sends token via email; silent on unknown email (enum protection)
   */
  @Post('forgot-password')
  @AuthRateLimit()
  @ApiOperation({ summary: 'Request a password reset email' })
  @ApiResponse({ status: 200, description: 'Reset email sent if account exists' })
  async forgotPassword(@Body() { email }: ResetPasswordDto): Promise<{ message: string }> {
    const result = await this.authService.forgotPassword(email);
    if (result) {
      const frontendUrl =
        this.configService?.get<string>('FRONTEND_URL') ||
        process.env.FRONTEND_URL ||
        'http://localhost:3000';
      const resetLink = `${frontendUrl.replace(/\/$/, '')}/reset-password?token=${result.token}`;

      if (this.mailerService) {
        try {
          await this.mailerService.sendMail({
            to: email,
            subject: 'Password Reset Request',
            text: `You requested a password reset. Please use the following link to reset your password: ${resetLink}\n\nThis link expires in 15 minutes. If you did not request this, please ignore this email.`,
            html: `<p>You requested a password reset. Please use the following link to reset your password: <a href="${resetLink}">${resetLink}</a></p><p>This link expires in 15 minutes. If you did not request this, please ignore this email.</p>`,
          });
        } catch (error) {
          this.logger.error(`Failed to send password reset email: ${error.message}`);
        }
      }
    }
    return { message: 'If an account with that email exists, a password reset link has been sent.' };
  }

  /**
   * Confirm password reset
   */
  @Post('reset-password/confirm')
  @AuthRateLimit()
  @ApiOperation({ summary: 'Confirm password reset with token' })
  @ApiResponse({ status: 200, description: 'Password reset successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired token' })
  async resetPasswordConfirm(
    @Body() resetPasswordConfirmDto: ResetPasswordConfirmDto,
  ): Promise<{ message: string }> {
    await this.authService.resetPassword(
      resetPasswordConfirmDto.token,
      resetPasswordConfirmDto.newPassword,
    );
    return { message: 'Password reset successfully' };
  }

  /**
   * Change password for authenticated user
   */
  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Change password' })
  @ApiResponse({ status: 200, description: 'Password changed successfully' })
  async changePassword(
    @Body() changePasswordDto: ChangePasswordDto,
    @Req() req: Request,
  ): Promise<{ message: string }> {
    const user = req.user as JwtPayload;
    await this.authService.changePassword(
      user.userId,
      changePasswordDto.currentPassword,
      changePasswordDto.newPassword,
    );
    return { message: 'Password changed successfully' };
  }

  /**
   * Logout current session
   */
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Logout current session' })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  async logout(@Req() req: Request): Promise<{ message: string }> {
    const user = req.user as JwtPayload;
    const sessionId = user?.sessionId;
    await this.authService.logout(
      user.userId,
      sessionId,
      this.getIpAddress(req),
      req.get('user-agent'),
    );
    return { message: 'Logged out successfully' };
  }

  /**
   * Revoke all other sessions (except current)
   */
  @Post('sessions/revoke-all')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Revoke all other sessions except current' })
  @ApiResponse({ status: 200, description: 'Other sessions revoked' })
  async revokeAllSessions(@Req() req: Request): Promise<{ message: string; revokedCount: number }> {
    const user = req.user as JwtPayload;
    const currentSessionId = user?.sessionId;
    const sessions = await this.sessionManagementService.getUserSessions(user.userId);
    const otherSessions = sessions.filter((s) => s.id !== currentSessionId);
    await Promise.all(
      otherSessions.map((s) =>
        Promise.all([
          this.sessionManagementService.revokeSession(s.id),
          this.refreshTokenStore.revokeSession(s.id),
        ]),
      ),
    );
    return { message: 'Other sessions revoked', revokedCount: otherSessions.length };
  }

  /**
   * Get current user profile
   */
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'Current user profile' })
  async getMe(@Req() req: Request): Promise<User> {
    const user = req.user as JwtPayload;
    return this.authService.getUserById(user.userId);
  }

  /**
   * Get active sessions for current user
   */
  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Get active sessions' })
  @ApiResponse({ status: 200, description: 'List of active sessions' })
  async getSessions(@Req() req: Request): Promise<any[]> {
    const user = req.user as JwtPayload;
    return this.sessionManagementService.getUserSessions(user.userId);
  }

  /**
   * Revoke a specific session
   */
  @Delete('sessions/:sessionId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth(API_BEARER_AUTH_SCHEME)
  @ApiOperation({ summary: 'Revoke a specific session' })
  @ApiResponse({ status: 200, description: 'Session revoked' })
  @ApiResponse({ status: 404, description: 'Session not found' })
  async revokeSession(
    @Param('sessionId') sessionId: string,
    @Req() req: Request,
  ): Promise<{ message: string }> {
    const user = req.user as JwtPayload;
    const sessions = await this.sessionManagementService.getUserSessions(user.userId);
    const session = sessions.find((s) => s.id === sessionId);
    if (!session) {
      throw new NotFoundException('Session not found');
    }
    await Promise.all([
      this.sessionManagementService.revokeSession(sessionId),
      this.refreshTokenStore.revokeSession(sessionId),
    ]);
    return { message: 'Session revoked' };
  }

  private getIpAddress(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }
}

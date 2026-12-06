import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { Integration } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import {
  BadBody,
  RefreshToken,
  RefreshTokenRevoked,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  AuthTokenDetails,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { TemporalService } from 'nestjs-temporal-core';

@Injectable()
export class RefreshIntegrationService {
  constructor(
    private _integrationManager: IntegrationManager,
    @Inject(forwardRef(() => IntegrationService))
    private _integrationService: IntegrationService,
    private _temporalService: TemporalService,
    private _integrationRepository: IntegrationRepository
  ) {}
  async refresh(integration: Integration, cause = ''): Promise<false | AuthTokenDetails> {
    const socialProvider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    if (socialProvider.rotatesRefreshToken?.(integration.token)) {
      const result = await this._integrationRepository.refreshRotatingTokens(
        integration,
        async (token) => {
          try {
            return await socialProvider.refreshToken(token);
          } catch (error) {
            if (error instanceof RefreshTokenRevoked) return false;
            throw error;
          }
        }
      );
      if (result.revoked) {
        await this._integrationService.informAboutRefreshError(
          integration.organizationId,
          integration,
          cause
        );
      }
      return result.tokens;
    }

    const refresh = await this.refreshProcess(integration, socialProvider, cause);

    if (!refresh) {
      return false as const;
    }

    await this._integrationService.createOrUpdateIntegration(
      undefined,
      !!socialProvider.oneTimeToken,
      integration.organizationId,
      integration.name,
      integration.picture!,
      'social',
      integration.internalId,
      integration.providerIdentifier,
      refresh.accessToken,
      refresh.refreshToken,
      refresh.expiresIn
    );

    return refresh;
  }

  async runWithRotatingToken<T>(
    integration: Integration,
    run: (channel: Integration) => Promise<T>
  ) {
    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    if (!provider.rotatesRefreshToken?.(integration.token)) return run(integration);

    try {
      return await run(integration);
    } catch (error) {
      if (!(error instanceof RefreshToken)) throw error;
    }

    const tokens = await this.refresh(integration);
    if (!tokens) {
      throw new BadBody(
        integration.providerIdentifier, '{}', '{}',
        'Reconnect the channel before retrying this request'
      );
    }

    try {
      return await run({
        ...integration,
        token: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      });
    } catch (error) {
      if (!(error instanceof RefreshToken)) throw error;
      throw new BadBody(
        integration.providerIdentifier, '{}', '{}',
        'Channel authorization failed after one token refresh'
      );
    }
  }

  public async setBetweenSteps(integration: Integration, cause = '') {
    await this._integrationService.setBetweenRefreshSteps(integration.id);
    await this._integrationService.informAboutRefreshError(
      integration.organizationId,
      integration,
      cause
    );
  }

  public async startRefreshWorkflow(
    orgId: string,
    id: string,
    integration: SocialProvider,
    token: string
  ) {
    if (
      !integration.refreshCron ||
      (integration.rotatesRefreshToken && !integration.rotatesRefreshToken(token))
    ) {
      return false;
    }

    return this._temporalService.client
      .getRawClient()
      ?.workflow.start(`refreshTokenWorkflow`, {
        workflowId: `refresh_${id}`,
        args: [{integrationId: id, organizationId: orgId}],
        taskQueue: 'main',
        workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      });
  }

  private async refreshProcess(
    integration: Integration,
    socialProvider: SocialProvider,
    cause = ''
  ): Promise<AuthTokenDetails | false> {
    const refresh: false | AuthTokenDetails = await socialProvider
      .refreshToken(integration.refreshToken)
      .catch((err) => false);

    if (!refresh || !refresh.accessToken) {
      await this._integrationService.refreshNeeded(
        integration.organizationId,
        integration.id
      );

      await this._integrationService.informAboutRefreshError(
        integration.organizationId,
        integration,
        cause
      );

      await this._integrationService.disconnectChannel(
        integration.organizationId,
        integration
      );

      return false;
    }

    if (
      !socialProvider.reConnect ||
      integration.rootInternalId === integration.internalId
    ) {
      return refresh;
    }

    const reConnect = await socialProvider.reConnect(
      integration.rootInternalId,
      integration.internalId,
      refresh.accessToken
    );

    return {
      ...refresh,
      ...reConnect,
    };
  }
}

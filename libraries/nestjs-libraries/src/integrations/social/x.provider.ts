import { TweetV2, TwitterApi } from 'twitter-api-v2';
import { createHash, createHmac, randomBytes } from 'crypto';
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { lookup } from 'mime-types';
import sharp from 'sharp';
import { readOrFetch } from '@gitroom/helpers/utils/read.or.fetch';
import {
  BadBody,
  RefreshToken,
  RefreshTokenRevoked,
  SocialAbstract,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { Plug } from '@gitroom/helpers/decorators/plug.decorator';
import { Integration } from '@prisma/client';
import { timer } from '@gitroom/helpers/utils/timer';
import { PostPlug } from '@gitroom/helpers/decorators/post.plug';
import dayjs from 'dayjs';
import { uniqBy } from 'lodash';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { stripLinks as removeLinks } from '@gitroom/helpers/utils/strip.links';
import { XDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/x.dto';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';

const oauth2Prefix = 'oauth2:';
const oauth2Scopes = [
  'tweet.read',
  'tweet.write',
  'users.read',
  'media.write',
  'like.read',
  'offline.access',
];

const isXOAuth2Token = (token: string) => token.startsWith(oauth2Prefix);

@Rules(
  `X can have maximum 4 pictures, or maximum one video, it can also be without attachments ${
    process.env.STRIP_LINKS_FROM_X_POSTS
      ? 'do not add links, they will be stripped from the post'
      : ''
  }`
)
export class XProvider extends SocialAbstract implements SocialProvider {
  identifier = 'x';
  name = 'X';
  isBetweenSteps = false;
  scopes = [] as string[];
  refreshCron = true;
  rotatesRefreshToken = isXOAuth2Token;
  stripLinks = () => !!process.env.STRIP_LINKS_FROM_X_POSTS;
  override maxConcurrentJob = 1; // X has strict rate limits (300 posts per 3 hours)
  toolTip =
    'You will be logged in into your current account, if you would like a different account, change it first on X';

  editor = 'normal' as const;
  dto = XDto;

  maxLength(additionalSettings?: any) {
    // Accepts either the parsed additionalSettings array (from validation) or a
    // plain boolean (legacy callers). "Verified" => premium => higher limit.
    const isTwitterPremium = Array.isArray(additionalSettings)
      ? !!additionalSettings.find((p: any) => p?.title === 'Verified')?.value
      : !!additionalSettings;
    return isTwitterPremium ? 4000 : 280;
  }

  override handleErrors(body: string):
    | {
        type: 'refresh-token' | 'bad-body' | 'retry';
        value: string;
      }
    | undefined {
    if (body.includes('You are not permitted to perform this action')) {
      return {
        type: 'bad-body',
        value:
          'There is a problem posting, please edit your post and check character count and media attachments',
      };
    }
    if (body.includes('Service Unavailable')) {
      return {
        type: 'retry',
        value: 'X is currently unavailable, please try again later',
      };
    }
    if (body.includes('maximum of one cashtag')) {
      return {
        type: 'bad-body',
        value: 'There can be maximum of one cashtag ($SYMBOL) per post',
      };
    }
    if (body.includes('maximum of 4 items')) {
      return {
        type: 'bad-body',
        value: 'There must be a maximum of 4 items per post',
      };
    }
    if (body.includes('Unsupported Authentication')) {
      return {
        type: 'refresh-token',
        value: 'X authentication has expired, please reconnect your account',
      };
    }

    if (body.includes('You are not allowed to create a Tweet')) {
      return {
        type: 'bad-body',
        value: 'You are not allowed to create a post with duplicate content',
      }
    }

    if (body.includes('usage-capped')) {
      return {
        type: 'bad-body',
        value: 'Posting failed - capped reached. Please try again later',
      };
    }

    if (body.includes('user-suspended')) {
      return {
        type: 'bad-body',
        value:
          'Your X account has been suspended, please reconnect with another account',
      };
    }
    if (body.includes('duplicate-rules')) {
      return {
        type: 'bad-body',
        value:
          'You have already posted this post, please wait before posting again',
      };
    }
    if (body.includes('Your account is not permitted to access this feature')) {
      return {
        type: 'bad-body',
        value:
          'X blocked your request',
      };
    }
    if (body.includes('The Tweet contains an invalid URL.')) {
      return {
        type: 'bad-body',
        value: 'The Tweet contains a URL that is not allowed on X',
      };
    }
    if (
      body.includes(
        'This user is not allowed to post a video longer than 2 minutes'
      )
    ) {
      return {
        type: 'bad-body',
        value:
          'The video you are trying to post is longer than 2 minutes, which is not allowed for this account',
      };
    }
    return undefined;
  }

  @Plug({
    identifier: 'x-autoRepostPost',
    title: 'Auto Repost Posts',
    disabled: !!process.env.DISABLE_X_ANALYTICS,
    description:
      'When a post reached a certain number of likes, repost it to increase engagement (1 week old posts)',
    runEveryMilliseconds: 21600000,
    totalRuns: 3,
    fields: [
      {
        name: 'likesAmount',
        type: 'number',
        placeholder: 'Amount of likes',
        description: 'The amount of likes to trigger the repost',
        validation: /^\d+$/,
      },
    ],
  })
  async autoRepostPost(
    integration: Integration,
    id: string,
    fields: { likesAmount: string }
  ) {
    return this.runPlug(integration.token, async (client) => {
      if (
        (await client.v2.tweetLikedBy(id)).meta.result_count >=
        +fields.likesAmount
      ) {
        await timer(2000);
        await client.v2.retweet(integration.internalId, id);
        return true;
      }

      return false;
    });
  }

  @PostPlug({
    identifier: 'x-repost-post-users',
    title: 'Add Re-posters',
    description: 'Add accounts to repost your post',
    pickIntegration: ['x'],
    fields: [],
  })
  async repostPostUsers(
    integration: Integration,
    originalIntegration: Integration,
    postId: string,
    information: any
  ) {
    if (isXOAuth2Token(integration.token)) {
      await this.runPlug(integration.token, (client) =>
        client.v2.retweet(integration.internalId, postId)
      );
      return;
    }

    const client = this.getClient(integration.token);

    const {
      data: { id },
    } = await client.v2.me();

    try {
      await client.v2.retweet(id, postId);
    } catch (err) {
      /** nothing **/
    }
  }

  @Plug({
    identifier: 'x-autoPlugPost',
    title: 'Auto plug post',
    disabled: !!process.env.DISABLE_X_ANALYTICS,
    description:
      'When a post reached a certain number of likes, add another post to it so you followers get a notification about your promotion',
    runEveryMilliseconds: 21600000,
    totalRuns: 3,
    fields: [
      {
        name: 'likesAmount',
        type: 'number',
        placeholder: 'Amount of likes',
        description: 'The amount of likes to trigger the repost',
        validation: /^\d+$/,
      },
      {
        name: 'post',
        type: 'richtext',
        placeholder: 'Post to plug',
        description: 'Message content to plug',
        validation: /^[\s\S]{3,}$/g,
      },
    ],
  })
  async autoPlugPost(
    integration: Integration,
    id: string,
    fields: { likesAmount: string; post: string }
  ) {
    return this.runPlug(integration.token, async (client) => {
      if (
        (await client.v2.tweetLikedBy(id)).meta.result_count >=
        +fields.likesAmount
      ) {
        await timer(2000);

        const plugText = stripHtmlValidation('normal', fields.post, true);
        await client.v2.tweet({
          text: this.stripLinks() ? removeLinks(plugText) : plugText,
          reply: { in_reply_to_tweet_id: id },
        });
        return true;
      }

      return false;
    });
  }

  private async runPlug<T>(
    token: string,
    run: (client: TwitterApi) => Promise<T>
  ) {
    try {
      return await run(this.getClient(token));
    } catch (error) {
      if (!isXOAuth2Token(token)) throw error;
      this.throwIfOAuth2Unauthorized(token, error);
      throw new BadBody(this.identifier, '{}', '{}', 'X could not run this post automation');
    }
  }

  private get redirectUri() {
    const origin = process.env.X_URL || process.env.FRONTEND_URL || '';
    return `${origin.replace(/\/$/, '')}/integrations/social/x`;
  }

  private async exchangeOAuth2(params: Record<string, string>) {
    const { X_CLIENT_ID, X_CLIENT_SECRET } = process.env;
    if (!X_CLIENT_ID || !X_CLIENT_SECRET) {
      throw new Error('Configure X_CLIENT_ID and X_CLIENT_SECRET to connect X with OAuth 2.0');
    }

    const authorization = Buffer.from(`${X_CLIENT_ID}:${X_CLIENT_SECRET}`).toString('base64');
    const response = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authorization}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(8000),
    }).catch(() => {
      throw new Error('X did not respond to the OAuth token request');
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (
        params.grant_type === 'refresh_token' &&
        response.status === 400 &&
        result?.error === 'invalid_grant'
      ) {
        throw new RefreshTokenRevoked('X revoked or expired this channel’s refresh token');
      }
      throw new Error(`X rejected the OAuth token request (HTTP ${response.status})`);
    }

    const { access_token, refresh_token, expires_in, scope } = result || {};
    if (
      typeof access_token !== 'string' ||
      !access_token ||
      typeof refresh_token !== 'string' ||
      !refresh_token ||
      !Number.isFinite(expires_in) ||
      expires_in <= 0
    ) {
      throw new Error('X did not return usable access and refresh tokens');
    }

    if (params.grant_type === 'authorization_code' && typeof scope === 'string') {
      this.checkScopes(oauth2Scopes, scope);
    }

    return {
      accessToken: oauth2Prefix + access_token,
      refreshToken: refresh_token,
      expiresIn: expires_in,
    };
  }

  async refreshToken(refreshToken?: string): Promise<AuthTokenDetails> {
    const tokens = refreshToken
      ? await this.exchangeOAuth2({ grant_type: 'refresh_token', refresh_token: refreshToken })
      : { accessToken: '', refreshToken: '', expiresIn: 0 };

    return {
      id: '',
      name: '',
      ...tokens,
      picture: '',
      username: '',
    };
  }

  async generateAuthUrl() {
    const { X_CLIENT_ID, X_CLIENT_SECRET, X_API_KEY, X_API_SECRET } = process.env;
    if (X_CLIENT_ID || X_CLIENT_SECRET) {
      if (!X_CLIENT_ID || !X_CLIENT_SECRET) {
        throw new Error('Configure both X_CLIENT_ID and X_CLIENT_SECRET');
      }
      const state = randomBytes(32).toString('base64url');
      const codeVerifier = randomBytes(32).toString('base64url');
      const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: X_CLIENT_ID,
        redirect_uri: this.redirectUri,
        scope: oauth2Scopes.join(' '),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return { url: `https://x.com/i/oauth2/authorize?${params}`, codeVerifier, state };
    }

    if (!X_API_KEY || !X_API_SECRET) {
      throw new Error('Configure X_CLIENT_ID and X_CLIENT_SECRET to connect X with OAuth 2.0');
    }
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
    });
    const { url, oauth_token, oauth_token_secret } =
      await client.generateAuthLink(
        this.redirectUri,
        {
          authAccessType: 'write',
          linkMode: 'authenticate',
          forceLogin: false,
        }
      );
    return {
      url,
      codeVerifier: oauth_token + ':' + oauth_token_secret,
      state: oauth_token,
    };
  }

  async authenticate(params: { code: string; codeVerifier: string }) {
    const { code, codeVerifier } = params;
    if (!codeVerifier.includes(':')) {
      const tokens = await this.exchangeOAuth2({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: this.redirectUri,
      });
      return this.accountDetails(this.getClient(tokens.accessToken), tokens).catch(() => {
        throw new Error('X did not return the authorized account');
      });
    }

    const [oauth_token, oauth_token_secret] = codeVerifier.split(':');

    const startingClient = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: oauth_token,
      accessSecret: oauth_token_secret,
    });

    const { accessToken, client, accessSecret } = await startingClient.login(
      code
    );

    return this.accountDetails(client, {
      accessToken: accessToken + ':' + accessSecret,
      refreshToken: '',
      expiresIn: 999999999,
    });
  }

  private async accountDetails(
    client: TwitterApi,
    tokens: Pick<AuthTokenDetails, 'accessToken' | 'refreshToken' | 'expiresIn'>
  ) {
    const {
      data: { username, verified, profile_image_url, name, id },
    } = await client.v2.me({
      'user.fields': [
        'username',
        'verified',
        'verified_type',
        'profile_image_url',
        'name',
      ],
    });

    return {
      id: String(id),
      ...tokens,
      name,
      picture: profile_image_url || '',
      username,
      additionalSettings: [
        {
          title: 'Verified',
          description: 'Is this a verified user? (Premium)',
          type: 'checkbox' as const,
          value: verified,
        },
      ],
    };
  }

  private getClient(accessToken: string) {
    if (isXOAuth2Token(accessToken)) {
      return new TwitterApi(accessToken.slice(oauth2Prefix.length));
    }

    const [accessTokenSplit, accessSecretSplit] = accessToken.split(':');
    return new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });
  }

  private postAuthorization(url: string, token: string) {
    if (isXOAuth2Token(token)) {
      return `Bearer ${token.slice(oauth2Prefix.length)}`;
    }
    const [accessToken, accessSecret] = token.split(':');
    return this.signOAuth1('POST', url, accessToken, accessSecret);
  }

  private throwIfOAuth2Unauthorized(token: string, error: unknown) {
    if (
      isXOAuth2Token(token) &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 401
    ) {
      throw new RefreshToken(this.identifier, '{}', '{}', 'X rejected the channel access token');
    }
  }

  private signOAuth1(
    method: string,
    url: string,
    accessToken: string,
    accessSecret: string
  ): string {
    const pct = (s: string) =>
      encodeURIComponent(s)
        .replace(/!/g, '%21')
        .replace(/\*/g, '%2A')
        .replace(/'/g, '%27')
        .replace(/\(/g, '%28')
        .replace(/\)/g, '%29');

    const params: Record<string, string> = {
      oauth_consumer_key: process.env.X_API_KEY!,
      oauth_nonce: randomBytes(16).toString('hex'),
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: String(Math.floor(Date.now() / 1000)),
      oauth_token: accessToken,
      oauth_version: '1.0',
    };

    const paramString = Object.keys(params)
      .sort()
      .map((k) => `${pct(k)}=${pct(params[k])}`)
      .join('&');

    const baseString = [
      method.toUpperCase(),
      pct(url.split('?')[0]),
      pct(paramString),
    ].join('&');

    const signingKey = `${pct(process.env.X_API_SECRET!)}&${pct(accessSecret)}`;
    params.oauth_signature = createHmac('sha1', signingKey)
      .update(baseString)
      .digest('base64');

    return (
      'OAuth ' +
      Object.keys(params)
        .sort()
        .map((k) => `${pct(k)}="${pct(params[k])}"`)
        .join(', ')
    );
  }

  private async uploadMedia(
    client: TwitterApi,
    postDetails: PostDetails<any>[],
    accessToken: string
  ) {
    return (
      await Promise.all(
        postDetails.flatMap((p) =>
          p?.media?.flatMap(async (m) => {
            const upload = async () => {
              const mediaType = lookup(m.path) || '';
              const video = hasExtension(m.path, 'mp4');
              const animated = hasExtension(m.path, 'gif') || mediaType === 'image/gif';
              const oauth2 = isXOAuth2Token(accessToken);
              const source = await readOrFetch(m.path);
              let data: Buffer;
              if (video) {
                data = Buffer.from(source);
              } else {
                const image = sharp(source, { animated }).resize({ width: 1000 });
                data = await (oauth2 && !animated ? image.jpeg() : image.gif()).toBuffer();
              }
              const options = { media_type: mediaType as any };
              if (!oauth2) return client.v2.uploadMedia(data, options);

              return client.v2.uploadMedia(data, {
                media_type: video ? 'video/mp4' : animated ? 'image/gif' : 'image/jpeg',
                media_category: video ? 'tweet_video' : animated ? 'tweet_gif' : 'tweet_image',
              });
            };

            if (!isXOAuth2Token(accessToken)) {
              return { id: await this.runInConcurrent(upload, true), postId: p.id };
            }

            try {
              return { id: await upload(), postId: p.id };
            } catch (error) {
              this.throwIfOAuth2Unauthorized(accessToken, error);
              throw new BadBody(this.identifier, '{}', '{}', 'X could not upload the attached media');
            }
          })
        )
      )
    ).reduce((acc, val) => {
      if (!val?.id) {
        return acc;
      }

      acc[val.postId] = acc[val.postId] || [];
      acc[val.postId].push(val.id);

      return acc;
    }, {} as Record<string, string[]>);
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<{
      active_thread_finisher: boolean;
      thread_finisher: string;
      community?: string;
      who_can_reply_post:
        | 'everyone'
        | 'following'
        | 'mentionedUsers'
        | 'subscribers'
        | 'verified';
      made_with_ai?: boolean;
      paid_partnership?: boolean;
    }>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const client = this.getClient(accessToken);

    const [firstPost] = postDetails;

    // upload media for the first post
    const uploadAll = await this.uploadMedia(client, [firstPost], accessToken);

    const media_ids = (uploadAll[firstPost.id] || []).filter((f) => f);

    const tweetUrl = 'https://api.x.com/2/tweets';
    const tweetBody = {
      ...(!firstPost?.settings?.who_can_reply_post ||
      firstPost?.settings?.who_can_reply_post === 'everyone'
        ? {}
        : {
            reply_settings: firstPost?.settings?.who_can_reply_post,
          }),
      ...(firstPost?.settings?.community
        ? {
            share_with_followers: true,
            community_id:
              firstPost?.settings?.community?.split('/').pop() || '',
          }
        : {}),
      text: this.stripLinks()
        ? removeLinks(firstPost.message)
        : firstPost.message,
      ...(media_ids.length ? { media: { media_ids } } : {}),
      made_with_ai: this.assetBoolean(firstPost?.settings?.made_with_ai),
      paid_partnership: this.assetBoolean(firstPost?.settings?.paid_partnership),
    };

    const tweetResponse = await this.fetch(tweetUrl, {
      method: 'POST',
      headers: {
        Authorization: this.postAuthorization(tweetUrl, accessToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(tweetBody),
    });
    const { data } = (await tweetResponse.json()) as {
      data: { id: string };
    };

    return [
      {
        postId: data.id,
        id: firstPost.id,
        releaseURL: `https://twitter.com/${integration.profile}/status/${data.id}`,
        status: 'posted',
      },
    ];
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails<{
      active_thread_finisher: boolean;
      thread_finisher: string;
      made_with_ai?: boolean;
      paid_partnership?: boolean;
    }>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const client = this.getClient(accessToken);
    const [commentPost] = postDetails;

    // upload media for the comment
    const uploadAll = await this.uploadMedia(client, [commentPost], accessToken);

    const media_ids = (uploadAll[commentPost.id] || []).filter((f) => f);

    const replyToId = lastCommentId || postId;

    const tweetUrl = 'https://api.x.com/2/tweets';
    const tweetBody = {
      text: this.stripLinks()
        ? removeLinks(commentPost.message)
        : commentPost.message,
      ...(media_ids.length ? { media: { media_ids } } : {}),
      reply: { in_reply_to_tweet_id: replyToId },
      made_with_ai: this.assetBoolean(commentPost?.settings?.made_with_ai),
      paid_partnership: this.assetBoolean(
        commentPost?.settings?.paid_partnership
      ),
    };

    const tweetResponse = await this.fetch(tweetUrl, {
      method: 'POST',
      headers: {
        Authorization: this.postAuthorization(tweetUrl, accessToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(tweetBody),
    });
    const { data } = (await tweetResponse.json()) as {
      data: { id: string };
    };

    return [
      {
        postId: data.id,
        id: commentPost.id,
        releaseURL: `https://twitter.com/${integration.profile}/status/${data.id}`,
        status: 'posted',
      },
    ];
  }

  private loadAllTweets = async (
    client: TwitterApi,
    id: string,
    until: string,
    since: string,
    token = ''
  ): Promise<TweetV2[]> => {
    const tweets = await client.v2.userTimeline(id, {
      'tweet.fields': ['id'],
      'user.fields': [],
      'poll.fields': [],
      'place.fields': [],
      'media.fields': [],
      exclude: ['replies', 'retweets'],
      start_time: since,
      end_time: until,
      max_results: 100,
      ...(token ? { pagination_token: token } : {}),
    });

    return [
      ...tweets.data.data,
      ...(tweets.data.data.length === 100
        ? await this.loadAllTweets(
            client,
            id,
            until,
            since,
            tweets.meta.next_token
          )
        : []),
    ];
  };

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    if (process.env.DISABLE_X_ANALYTICS) {
      return [];
    }

    const until = dayjs().endOf('day');
    const since = dayjs().subtract(date > 100 ? 100 : date, 'day');

    const client = this.getClient(accessToken);

    try {
      const tweets = uniqBy(
        await this.loadAllTweets(
          client,
          id,
          until.format('YYYY-MM-DDTHH:mm:ssZ'),
          since.format('YYYY-MM-DDTHH:mm:ssZ')
        ),
        (p) => p.id
      );

      if (tweets.length === 0) {
        return [];
      }

      const data = await client.v2.tweets(
        tweets.map((p) => p.id),
        {
          'tweet.fields': ['public_metrics'],
        }
      );

      const metrics = data.data.reduce(
        (all, current) => {
          all.impression_count =
            (all.impression_count || 0) +
            +current.public_metrics.impression_count;
          all.bookmark_count =
            (all.bookmark_count || 0) + +current.public_metrics.bookmark_count;
          all.like_count =
            (all.like_count || 0) + +current.public_metrics.like_count;
          all.quote_count =
            (all.quote_count || 0) + +current.public_metrics.quote_count;
          all.reply_count =
            (all.reply_count || 0) + +current.public_metrics.reply_count;
          all.retweet_count =
            (all.retweet_count || 0) + +current.public_metrics.retweet_count;

          return all;
        },
        {
          impression_count: 0,
          bookmark_count: 0,
          like_count: 0,
          quote_count: 0,
          reply_count: 0,
          retweet_count: 0,
        }
      );

      return Object.entries(metrics).map(([key, value]) => ({
        label: key.replace('_count', '').replace('_', ' ').toUpperCase(),
        percentageChange: 5,
        data: [
          {
            total: String(0),
            date: since.format('YYYY-MM-DD'),
          },
          {
            total: String(value),
            date: until.format('YYYY-MM-DD'),
          },
        ],
      }));
    } catch (err) {
      this.throwIfOAuth2Unauthorized(accessToken, err);
      if (!isXOAuth2Token(accessToken)) console.log(err);
    }
    return [];
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    date: number
  ): Promise<AnalyticsData[]> {
    if (process.env.DISABLE_X_ANALYTICS) {
      return [];
    }

    const today = dayjs().format('YYYY-MM-DD');

    const client = this.getClient(accessToken);

    try {
      // Fetch the specific tweet with public metrics
      const tweet = await client.v2.singleTweet(postId, {
        'tweet.fields': ['public_metrics', 'created_at'],
      });

      if (!tweet?.data?.public_metrics) {
        return [];
      }

      const metrics = tweet.data.public_metrics;

      const result: AnalyticsData[] = [];

      if (metrics.impression_count !== undefined) {
        result.push({
          label: 'Impressions',
          percentageChange: 0,
          data: [{ total: String(metrics.impression_count), date: today }],
        });
      }

      if (metrics.like_count !== undefined) {
        result.push({
          label: 'Likes',
          percentageChange: 0,
          data: [{ total: String(metrics.like_count), date: today }],
        });
      }

      if (metrics.retweet_count !== undefined) {
        result.push({
          label: 'Retweets',
          percentageChange: 0,
          data: [{ total: String(metrics.retweet_count), date: today }],
        });
      }

      if (metrics.reply_count !== undefined) {
        result.push({
          label: 'Replies',
          percentageChange: 0,
          data: [{ total: String(metrics.reply_count), date: today }],
        });
      }

      if (metrics.quote_count !== undefined) {
        result.push({
          label: 'Quotes',
          percentageChange: 0,
          data: [{ total: String(metrics.quote_count), date: today }],
        });
      }

      if (metrics.bookmark_count !== undefined) {
        result.push({
          label: 'Bookmarks',
          percentageChange: 0,
          data: [{ total: String(metrics.bookmark_count), date: today }],
        });
      }

      return result;
    } catch (err) {
      this.throwIfOAuth2Unauthorized(accessToken, err);
      if (!isXOAuth2Token(accessToken)) console.log('Error fetching X post analytics:', err);
    }

    return [];
  }

  override async mention(token: string, d: { query: string }) {
    const client = this.getClient(token);

    try {
      const data = await client.v2.userByUsername(d.query, {
        'user.fields': ['username', 'name', 'profile_image_url'],
      });

      if (!data?.data?.username) {
        return [];
      }

      return [
        {
          id: data.data.username,
          image: data.data.profile_image_url,
          label: data.data.name,
        },
      ];
    } catch (err) {
      this.throwIfOAuth2Unauthorized(token, err);
      if (!isXOAuth2Token(token)) console.log(err);
    }
    return [];
  }

  mentionFormat(idOrHandle: string, name: string) {
    return `@${idOrHandle}`;
  }
}

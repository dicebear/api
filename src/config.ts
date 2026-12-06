import { Config, ImageFormatConfig, ImageFormat } from './types.js';

const SIGNING_SECRET_MIN_LENGTH = 32;

function readSigningSecrets(): string[] {
  const secrets = (process.env.SIGNING_SECRETS ?? '')
    .split(',')
    .map((secret) => secret.trim())
    .filter(Boolean);

  // One signed URL is enough to try out secrets offline, so a short one
  // protects nothing. Refuse to start instead of running with it.
  if (secrets.some((secret) => secret.length < SIGNING_SECRET_MIN_LENGTH)) {
    throw new Error(
      `Every secret in SIGNING_SECRETS needs at least ${SIGNING_SECRET_MIN_LENGTH} characters. Generate one with "openssl rand -hex 32".`,
    );
  }

  return secrets;
}

function readMcpConfig(): Config['mcp'] {
  const enabled = Boolean(Number(process.env.MCP ?? 0));

  // PUBLIC_URL is a common name in other setups, so read it only for MCP.
  if (!enabled) {
    return { enabled };
  }

  const publicUrl =
    process.env.PUBLIC_URL?.trim().replace(/\/+$/, '') || undefined;

  // The links the MCP tools hand out carry no signature, so a signing API
  // would answer every one of them with a 403.
  if (readSigningSecrets().length > 0) {
    throw new Error(
      'MCP cannot run next to SIGNING_SECRETS: the avatar links it returns are not signed.',
    );
  }

  // The tools append the avatar path to this string, so a query, a fragment
  // or credentials would end up in the wrong place of every link.
  const url =
    publicUrl !== undefined && URL.canParse(publicUrl)
      ? new URL(publicUrl)
      : undefined;

  if (
    publicUrl !== undefined &&
    !(
      url &&
      /^https?:$/.test(url.protocol) &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    )
  ) {
    throw new Error(
      `PUBLIC_URL must be an absolute URL without query, fragment or credentials, such as "https://api.example.com", got "${publicUrl}".`,
    );
  }

  return { enabled, publicUrl };
}

function createImageFormatConfig(envPrefix: string): ImageFormatConfig {
  return {
    enabled: Boolean(Number(process.env[envPrefix] ?? 1)),
    size: {
      min: Number(process.env[`${envPrefix}_SIZE_MIN`] ?? 1),
      max: Number(process.env[`${envPrefix}_SIZE_MAX`] ?? 256),
      default: Number(process.env[`${envPrefix}_SIZE_DEFAULT`] ?? 128),
    },
    exif: Boolean(Number(process.env[`${envPrefix}_EXIF`] ?? 1)),
  };
}

export const config: Config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  logger: Boolean(Number(process.env.LOGGER ?? 0)),
  workers: Number(process.env.WORKERS ?? 1),
  png: createImageFormatConfig('PNG'),
  jpeg: createImageFormatConfig('JPEG'),
  webp: createImageFormatConfig('WEBP'),
  avif: createImageFormatConfig('AVIF'),
  json: {
    enabled: Boolean(Number(process.env.JSON ?? 1)),
  },
  definition: {
    enabled: Boolean(Number(process.env.DEFINITION ?? 0)),
  },
  options: {
    enabled: Boolean(Number(process.env.OPTIONS ?? 0)),
  },
  initialsFilter: {
    enabled: Boolean(Number(process.env.INITIALS_FILTER ?? 1)),
  },
  mcp: readMcpConfig(),
  versions: process.env.VERSIONS?.split(',').map(Number) ?? [10, 11],
  cacheControl: {
    avatar: Number(process.env.CACHE_CONTROL_AVATARS ?? 60 * 60 * 24 * 365),
    styles: Number(process.env.CACHE_CONTROL_STYLES ?? 60 * 60),
  },
  excludedOptions: (
    process.env.EXCLUDED_OPTIONS ??
    'idRandomization,fontFamily,fontWeight,title'
  )
    .split(',')
    .filter(Boolean),
  signing: {
    secrets: readSigningSecrets(),
  },
  queryString: {
    arrayLimitMin: Number(process.env.QUERY_STRING_ARRAY_LIMIT_MIN ?? 20),
    parameterLimitMin: Number(
      process.env.QUERY_STRING_PARAMETER_LIMIT_MIN ?? 100,
    ),
  },
};

export const IMAGE_FORMATS: Record<
  string,
  { configKey: ImageFormat; contentType: string }
> = {
  png: { configKey: 'png', contentType: 'image/png' },
  jpg: { configKey: 'jpeg', contentType: 'image/jpeg' },
  jpeg: { configKey: 'jpeg', contentType: 'image/jpeg' },
  webp: { configKey: 'webp', contentType: 'image/webp' },
  avif: { configKey: 'avif', contentType: 'image/avif' },
};

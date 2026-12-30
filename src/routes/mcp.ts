import type {
  FastifyError,
  FastifyInstance,
  FastifyPluginCallback,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import {
  createMcpHandler,
  McpServer,
  type CallToolResult,
  type ToolAnnotations,
} from '@modelcontextprotocol/server';
import * as z from 'zod';
import { OptionsDescriptor } from '@dicebear/core';
import type { StyleEntry } from '../types.js';
import { config, IMAGE_FORMATS } from '../config.js';
import { AVATAR_FORMATS } from './style.js';
import {
  serializeAvatarOptions,
  type OptionValue,
} from '../utils/avatar-options.js';

const SITE = 'https://www.dicebear.com';

/** Only the hosted API has terms of use. */
const HOSTED_API_HOST = 'api.dicebear.com';

/** Every tool only reads, from this API alone. */
function readOnly(title: string): ToolAnnotations {
  return {
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
}

type StyleSummary = {
  name: string;
  creator?: string;
  basedOn?: string;
  license: { name?: string; url?: string };
  attributionRequired: boolean;
  credit?: string;
  animated: boolean;
  docs: string;
};

type McpStyle = {
  entry: StyleEntry;
  summary: StyleSummary;
  descriptor: ReturnType<OptionsDescriptor['toJSON']>;
};

/**
 * Same wording as the licenses page of the website: own work needs no
 * credit, CC0 waives it, everything else names the work and its creator.
 */
function describeStyle(name: string, entry: StyleEntry): StyleSummary {
  const meta = entry.style.meta();
  const creator = meta.creator().name();
  const homepage = meta.creator().url();
  const basedOn = meta.source().name();
  const source = meta.source().url();
  const license = { name: meta.license().name(), url: meta.license().url() };
  // Some license names end in a period, the credit adds its own.
  const licenseName = license.name?.replace(/\.+$/, '');
  const ownWork = creator === 'DiceBear';
  const publicDomain = license.name?.includes('CC0') ?? false;

  let credit: string | undefined;

  if (!ownWork && !publicDomain) {
    credit = `${basedOn ? `"${basedOn}"` : 'Original work'}${source ? ` (${source})` : ''} by ${creator}${homepage ? ` (${homepage})` : ''}, licensed under ${licenseName}${license.url ? ` (${license.url})` : ''}`;
  }

  return {
    name,
    creator,
    basedOn,
    license,
    attributionRequired: credit !== undefined,
    credit,
    animated: entry.style.hasAnimations(),
    docs: `${SITE}/styles/${name}/`,
  };
}

function result(data: Record<string, unknown>): CallToolResult {
  return {
    // Compact, as an agent reads the text and pays for every token of it.
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function failure(...messages: string[]): CallToolResult {
  return {
    content: [{ type: 'text', text: messages.join('\n') }],
    isError: true,
  };
}

/**
 * Hands an MCP request from Fastify to the web standard handler. The signal
 * aborts when the client goes away, so the handler can stop its work.
 */
function toWebRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  url: URL,
): Request {
  const abort = new AbortController();

  reply.raw.on('close', () => abort.abort());

  const headers = new Headers();

  for (const [name, value] of Object.entries(request.headers)) {
    // The body is handed over parsed, so its framing headers no longer apply.
    if (
      value === undefined ||
      name === 'content-length' ||
      name === 'transfer-encoding'
    ) {
      continue;
    }

    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }

  return new Request(url, {
    method: request.method,
    headers,
    signal: abort.signal,
  });
}

type Options = {
  version: number;
  styles: Map<string, StyleEntry>;
};

/**
 * A stateless MCP endpoint over the newest version line. Every tool reads,
 * none writes: agents look up styles and options and get avatar links that
 * point back at this API.
 */
export const mcpRoutes: FastifyPluginCallback<Options> = (
  app: FastifyInstance,
  { version, styles },
  done,
) => {
  const prefix = `/${version}.x`;
  // Image formats only: `jpeg` repeats `jpg`, and `json` is no image.
  const formats = AVATAR_FORMATS.filter(
    (format) => format !== 'jpeg' && format !== 'json',
  );
  const catalog = new Map<string, McpStyle>();

  for (const [name, entry] of [...styles].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const descriptor = new OptionsDescriptor(entry.style).toJSON();

    for (const key of config.excludedOptions) {
      delete descriptor[key];
    }

    // The tools take the seed as an argument of its own.
    delete descriptor.seed;

    catalog.set(name, {
      entry,
      summary: describeStyle(name, entry),
      descriptor,
    });
  }

  const styleNames = [...catalog.keys()];

  function findStyle(name: string): McpStyle | CallToolResult {
    return (
      catalog.get(name) ??
      failure(
        `Unknown style "${name}". Call list_styles for the style names, such as ${styleNames.slice(0, 5).join(', ')}.`,
      )
    );
  }

  /**
   * Asks the avatar route itself, so a link passes the same checks as a
   * request from a browser. Returns the SVG or the message of the route.
   */
  async function render(
    path: string,
  ): Promise<{ ok: true; svg: string } | { ok: false; message: string }> {
    const response = await app.inject({ method: 'GET', url: path });

    if (response.statusCode === 200) {
      return { ok: true, svg: response.body };
    }

    let message = response.body;

    try {
      message = JSON.parse(response.body).message ?? message;
    } catch {
      // Not JSON, keep the body.
    }

    return { ok: false, message };
  }

  /** The avatar route clamps raster sizes to the bounds of the format. */
  function sizeNote(
    format: string,
    options: Record<string, OptionValue> | undefined,
  ): string | undefined {
    const formatMeta = IMAGE_FORMATS[format];
    const size = Number(options?.size);

    if (!formatMeta || options?.size === undefined || !Number.isFinite(size)) {
      return undefined;
    }

    const { min, max } = config[formatMeta.configKey].size;

    if (size >= min && size <= max) {
      return undefined;
    }

    return `${format.toUpperCase()} avatars on this API are ${min} to ${max} px, so this one comes in ${Math.min(Math.max(size, min), max)} px. SVG scales to any size.`;
  }

  function usageNotes(baseUrl: string, summary: StyleSummary): string[] {
    const notes: string[] = [];

    if (new URL(baseUrl).host === HOSTED_API_HOST) {
      notes.push(
        `The hosted API at ${HOSTED_API_HOST} is free for private and commercial projects within fair use, see ${SITE}/terms/ for the terms. For a lot of traffic or guaranteed availability, use a DiceBear library or self-host the API (Docker image dicebear/api), both free: ${SITE}/start/pick-your-integration/`,
      );
    }

    if (summary.attributionRequired && summary.credit) {
      notes.push(
        `Credit this style where the avatars are shown: ${summary.credit}.`,
      );
    }

    return notes;
  }

  const styleArgument = z
    .string()
    .describe('Style name from list_styles, for example "lorelei".');
  const seedArgument = z
    .string()
    .max(1024)
    .describe(
      'Any text, such as a user name or ID. The same seed and options always give the same avatar.',
    );
  const optionsArgument = z
    .record(
      z.string(),
      z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.array(z.union([z.string(), z.number()])),
        z.record(z.string(), z.number()),
      ]),
    )
    .optional()
    .describe(
      'Style options from get_style_options, for example {"backgroundColor": ["b6e3f4", "c0aede"], "eyesVariant": ["variant01"], "flip": "horizontal", "size": 64}. Lists are arrays, weighted enums take an object of value to weight, colors are hex.',
    );

  const factory = ({ requestInfo }: { requestInfo?: Request }) => {
    const baseUrl =
      config.mcp.publicUrl ??
      (requestInfo ? new URL(requestInfo.url).origin : '');
    const styleUrl = (name: string) => `${baseUrl}${prefix}/${name}`;

    const server = new McpServer(
      { name: 'dicebear', title: 'DiceBear', version: `${version}.x` },
      {
        instructions: `DiceBear draws deterministic avatars: the same style, seed and options always give the same image. Call list_styles to pick a style, get_style_options to see what it can change, then build_avatar_url for a link to embed or render_avatar for the SVG markup. Links point at the ${version}.x line of the DiceBear HTTP API.`,
      },
    );

    server.registerTool(
      'list_styles',
      {
        title: 'List avatar styles',
        description:
          'Lists the DiceBear avatar styles with creator, license, whether credit is required, whether the style is animated and a preview link. Start here to pick a style, then call get_style_options for what it can change. With credits, it adds the credit line and license link of each style.',
        inputSchema: z.object({
          query: z
            .string()
            .max(100)
            .optional()
            .describe(
              'Only styles whose name, creator or source work contains this text, for example "pixel" or "pablo".',
            ),
          credits: z
            .boolean()
            .default(false)
            .describe(
              'Add the credit line and license link of each style, for a credits page or a license review.',
            ),
        }),
        annotations: readOnly('List avatar styles'),
      },
      async ({ query, credits }) => {
        const needle = query?.trim().toLowerCase();
        const list = [...catalog.values()]
          .map(({ summary }) => summary)
          .filter(
            (summary) =>
              !needle ||
              [summary.name, summary.creator, summary.basedOn].some((text) =>
                text?.toLowerCase().includes(needle),
              ),
          )
          // An overview by default. The credit line and license link come on
          // request, with the options of a style and with every avatar link.
          .map((summary) => ({
            name: summary.name,
            creator: summary.creator,
            basedOn: summary.basedOn,
            license: summary.license.name,
            ...(credits && {
              licenseUrl: summary.license.url,
              credit: summary.credit,
            }),
            attributionRequired: summary.attributionRequired,
            animated: summary.animated,
            preview: `${styleUrl(summary.name)}/svg?seed=${encodeURIComponent(summary.name)}`,
          }));

        return result({ version: `${version}.x`, styles: list });
      },
    );

    server.registerTool(
      'get_style_options',
      {
        title: 'Get style options',
        description:
          'Returns every option a style accepts, with its type, allowed values and bounds, the image formats this API serves, and the license and credit line of the style. Call it before build_avatar_url or render_avatar to pick valid options. An unknown style name gives an error that points to list_styles.',
        inputSchema: z.object({ style: styleArgument }),
        annotations: readOnly('Get style options'),
      },
      async ({ style }) => {
        const found = findStyle(style);

        if ('content' in found) {
          return found;
        }

        return result({
          style,
          formats,
          options: found.descriptor,
          license: found.summary.license,
          credit: found.summary.credit,
          docs: found.summary.docs,
        });
      },
    );

    server.registerTool(
      'build_avatar_url',
      {
        title: 'Build avatar URL',
        description:
          'Returns an avatar link on the DiceBear HTTP API, ready for an HTML img tag, plus notes on license and use. Use it when a link is enough. render_avatar returns the SVG markup instead. Invalid options give an error that lists every problem with the values the style allows.',
        inputSchema: z.object({
          style: styleArgument,
          seed: seedArgument,
          format: z
            .enum(formats as [string, ...string[]])
            .default('svg')
            .describe('Image format. SVG is the smallest and scales.'),
          options: optionsArgument,
        }),
        annotations: readOnly('Build avatar URL'),
      },
      async ({ style, seed, format, options }) => {
        const found = findStyle(style);

        if ('content' in found) {
          return found;
        }

        const serialized = serializeAvatarOptions(
          found.descriptor,
          seed,
          options as Record<string, OptionValue> | undefined,
        );

        if (!serialized.ok) {
          return failure(...serialized.errors);
        }

        const check = await render(
          `${prefix}/${style}/svg?${serialized.query}`,
        );

        if (!check.ok) {
          return failure(check.message);
        }

        const notes = usageNotes(baseUrl, found.summary);
        const note = sizeNote(format, options as Record<string, OptionValue>);

        return result({
          url: `${styleUrl(style)}/${format}?${serialized.query}`,
          notes: note ? [note, ...notes] : notes,
        });
      },
    );

    server.registerTool(
      'render_avatar',
      {
        title: 'Render avatar',
        description:
          'Returns the SVG markup of an avatar, for inlining or saving to a file. Prefer build_avatar_url when a link is enough. Invalid options give an error that lists every problem with the values the style allows.',
        inputSchema: z.object({
          style: styleArgument,
          seed: seedArgument,
          options: optionsArgument,
        }),
        annotations: readOnly('Render avatar'),
      },
      async ({ style, seed, options }) => {
        const found = findStyle(style);

        if ('content' in found) {
          return found;
        }

        const serialized = serializeAvatarOptions(
          found.descriptor,
          seed,
          options as Record<string, OptionValue> | undefined,
        );

        if (!serialized.ok) {
          return failure(...serialized.errors);
        }

        const rendered = await render(
          `${prefix}/${style}/svg?${serialized.query}`,
        );

        if (!rendered.ok) {
          return failure(rendered.message);
        }

        return result({
          svg: rendered.svg,
          url: `${styleUrl(style)}/svg?${serialized.query}`,
          notes: usageNotes(baseUrl, found.summary),
        });
      },
    );

    return server;
  };

  const handler = createMcpHandler(factory, {
    // The tools never change, so a subscription stream only holds a
    // connection open. Keep a bound on how many one process carries.
    maxSubscriptions: 100,
    onerror: (error) => app.log.error(error),
  });

  // A body that is no JSON fails in the parser of Fastify, before the
  // handler runs. Clients still expect a JSON-RPC answer for it. The plugin
  // is encapsulated, so this reaches only the MCP route.
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    if (
      error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
      error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY'
    ) {
      return reply
        .status(400)
        .header('Cache-Control', 'no-store')
        .send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${error.message}` },
        });
    }

    throw error;
  });

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (request, reply) => {
      const baseUrl =
        config.mcp.publicUrl ?? `${request.protocol}://${request.host}`;

      // Without PUBLIC_URL the base comes from the Host header, which the
      // client chooses. One that makes no URL is the client's fault.
      if (!URL.canParse(request.url, baseUrl)) {
        return reply.status(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: 'The Host header does not form a valid URL.',
        });
      }

      const url = new URL(request.url, baseUrl);
      const response = await handler.fetch(toWebRequest(request, reply, url), {
        parsedBody: request.method === 'POST' ? request.body : undefined,
      });

      reply.status(response.status);
      response.headers.forEach((value, name) => reply.header(name, value));
      reply.header('Cache-Control', 'no-store');

      // Clients of the 2025 protocol get their answer as an event stream.
      return reply.send(response.body ?? '');
    },
  });

  app.addHook('onClose', async () => {
    await handler.close();
  });

  done();
};

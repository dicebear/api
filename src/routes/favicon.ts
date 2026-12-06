import type { FastifyPluginAsync } from 'fastify';
import { fileURLToPath } from 'url';
import { promises as fs } from 'fs';
import * as path from 'path';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

const ICONS = [
  { file: 'favicon.ico', type: 'image/x-icon' },
  { file: 'favicon.svg', type: 'image/svg+xml' },
];

/**
 * The DiceBear icon at the usual favicon paths. Browsers, MCP clients and
 * directories ask the host of a URL for it, and the API has no page to link
 * one from.
 */
export const faviconRoutes: FastifyPluginAsync = async (app) => {
  for (const { file, type } of ICONS) {
    const body = await fs.readFile(path.join(__dirname, '../../assets', file));

    app.get(`/${file}`, async (_request, reply) =>
      reply
        .type(type)
        .header('Cache-Control', 'public, max-age=86400')
        .send(body),
    );
  }
};

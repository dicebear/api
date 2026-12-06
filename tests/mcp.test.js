import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The config is read when the module loads, and every test file runs in a
// process of its own, so these reach only this file.
process.env.MCP = '1';
process.env.PUBLIC_URL = 'https://api.example.com/';

const { app } = await import('../dist/app.js');
const { serializeAvatarOptions } =
  await import('../dist/utils/avatar-options.js');

const PROTOCOL_VERSION = '2025-06-18';

let server;
let requestId = 0;

before(async () => {
  server = await app();
});

after(async () => {
  await server.close();
});

/** Reads a JSON-RPC message from a JSON body or from an event stream. */
function readMessage(body) {
  const data = body.split('\n').find((line) => line.startsWith('data: '));

  return JSON.parse(data ? data.slice('data: '.length) : body);
}

async function rpc(method, params) {
  const res = await server.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL_VERSION,
    },
    payload: { jsonrpc: '2.0', id: ++requestId, method, params },
  });

  return { res, message: readMessage(res.body) };
}

async function callTool(name, args) {
  const { message } = await rpc('tools/call', { name, arguments: args });

  return message.result;
}

/** Runs a short script against the built app with its own environment. */
function runChild(env, script) {
  const childEnv = { ...process.env, ...env };

  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete childEnv[key];
    }
  }

  return spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', script],
    { env: childEnv, encoding: 'utf-8', cwd: new URL('..', import.meta.url) },
  );
}

describe('MCP endpoint', () => {
  test('initializes with server info and instructions', async () => {
    const { res, message } = await rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(message.result.serverInfo.name, 'dicebear');
    assert.equal(message.result.serverInfo.version, '11.x');
    assert.match(message.result.instructions, /list_styles/);
  });

  test('lists four read-only tools with titles', async () => {
    const { message } = await rpc('tools/list', {});
    const tools = message.result.tools;

    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'build_avatar_url',
      'get_style_options',
      'list_styles',
      'render_avatar',
    ]);

    for (const tool of tools) {
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
      assert.equal(tool.annotations.destructiveHint, false, tool.name);
      assert.equal(tool.annotations.title, tool.title, tool.name);
      assert.ok(tool.title, tool.name);
    }
  });

  test('describes when to use each tool instead of the next one', async () => {
    const { message } = await rpc('tools/list', {});
    const describe = Object.fromEntries(
      message.result.tools.map((tool) => [tool.name, tool.description]),
    );

    assert.match(describe.list_styles, /get_style_options/);
    assert.match(describe.get_style_options, /build_avatar_url/);
    assert.match(describe.get_style_options, /list_styles/);
    assert.match(describe.build_avatar_url, /render_avatar/);
    assert.match(describe.render_avatar, /build_avatar_url/);

    // Directories render descriptions as HTML and drop tags like <img>.
    for (const [name, text] of Object.entries(describe)) {
      assert.doesNotMatch(text, /[<>]/, name);
    }
  });

  test('answers a body that is no JSON with a JSON-RPC parse error', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/mcp',
      headers: { 'content-type': 'application/json' },
      payload: '{"jsonrpc":',
    });
    const body = res.json();

    assert.equal(res.statusCode, 400);
    assert.equal(body.jsonrpc, '2.0');
    assert.equal(body.id, null);
    assert.equal(body.error.code, -32700);
  });

  test('GET is not allowed on the stateless endpoint', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/mcp',
      headers: { accept: 'text/event-stream' },
    });

    assert.equal(res.statusCode, 405);
  });

  test('a preflight lets browser clients POST', async () => {
    const preflight = (url) =>
      server.inject({
        method: 'OPTIONS',
        url,
        headers: {
          origin: 'https://inspector.example.com',
          'access-control-request-method': 'POST',
          'access-control-request-headers':
            'content-type, mcp-protocol-version',
        },
      });

    const mcp = await preflight('/mcp');

    assert.equal(mcp.statusCode, 204);
    assert.match(mcp.headers['access-control-allow-methods'], /\bPOST\b/);
    assert.match(
      mcp.headers['access-control-allow-headers'],
      /mcp-protocol-version/,
    );

    const avatar = await preflight('/11.x/initials/svg');

    assert.equal(avatar.headers['access-control-allow-methods'], 'GET, HEAD');
  });
});

describe('list_styles', () => {
  test('lists every style of the newest version line', async () => {
    const result = await callTool('list_styles', {});
    const names = result.structuredContent.styles.map((style) => style.name);

    assert.equal(result.structuredContent.version, '11.x');
    assert.ok(names.includes('initials'));
    assert.ok(names.includes('lorelei'));
    assert.deepEqual(
      names,
      [...names].sort((a, b) => a.localeCompare(b)),
    );
  });

  test('filters by name or creator and builds links from PUBLIC_URL', async () => {
    const result = await callTool('list_styles', { query: 'Wischofsky' });
    const [adventurer] = result.structuredContent.styles;

    assert.ok(result.structuredContent.styles.length >= 2);
    assert.equal(adventurer.name, 'adventurer');
    assert.equal(adventurer.attributionRequired, true);
    assert.equal(adventurer.license, 'CC BY 4.0');
    assert.equal(adventurer.credit, undefined);
    assert.equal(
      adventurer.preview,
      'https://api.example.com/11.x/adventurer/svg?seed=adventurer',
    );
  });

  test('needs no credit for public domain styles', async () => {
    const result = await callTool('list_styles', { query: 'initials' });
    const [initials] = result.structuredContent.styles;

    assert.equal(initials.attributionRequired, false);
  });

  test('asks for credit on every style but own work and CC0', async () => {
    const { styles } = (await callTool('list_styles', {})).structuredContent;

    for (const style of styles) {
      const free =
        style.creator === 'DiceBear' || /CC0/.test(style.license ?? '');

      assert.equal(style.attributionRequired, !free, style.name);
    }

    assert.equal(
      styles.find((style) => style.name === 'icons').attributionRequired,
      true,
    );
  });
});

describe('get_style_options', () => {
  test('returns the options without the excluded ones', async () => {
    const result = await callTool('get_style_options', { style: 'lorelei' });
    const { options, formats } = result.structuredContent;

    assert.equal(options.eyesVariant.type, 'enum');
    assert.equal(options.backgroundColor.type, 'color');
    assert.equal(options.title, undefined);
    assert.equal(options.fontFamily, undefined);
    assert.equal(options.seed, undefined);
    assert.ok(formats.includes('svg'));
    assert.ok(!formats.includes('jpeg'));
  });

  test('returns the license and credit line of the style', async () => {
    const credited = async (style) =>
      (await callTool('get_style_options', { style })).structuredContent;
    const { styles } = (await callTool('list_styles', {})).structuredContent;

    for (const { name, attributionRequired } of styles) {
      const { license, credit, docs } = await credited(name);

      assert.equal(credit !== undefined, attributionRequired, name);
      assert.doesNotMatch(credit ?? '', /\.$/, name);
      assert.ok(license.name, name);
      assert.equal(docs, `https://www.dicebear.com/styles/${name}/`);
    }

    assert.match((await credited('adventurer')).credit, /Lisa Wischofsky/);
    assert.equal((await credited('initials')).credit, undefined);
  });

  test('adds credit lines and license links on request', async () => {
    const { styles } = (
      await callTool('list_styles', { query: 'Wischofsky', credits: true })
    ).structuredContent;
    const [adventurer] = styles;

    assert.match(adventurer.credit, /Lisa Wischofsky/);
    assert.equal(
      adventurer.licenseUrl,
      'https://creativecommons.org/licenses/by/4.0/',
    );

    const all = (await callTool('list_styles', { credits: true }))
      .structuredContent.styles;

    for (const style of all) {
      assert.equal(
        style.credit !== undefined,
        style.attributionRequired,
        style.name,
      );
    }

    const [initials] = (
      await callTool('list_styles', { query: 'initials', credits: true })
    ).structuredContent.styles;

    assert.equal(initials.credit, undefined);
    assert.ok(initials.licenseUrl);
  });

  test('answers in compact JSON', async () => {
    const result = await callTool('list_styles', {});

    assert.doesNotMatch(result.content[0].text, /\n/);
    assert.deepEqual(
      JSON.parse(result.content[0].text),
      result.structuredContent,
    );
  });

  test('names unknown styles as an error', async () => {
    const result = await callTool('get_style_options', { style: 'nope' });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Unknown style "nope"/);
  });
});

describe('build_avatar_url', () => {
  test('returns a link the avatar route serves', async () => {
    const result = await callTool('build_avatar_url', {
      style: 'lorelei',
      seed: 'Felix, the cat',
      format: 'png',
      options: {
        backgroundColor: ['#b6e3f4', 'c0aede'],
        eyesVariant: { variant01: 2, variant02: 1 },
        flip: 'horizontal',
        rotate: [0, 30],
        size: 64,
      },
    });

    const { url } = result.structuredContent;

    assert.equal(
      url,
      'https://api.example.com/11.x/lorelei/png?seed=Felix%2C%20the%20cat&backgroundColor=b6e3f4,c0aede&eyesVariant=variant01:2,variant02:1&flip=horizontal&rotate=0,30&size=64',
    );

    const res = await server.inject({
      method: 'GET',
      url: url.replace('https://api.example.com', ''),
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/png');
  });

  test('the link renders the same avatar as the render tool', async () => {
    const args = { style: 'adventurer', seed: 'Aneka' };
    const built = await callTool('build_avatar_url', args);
    const rendered = await callTool('render_avatar', args);

    const res = await server.inject({
      method: 'GET',
      url: built.structuredContent.url.replace('https://api.example.com', ''),
    });

    assert.equal(res.body, rendered.structuredContent.svg);
  });

  test('asks for credit unless the style needs none', async () => {
    const ccBy = await callTool('build_avatar_url', {
      style: 'adventurer',
      seed: 'a',
    });
    const mit = await callTool('build_avatar_url', {
      style: 'icons',
      seed: 'a',
    });
    const cc0 = await callTool('build_avatar_url', {
      style: 'initials',
      seed: 'a',
    });

    assert.ok(ccBy.structuredContent.notes.some((note) => /Credit/.test(note)));
    assert.ok(mit.structuredContent.notes.some((note) => /Credit/.test(note)));
    assert.deepEqual(cc0.structuredContent.notes, []);
  });

  test('notes when a raster size gets clamped', async () => {
    const clamped = await callTool('build_avatar_url', {
      style: 'initials',
      seed: 'a',
      format: 'png',
      options: { size: 2000 },
    });
    const svg = await callTool('build_avatar_url', {
      style: 'initials',
      seed: 'a',
      options: { size: 2000 },
    });

    assert.match(clamped.structuredContent.notes[0], /comes in 256 px/);
    assert.deepEqual(svg.structuredContent.notes, []);
  });

  test('reports every invalid option at once', async () => {
    const result = await callTool('build_avatar_url', {
      style: 'lorelei',
      seed: 'a',
      options: {
        eyesVariant: ['nope'],
        unknownOption: 1,
        backgroundColor: 'red',
        scale: 900,
      },
    });

    assert.equal(result.isError, true);

    const text = result.content[0].text;

    assert.match(text, /"nope" is not a value of "eyesVariant"/);
    assert.match(text, /Unknown option "unknownOption"/);
    assert.match(text, /"backgroundColor" takes hex colors/);
    assert.match(text, /"scale" must be at most/);
  });

  test('offers image formats only', async () => {
    const result = await callTool('build_avatar_url', {
      style: 'initials',
      seed: 'a',
      format: 'json',
    });

    assert.equal(result.isError, true);
  });

  test('rejects a format the API does not serve', async () => {
    const result = await callTool('build_avatar_url', {
      style: 'initials',
      seed: 'a',
      format: 'gif',
    });

    assert.equal(result.isError, true);
  });
});

describe('render_avatar', () => {
  test('returns the SVG markup', async () => {
    const result = await callTool('render_avatar', {
      style: 'initials',
      seed: 'Jane Doe',
    });

    assert.match(result.structuredContent.svg, /^<svg /);
    assert.equal(
      result.structuredContent.url,
      'https://api.example.com/11.x/initials/svg?seed=Jane%20Doe',
    );
  });
});

describe('serializeAvatarOptions', () => {
  const descriptor = {
    seed: { type: 'string' },
    flip: { type: 'enum', values: ['none', 'horizontal'] },
    eyesVariant: {
      type: 'enum',
      values: ['a', 'b'],
      list: true,
      weighted: true,
    },
    tagsVariant: { type: 'enum', values: [], list: true, open: true },
    scale: { type: 'number', min: 0, max: 10 },
    rotate: { type: 'range', min: -360, max: 360 },
    clip: { type: 'boolean' },
    backgroundColor: { type: 'color', list: true },
  };

  test('puts the seed first and keeps list separators literal', () => {
    assert.deepEqual(
      serializeAvatarOptions(descriptor, 'a&b', {
        eyesVariant: { a: 2, b: 0.5 },
        backgroundColor: ['#fff', '000000'],
        clip: false,
      }),
      {
        ok: true,
        query:
          'seed=a%26b&eyesVariant=a:2,b:0.5&backgroundColor=fff,000000&clip=false',
      },
    );
  });

  test('encodes the plus of large numbers and weights', () => {
    assert.deepEqual(
      serializeAvatarOptions(descriptor, 'a', {
        eyesVariant: { a: 1e21 },
        scale: '1e+1',
      }),
      { ok: true, query: 'seed=a&eyesVariant=a:1e%2B21&scale=1e%2B1' },
    );
  });

  test('accepts any value for an open enum', () => {
    assert.equal(
      serializeAvatarOptions(descriptor, 'a', { tagsVariant: ['x', 'y'] }).ok,
      true,
    );
  });

  test('rejects lists and weights where the field takes none', () => {
    const result = serializeAvatarOptions(descriptor, 'a', {
      flip: ['none', 'horizontal'],
      scale: { a: 1 },
      rotate: [1, 2, 3],
      clip: 'maybe',
      seed: 'b',
    });

    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 5);
  });

  test('takes booleans only in the spelling the route reads', () => {
    assert.equal(
      serializeAvatarOptions(descriptor, 'a', { clip: 'true' }).ok,
      true,
    );
    assert.equal(
      serializeAvatarOptions(descriptor, 'a', { clip: 'TRUE' }).ok,
      false,
    );
  });
});

describe('configuration', () => {
  const script = `
    const { app } = await import('./dist/app.js');
    const server = await app();
    const res = await server.inject({ method: 'POST', url: '/mcp', payload: {} });
    process.stdout.write(String(res.statusCode));
    await server.close();
  `;

  test('the endpoint is off by default', () => {
    const result = runChild({ MCP: undefined }, script);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '404');
  });

  test('refuses to start next to signed URLs', () => {
    const result = runChild(
      { MCP: '1', SIGNING_SECRETS: 'x'.repeat(32) },
      script,
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /MCP cannot run next to SIGNING_SECRETS/);
  });

  test('refuses a relative PUBLIC_URL', () => {
    const result = runChild(
      { MCP: '1', PUBLIC_URL: 'api.example.com' },
      script,
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /PUBLIC_URL must be an absolute URL/);
  });

  test('refuses a PUBLIC_URL with query, fragment or credentials', () => {
    for (const publicUrl of [
      'https://api.example.com/?x=1',
      'https://api.example.com#top',
      'https://user:secret@api.example.com',
    ]) {
      const result = runChild({ MCP: '1', PUBLIC_URL: publicUrl }, script);

      assert.notEqual(result.status, 0, publicUrl);
      assert.match(result.stderr, /without query, fragment or credentials/);
    }
  });

  test('ignores PUBLIC_URL while the endpoint is off', () => {
    const result = runChild({ MCP: undefined, PUBLIC_URL: '/' }, script);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '404');
  });

  test('answers 400 to a Host header that forms no URL', () => {
    const result = runChild(
      { MCP: '1', PUBLIC_URL: undefined },
      `
        const { app } = await import('./dist/app.js');
        const server = await app();
        const res = await server.inject({
          method: 'POST',
          url: '/mcp',
          headers: { host: 'a b' },
          payload: {},
        });
        process.stdout.write(String(res.statusCode));
        await server.close();
      `,
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '400');
  });
});

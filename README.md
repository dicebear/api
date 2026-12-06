<h1><img src="https://www.dicebear.com/logo-readme.svg" width="28" /> DiceBear API</h1>

Run the [DiceBear](https://www.dicebear.com/) avatar service on your own infrastructure. One container turns a seed string into an avatar in any DiceBear style and five image formats, with no database and no calls to anyone else's servers.

[Playground](https://www.dicebear.com/playground/) |
[Documentation](https://www.dicebear.com/recipes/self-host-the-http-api/) |
[Docker Hub](https://hub.docker.com/r/dicebear/api)

```sh
docker run --tmpfs /run --tmpfs /tmp -p 3000:3000 dicebear/api:4
```

```
http://localhost:3000/11.x/thumbs/svg?seed=Felix
```

## Why self-host?

Avatar seeds are usually usernames, email addresses, or user IDs. On your own instance, those identifiers stay on your servers and your users' browsers never contact a third party. That keeps privacy reviews short and works just as well in air-gapped environments.

The public API at `api.dicebear.com` is a shared service; your own instance has whatever capacity you give it. Avatars are generated deterministically, so the same seed always returns the same image and every response can be cached aggressively. Put a CDN in front and most requests won't reach the container at all.

The project is MIT licensed, including commercial use.

## What's inside

- Every DiceBear avatar style, drawn by various artists. Try them all in the [playground](https://www.dicebear.com/playground/)
- SVG, PNG, JPEG, WebP, and AVIF output, plus a JSON endpoint for programmatic use
- Every customization option of the DiceBear library as query parameters, validated against the official schema
- Bundled Noto Sans fonts, so the initials style also renders CJK and Thai characters
- Artist and license information embedded as EXIF metadata in raster images
- Built on [Fastify](https://fastify.io/) with optional worker processes, CORS enabled out of the box

## Endpoints

| Endpoint                                | Description                                       |
| --------------------------------------- | ------------------------------------------------- |
| `GET /11.x`                             | List of available styles                          |
| `GET /11.x/{style}/svg`                 | Avatar as SVG                                     |
| `GET /11.x/{style}/{png,jpg,webp,avif}` | Avatar as raster image                            |
| `GET /11.x/{style}/json`                | Avatar as JSON                                    |
| `GET /11.x/{style}/definition.json`     | Raw style definition (opt-in via `DEFINITION`)    |
| `GET /11.x/{style}/options.json`        | Options descriptor (opt-in via `OPTIONS`)         |
| `GET /health`                           | Health check for load balancers and orchestrators |
| `GET /favicon.{ico,svg}`                | The DiceBear icon, for browsers and MCP clients   |
| `POST /mcp`                             | MCP server for AI agents (opt-in via `MCP`)       |

The version prefix follows the `VERSIONS` variable. DiceBear 10 and 11 are enabled by default, so the same endpoints exist under `/10.x`. Each version serves the styles of its `@dicebear/styles` line; the 11 line plays animations when the `animation` option is set, the 10 line is always static. All options from the [style documentation](https://www.dicebear.com/styles/) work as query parameters:

```
http://localhost:3000/11.x/lorelei/png?seed=Felix&size=96&backgroundColor=b6e3f4&borderRadius=50
```

## MCP server

With `MCP=1` the API also answers [Model Context Protocol](https://modelcontextprotocol.io/) requests at `/mcp`, so AI agents can look up styles and build avatar links. The endpoint is stateless, speaks Streamable HTTP and covers the newest line in `VERSIONS`. No tool changes anything:

| Tool                | Description                                                                          |
| ------------------- | ------------------------------------------------------------------------------------ |
| `list_styles`       | Styles with creator, license and a preview link, on request with credit lines        |
| `get_style_options` | Options of a style with their types, allowed values and bounds, plus its credit line |
| `build_avatar_url`  | Checks the options and returns an avatar URL with license notes                      |
| `render_avatar`     | Returns the SVG markup of an avatar                                                  |

The tools check options against the style and report every problem in one answer, so an agent can fix its call. Links use the host of the request. Behind a proxy, set `PUBLIC_URL` to the address clients reach the API at. With `MCP=1`, the API refuses to start next to `SIGNING_SECRETS`, because the links the tools return carry no signature.

## Getting started

### With Docker

```sh
docker run --tmpfs /run --tmpfs /tmp -p 3000:3000 -i -t dicebear/api:4
```

Or with `docker-compose.yml`:

```yaml
services:
  dicebear:
    image: dicebear/api:4
    restart: always
    ports:
      - '3000:3000'
    tmpfs:
      - '/run'
      - '/tmp'
```

### Without Docker

Requires [Node.js](https://nodejs.org/) 22 or newer.

```sh
git clone git@github.com:dicebear/api.git
cd api

npm install
npm run build
npm start
```

## Environment variables

| Variable                           | Default                                       | Description                                                                                                                          |
| ---------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                             | `3000`                                        | Port to listen on.                                                                                                                   |
| `HOST`                             | `0.0.0.0`                                     | Host to bind to (all IPv4 addresses by default).                                                                                     |
| `LOGGER`                           | `0`                                           | Enable request logger (1 = on, 0 = off).                                                                                             |
| `WORKERS`                          | `1`                                           | Number of worker processes (Node.js cluster).                                                                                        |
| `VERSIONS`                         | `10,11`                                       | Comma-separated list of supported DiceBear major versions.                                                                           |
| `CACHE_CONTROL_AVATARS`            | `31536000`                                    | Cache duration for avatar responses in seconds (1 year).                                                                             |
| `CACHE_CONTROL_STYLES`             | `3600`                                        | Cache duration for the styles listing in seconds (1 hour).                                                                           |
| `PNG`                              | `1`                                           | Enable the PNG endpoint (1 = on, 0 = off).                                                                                           |
| `PNG_SIZE_MIN`                     | `1`                                           | Minimum allowed PNG size in px.                                                                                                      |
| `PNG_SIZE_MAX`                     | `256`                                         | Maximum allowed PNG size in px.                                                                                                      |
| `PNG_SIZE_DEFAULT`                 | `128`                                         | Default PNG size in px.                                                                                                              |
| `PNG_EXIF`                         | `1`                                           | Enable EXIF metadata for PNG (1 = on, 0 = off).                                                                                      |
| `JPEG`                             | `1`                                           | Enable the JPEG endpoint (1 = on, 0 = off).                                                                                          |
| `JPEG_SIZE_MIN`                    | `1`                                           | Minimum allowed JPEG size in px.                                                                                                     |
| `JPEG_SIZE_MAX`                    | `256`                                         | Maximum allowed JPEG size in px.                                                                                                     |
| `JPEG_SIZE_DEFAULT`                | `128`                                         | Default JPEG size in px.                                                                                                             |
| `JPEG_EXIF`                        | `1`                                           | Enable EXIF metadata for JPEG (1 = on, 0 = off).                                                                                     |
| `WEBP`                             | `1`                                           | Enable the WebP endpoint (1 = on, 0 = off).                                                                                          |
| `WEBP_SIZE_MIN`                    | `1`                                           | Minimum allowed WebP size in px.                                                                                                     |
| `WEBP_SIZE_MAX`                    | `256`                                         | Maximum allowed WebP size in px.                                                                                                     |
| `WEBP_SIZE_DEFAULT`                | `128`                                         | Default WebP size in px.                                                                                                             |
| `WEBP_EXIF`                        | `1`                                           | Enable EXIF metadata for WebP (1 = on, 0 = off).                                                                                     |
| `AVIF`                             | `1`                                           | Enable the AVIF endpoint (1 = on, 0 = off).                                                                                          |
| `AVIF_SIZE_MIN`                    | `1`                                           | Minimum allowed AVIF size in px.                                                                                                     |
| `AVIF_SIZE_MAX`                    | `256`                                         | Maximum allowed AVIF size in px.                                                                                                     |
| `AVIF_SIZE_DEFAULT`                | `128`                                         | Default AVIF size in px.                                                                                                             |
| `AVIF_EXIF`                        | `1`                                           | Enable EXIF metadata for AVIF (1 = on, 0 = off).                                                                                     |
| `JSON`                             | `1`                                           | Enable the JSON endpoint (1 = on, 0 = off).                                                                                          |
| `DEFINITION`                       | `0`                                           | Enable the per-style `/definition.json` endpoint serving the raw style definition (1 = on, 0 = off).                                 |
| `OPTIONS`                          | `0`                                           | Enable the per-style `/options.json` endpoint serving the options descriptor (1 = on, 0 = off).                                      |
| `MCP`                              | `0`                                           | Enable the MCP endpoint at `/mcp` for AI agents (1 = on, 0 = off).                                                                   |
| `PUBLIC_URL`                       |                                               | Base URL of the avatar links the MCP tools return, such as `https://api.example.com`. Without it, links use the host of the request. |
| `INITIALS_FILTER`                  | `1`                                           | Replace blocked text in rendered avatars with `*` (1 = on, 0 = off).                                                                 |
| `QUERY_STRING_ARRAY_LIMIT_MIN`     | `20`                                          | Minimum number of values allowed per array parameter.                                                                                |
| `EXCLUDED_OPTIONS`                 | `idRandomization,fontFamily,fontWeight,title` | Comma-separated list of option names to exclude.                                                                                     |
| `QUERY_STRING_PARAMETER_LIMIT_MIN` | `100`                                         | Minimum number of query string parameters allowed.                                                                                   |
| `SIGNING_SECRETS`                  |                                               | Secrets for [signed URLs](https://www.dicebear.com/recipes/self-host-the-http-api/#signed-urls).                                     |

> [!NOTE]
> `SIGNING_SECRETS` is split at commas and each secret is trimmed, so a secret cannot contain a comma or start or end with whitespace. Without the variable, or with an empty one, the API runs without signed URLs.

> [!NOTE]
> The `*_EXIF` variables require [Perl](https://www.npmjs.com/package/exiftool-vendored#installation) and [procps](https://www.npmjs.com/package/exiftool-vendored#this-package-requires-procps) to be installed.

## Contributing

Bug reports and pull requests are welcome; see [CONTRIBUTING.md](./CONTRIBUTING.md). If your change affects the public HTTP surface, please open an issue first.

## Sponsors

Advertisement: Many thanks to our sponsors who provide us with free or discounted products.

<a href="https://bunny.net/" target="_blank" rel="noopener noreferrer">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://www.dicebear.com/sponsors/bunny-light.svg">
        <source media="(prefers-color-scheme: light)" srcset="https://www.dicebear.com/sponsors/bunny-dark.svg">
        <img alt="bunny.net" src="https://www.dicebear.com/sponsors/bunny-dark.svg" height="64">
    </picture>
</a>

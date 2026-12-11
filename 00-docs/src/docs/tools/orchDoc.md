# Orch Doc

Orch Doc is the documentation app of a company: a static React app that shows the generated process
documentation (release, dependencies, catalog, APIs with their BPMN/DMN diagrams) and the
hand-written pages. It lives in `04-orch-doc` and ships in the `orchescala-orch-doc` jar.

> [!NOTE]
> Orch Doc is licensed under the
> [Business Source License 1.1](https://github.com/pme123/orchescala/blob/master/04-orch-doc/LICENSE) -
> unlike the rest of Orchescala (MIT). Non-production use is free; production use needs a license from
> z9nai GmbH. Four years after a version is published, it becomes MIT.

## What it shows

The app reads JSON and markdown files next to it - no server logic, no build on the doc server.

| Page | Content |
| --- | --- |
| **Catalogs** | one card per company |
| **Overview** | release header, key figures, the dependency graph of the projects, projects by group with versions and links |
| **Release** | Camunda and Worker dependency matrices, release notes per project |
| **Dependencies** | per project: *depends on* and *used by*, as graph or table |
| **Catalog** | full-text search over all processes, workers, messages, signals and user tasks |
| **API** | the `OpenApi.yml` of a project: operations with search, schema trees, examples and the BPMN/DMN diagrams (bpmn-js/dmn-js, with SVG export) |
| **Development Statistics** | bar charts per kind |
| Pages | the hand-written markdown pages of `00-docs/src/docs` (pattern, onboarding, contact …) |

The top bar links the two other apps of the site - **Spec** ([Orch Spec](orchSpec.md)) and **Ops**
([Orch Ops](orchOps.md)), both marked *experimental*. Older releases keep their classic static site
under `<company>/<tag>/`; the app links there with its version switcher.

## Two builds

The sbt build bundles the app with Vite - `sbt orchDocClient/bundleDocClient`, run automatically before
packaging (needs Node.js) - into the `orchescala-orch-doc` jar:

- **`OrchDocApi.html`** - the API view alone, everything inlined. `./helper.scala update` writes it into
  every project as `03-api/OpenApi.html` (and `PostmanOpenApi.html`), see
  [API Documentation](../functionalityDsls/apiDoc.md). The gateway serves it at `/docs`, see
  [OpenAPI Documentation](../gateway/01-overview.md#openapi-documentation).
- **`orch-doc-site/`** - the site app together with orch-spec (`spec/`) and orch-ops (`ops/`).

## The site of a company

The company project builds and publishes the site with its helper - see
[prepareDocs](../company/development.md#preparedocs) and [publishDocs](../company/development.md#publishdocs):

- `./helper.scala prepareDocs` generates the data and assembles the site into `00-docs/site`: the app
  from the jar, `index.json` and `<company>/docs.json` (from `CONFIG.conf`, `VERSIONS.conf` and the
  markdown pages), the project APIs at the versions of `VERSIONS.conf` (taken from the checkouts with
  `git show v<version>:…`), the older releases and the orch-spec catalog. It ends with a local preview on
  <http://localhost:3004/> (`docsPreviewPort`).
- `./helper.scala publishDocs` assembles the same and uploads it to `/site` on the WebDAV server.

The layout of the site:

```
site/
  index.html + assets/       the app
  index.json                 the companies (name, logo, url), specUrl, opsUrl
  <company>/docs.json        release, projects, graph, dependencies, catalog, statistics, pages
  <company>/pages/           the hand-written pages
  <company>/<project>/       OpenApi.html|yml, diagrams/ - per project
  <company>/<tag>/           older releases (classic static sites)
  spec/  ops/                Orch Spec and Orch Ops
```

The company gateway serves `00-docs/site` from its classpath at `/site/` (the
`04-gateway/src/main/resources/site` link that `update` sets). The project APIs under
`/site/<company>/<project>/` are forwarded to the project's worker app (`docsAppUrl` of the
`GatewayConfig`) - if it does not answer in time, the released file of the site is served.
Access to `/docs` and `/site` is set with `docsAuth`, see
[Documentation Authentication](../gateway/02-authentication.md#documentation-authentication).

## Develop the app

```bash
cd 04-orch-doc
npm install
ORCH_DOCS=path/to/company/00-docs npm run sample   # a company's docs as sample data
npm run dev                                        # http://localhost:3003/
npm run site                                       # the whole site assembled and served on :3004
npm test
```

The data contract between the generator and the app is `src/types.ts`. The Scala side writes it in
`DocsJson` and `SiteAssembler` (04-helper); `tools/docs2json.ts` and `tools/assemble.ts` are their
TypeScript twins for the app's own development - both must stay in line.

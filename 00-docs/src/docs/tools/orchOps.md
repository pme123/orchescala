# Orch Ops

Orch Ops is the operations app of a company: the recurring errors of its processes in operation, each
with its workaround, a counter and a history - as an app instead of a wiki page. It is a client
application without a backend in `04-orch-ops`, served on the documentation site under `ops/`.

> [!NOTE]
> Orch Ops is licensed under the
> [Business Source License 1.1](https://github.com/pme123/orchescala/blob/master/04-orch-ops/LICENSE) -
> unlike the rest of Orchescala (MIT). Non-production use is free; production use needs a license from
> z9nai GmbH. Four years after a version is published, it becomes MIT.

## What it does

The app is in German. It shows:

- **The list of errors** - newest update first, or sorted by «Grösster Count». A click on the counter of
  an error counts one more occurrence (+1, with time and name). Search over all fields, status tags
  and process as filters, a CSV export; search, filter and the open error are in the URL, so a copied
  link shows the same. The list reloads every minute.
- **An error in detail** - count, status, activity, reporter, ticket, workaround and details (markdown,
  with screenshots pasted or dropped in), the history of the counts. Errors are archived, not deleted.
- **«Neuer Fehler»** - while typing, the app looks whether the error is there already: then counting is
  one click away instead of a second entry.
- **How-to** - a markdown page for the operations team.
- **Admin** - name and logo, the status values, the import from a Confluence page, the Microsoft login.

## The data

Orch Ops keeps its data in a shared folder of its own, not on the site - one JSON file per error:

```
model.json              look, status values, how-to, login
errors/<id>.json        one error
attachments/<yyyy-mm>/  the images of details and workarounds
```

The folder is either

- **SharePoint** - over Microsoft Graph with the Entra login, in every browser. The server checks the
  versions (ETag), so no count and no change is lost when several people work at the same time.
- **a local folder** - with the File System Access API (Chrome, Edge), also a OneDrive or Drive sync
  folder. With a sync folder written from several machines, two counts at almost the same time can get
  lost - for a team, take SharePoint.

By convention the company's folder is `00-docs/testdata/ops` (`docsOpsDir` of the
`CompanyOrchescalaDevHelper`). `./helper.scala prepareDocs` creates it, and its local preview names it on
the start screen of the app - see [prepareDocs](../company/development.md#preparedocs).

## Login and roles

As in Orch Spec: an app registration in Entra (SPA, delegated permission `Files.ReadWrite.All`), with the
address of the app as redirect URI - on the site `https://<host>/site/ops/`. Tenant and client ID are set
under Admin; its setup link («Einrichtungs-Link») sets up login and SharePoint folder for a user in one
step. The roles are app roles in the ID token - by default `OrchOps.Admin`, `OrchOps.Editor` and
`OrchOps.Viewer`; «wie orch-spec» takes the roles of Orch Spec instead, so one role assignment covers
both apps. Without a Microsoft login, a person sets their name in the app («Name setzen»).

## Where it runs

The sbt build bundles Orch Ops together with [Orch Doc](orchDoc.md) and Orch Spec
(`sbt orchDocClient/bundleDocClient`) into the `orchescala-orch-doc` jar. From there it goes to the
company's documentation site under `ops/`, and the top bar of Orch Doc shows the **Ops** button
(`opsUrl` in `index.json`). [Orch Studio](orchStudio.md) serves it under `/site/ops/` too.

## Develop the app

```bash
cd 04-orch-ops
npm install
npm run dev      # http://localhost:3005/orch-ops/?noauth - then choose a local folder
npm test
```

`?noauth` skips the login (development only), `&as=viewer` simulates a role. A Confluence page with the
error table is imported in the app (Admin → Import aus Confluence) or with
`node tools/confluence2errors.ts <page.html> [folder]`; the import can be repeated - existing errors stay
as they are.

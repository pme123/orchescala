# Orch Studio

The app with which the business side describes an app and brings it to a test environment - the
«Entwicklung» side of [Orch Platform](https://github.com/z9nai/orch-platform). A TypeScript server
on Node 22 (E28): one image for every company, which the company configures - its documentation,
the folders of orch-spec and orch-ops, its skills and the key of the AI. It builds nothing of its own.

| Path | What | From |
|---|---|---|
| `/site/` | orch-doc, the company's documentation | the apps (`STUDIO_APPS_DIR`), the company's data (`index.json`, `<company>/…`): the newest docs jar (`STUDIO_SITE_JAR`, see [below](#the-documentation-from-its-jar-srcdocsts)), else the folder `STUDIO_SITE_DIR` |
| `/site/spec/` | orch-spec | the apps; `catalog.generated.json` from the company's documentation |
| `/site/ops/` | orch-ops | the apps |
| `/`, `/spec`, `/ops` | redirect there | – |
| `GET /ai/config` | is the AI on - `{enabled, provider, model, tasks, skills}`, never the key; orch-spec shows the AI of a task only if it is in `tasks` | `STUDIO_AI_*`, the skills |
| `POST /ai/<task>/turn` | a whole turn of the agent on the studio, for `uiCreator`, `processCreator` and `serviceOrchestrator`: orch-spec sends the request of the RE, the draft and the context of the tools; the studio runs the loop of orch-spec's core with the tools of the task and the `limits` of the skill; each request goes to the Claude API with the skill applied and the studio's key and workspace. A task without a skill is refused (403), a tool that is not in the skill too (400). The answer: one JSON per line (`application/x-ndjson`) - the events as they come, then the result | `STUDIO_AI_*`, the skills, orch-spec's core |
| `/platform/…` | the runs behind the buttons of orch-spec (see [below](#auf-testumgebung---the-runs-srcrun)): `GET /platform/config` (the projects - orch-spec shows its buttons only for one of them, and «Übergeben» only with `handOver`: the project has a `gitHost` and the studio its token), `GET /platform/<project>/status`, `POST …/preview` (the spec of orch-spec; answers with the plan of the merge and the spec on the branch), `POST …/test`, `…/continue`, `…/cancel`, `…/hand-over`, `…/release` («Freigeben»). What is refused answers `{"error": <text for the RE>}` | `STUDIO_PROJECTS`, `STUDIO_WORKSPACE`, `STUDIO_GIT_*` |
| `/auth/…` | the login (see [below](#login-and-roles-srcauthts)): `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout`, and `GET /auth/me` - who is signed in, `{"enabled": false}` for a studio without login | `STUDIO_AUTH_*` |
| `/spec/…` | the one spec of the studio (see [below](#the-spec-in-the-studio-srcspec)): `GET /spec/files?dir=`, and `GET`, `PUT`, `DELETE /spec/file?path=` - a file with its version (`ETag`) | `STUDIO_PROJECTS` (`spec`), `STUDIO_SPEC_STORE_DIR`, `STUDIO_DB_URL` |

**Skills:** a task of the AI (`uiCreator`, `processCreator`, `serviceOrchestrator`, `serviceRegistration`, `serviceCreator`)
is offered only with a skill for it and its provider: `<skills>/<task>/<provider>/SKILL.md` - its
constraints, steps and the instructions for the model, written to be reviewed by a bank. The studio
brings `uiCreator`, `processCreator` and `serviceOrchestrator` for `anthropic` (`skills/`); a company
adds or replaces one with the same path in its folder `STUDIO_SKILLS_DIR`, which comes first. A
skill that cannot be read ends the start with a line that names it.

What the studio applies of a skill, per request:

| From the skill | In the request to the Claude API |
|---|---|
| `## Instructions` | the first block of the system - orch-spec sends only the context (catalog, data model) |
| `model` | the model - without one, `STUDIO_AI_MODEL` |
| `request.max_tokens`, `thinking`, `effort`, `fallbacks` | the same settings - those of the loop do not count; `max_tokens` at most 32000 |
| `tools` | the only tools a request may offer - another one is refused (400) |

And per turn on the studio (`POST /ai/<task>/turn`):

| From the skill | In the turn |
|---|---|
| `limits.steps_per_turn` | the most requests to the model per request of the RE - without it 24 |
| `limits.corrections_per_turn` | how often the draft goes back to the model with its errors - without it 2 |
| `limits.usd_per_turn` | the most a turn may cost (prices of Claude Opus 5.5) - checked before each request; without it no limit |
| `limits.usd_per_person_day` | read, applied with the login |

The log has one line per request: skill, model, status, time and tokens - no content - and one per
turn on the studio: how it stopped, time, requests and costs. At most 8 requests go to the API at the
same time; one waits at most 10 minutes (a request with thinking can take that long), including its
wait for a turn. The browser goes away (or the RE stops): the turn ends, and its request to the API.

**orch-spec's core:** the loop of the agent and its tools come from `04-orch-spec/src/core`, the logic
orch-spec shares with the studio - bundled for the studio with `npm run core` (to
`core/orch-spec-core.mjs`, not in Git; `core/orch-spec-core.d.mts` holds the types the studio uses).
`npm run lint`, `npm test` and the image need it.

Later: the AI per person (`usd_per_person_day`) and the buttons of orch-spec.

## «Auf Testumgebung» - the runs (`src/run`)

The run that brings a spec of orch-spec to the test environment (E25, P1 of the
[plan](https://github.com/z9nai/orch-platform/blob/develop/docs/export-pipeline.md)) - a library with a
command line, without an engine. The studio offers it under `/platform/…`: a run goes on in the
background, orch-spec asks for its status; a run the studio does not know any more (it was restarted)
shows as waiting and can go on.

| Step | What | The command |
|---|---|---|
| Preview | before a run (P12): the plan of the merge - what would be created, merged, in conflict - and the spec as it is on the branch; nothing is built or written to the branch. A file whose code differed from the spec before the change carries `drift` (`only`: it changes because of that alone, `also`: and because of the change): the merge brings the spec's side into a generated class whatever the change was, so orch-spec says what is not from the RE's change - and writes it into the commit for development | `commands.check`: `./helper.scala processFromSpec --check --from "$ORCH_SPEC_DIR" --json "$ORCH_PLAN_FILE"` |
| 1 Projekt | the spec of the run is one | – |
| 2 Auschecken | a clone of the repo in the workspace of the studio (never the checkout of a developer), fetched; a worktree for the project | git |
| 3 Branch | the first run of a work creates `orch-spec/<project>/<work>` from develop and pushes it, every later one goes on with it; develop is merged in | git |
| 4 Merge | the spec merged into the code - the RE is the author, the studio commits and pushes; conflicts go along with their markers | `commands.merge`: `./helper.scala processFromSpec --merge --from "$ORCH_SPEC_DIR" --markers --yes --json "$ORCH_PLAN_FILE"` |
| 5 Kompilieren und testen | the tests counted from `test-reports/*.xml` (those of a module «simulation» are the simulations) | `commands.test`: `sbt --server -batch "compile; worker/test"` |
| 6 Release | the version `x.y.z-<runId>` (`x.y.z` from `project/ProjectDef.scala`) - not committed | `commands.release`: `./helper.scala publish "$ORCH_VERSION"` |
| 7 Deploy auf Test | that version on the test environment | `commands.deploy` - the company's |
| 8 Simulationen, Import prüfen | the simulations counted; does the engine have the BPMN/DMN | `commands.simulate`: `sbt --server -batch simulation/testFull` (`test` would take unchanged simulations from sbt's cache), `commands.checkImport` (optional) |

- **A step that fails makes the run wait** (`waiting`, with the last 200 lines of its log): development
  fixes it on the work branch, then the run goes on. A failed step 1-3, or a merge that itself failed,
  runs again; after conflicts of the merge and after any later error the run fetches the branch and
  goes on at step 5. A run whose process is gone (`running`, but interrupted) goes on at its step.
  While a run is running or waiting, the project takes no second one - `cancel` gives it up, the
  work branch stays.
- **The commands** run with `sh -c` in the folder of the project, at most `timeoutMinutes` (30), with
  `ORCH_RUN_ID`, `ORCH_VERSION`, `ORCH_PROJECT`, `ORCH_WORK`, `ORCH_BRANCH`, `ORCH_SPEC_DIR`,
  `ORCH_PLAN_FILE` and `ORCH_PROJECT_DIR` in their environment.
- **«Übergeben»** (`hand-over`): the pull request of the work branch into develop - one per work,
  with its rounds; merged by the studio for a project with `autoMerge`. GitHub for now.
- **«Freigeben»** (`release`, `src/run/releaseRun.ts`): once at the end of a work that was handed over -
  six steps:

  | Step | What | Command |
  |---|---|---|
  | 1 Übergeben und gemergt? | the pull request of the work is merged - a project with `autoMerge` merges it here; a round after the hand-over is refused | the Git platform |
  | 2 Auschecken | the worktree on `develop`, `master` as on the Git platform | git |
  | 3 Release | the version `x.y.z` of `project/ProjectDef.scala`: build and upload, the tag, the release on master, the next version on develop. Refused if the tag is there already | `commands.publish`: `./helper.scala publish "$ORCH_VERSION"`, with `ORCH_TAG`, `ORCH_DEVELOP`, `ORCH_MASTER` and `ORCH_MASTER_PR` |
  | 4 Doku und Katalog | the documentation and the catalog of the company with the release in it, then the studio loads the newest docs jar - orch-spec knows the new service as released, without a new image. What fails here - also a command that ran without a new docs jar to load - is a warning in the status: the release stands | `commands.docs` - the company's (`ORCH_VERSION`, `ORCH_TAG`, `ORCH_DEVELOP`, `ORCH_MASTER`), e.g. the version into `VERSIONS.conf` and `./helper.scala publishDocsJar` in the company project; without it the studio only looks for a new jar |
  | 5 Aufräumen | the versions `x.y.z-<runId>` of the rounds are removed, one call per version. What fails here is a warning in the status, not an error | `commands.cleanup` - the company's; without it the versions stay and the status says so |
  | 6 Abschliessen | the work branch is deleted, the work is closed - the next «Auf Testumgebung» names a new one | git |

  A step that fails does not wait: the run ends with `error`, the spec stays free, and the RE starts
  «Freigeben» again - a release that is done is not done twice. A `publish` that fails after its tag was pushed
  is not run again either: development finishes it (the release and the next version on develop, the release
  on master), then «Freigeben» goes on with the next step - once develop and master have the tag (with
  `masterPullRequest`: develop). `releaseTag` names the tag (`v{version}`;
  a repo of several projects: `<project>-v{version}`). With `masterPullRequest` (a protected master) the
  command leaves master alone (`ORCH_MASTER_PR=1`) and the studio brings the tag there with a pull request
  it merges - this needs the project's own `publish`: the one of the helper merges into master itself.
- **The projects** are configuration (`STUDIO_PROJECTS`, a JSON file):

  ```json
  { "projects": [ {
      "name": "democompany-customer",
      "repo": "git@github.com:pme123/orchescala-democompany.git",
      "path": "projects/democompany-customer",
      "gitHost": { "kind": "github", "repo": "pme123/orchescala-democompany" },
      "testUrl": "http://localhost:8889/app/democompany-customer/",
      "commands": { "deploy": "<how $ORCH_VERSION gets to the test environment>" }
  } ] }
  ```

  `develop`, `master`, `autoMerge`, `releaseTag`, `masterPullRequest`, `timeoutMinutes` and the other
  `commands` have defaults (`checkImport`, `cleanup` and `docs` have none: without them their step does
  less). With `"spec": "studio"` the studio keeps the spec of the project itself, see
  [The spec in the studio](#the-spec-in-the-studio-srcspec).
- **Or the studio finds the projects itself** (`discover`, step 6.8): the company names its repos and a
  template, and every folder of those repos with a `PROJECT.conf` (on the template's `develop`) is a
  project, named as the folder. `{name}` in the texts of the template is the project's name:

  ```json
  { "discover": {
      "repos": [ { "repo": "git@github.com:pme123/orchescala-democompany.git", "path": "projects", "exclude": ["democompany-services"] } ],
      "template": {
        "gitHost": { "kind": "github", "repo": "pme123/orchescala-democompany" },
        "testUrl": "http://localhost:8889/app/{name}/",
        "releaseTag": "{name}-v{version}",
        "commands": { "deploy": "<how $ORCH_VERSION of $ORCH_PROJECT gets to the test environment>" }
      } },
    "projects": [ ]
  }
  ```

  The studio reads the repos before it starts, then every `everyMinutes` (10) - a clone of its own per
  repo in `<workspace>/_projects`, without files. A repo that cannot be read is a warning, its projects
  are missing. `exclude` leaves projects of a repo out by name (one without a place on the test
  environment). A project in `projects` wins over a found one of the same name (an exception to the
  template); a template without `deploy`, or a name that is not lower case, shows at the start.

  Sooner than that: **«Neu lesen»** in orch-spec (`POST /platform/refresh`, with `spec.edit`) reads the
  repos at once and answers with the projects after it. Or the Git platform says when something was
  pushed: a **webhook** of GitHub to `POST /platform/push` (content type `application/json`, the event
  `push`), signed with `STUDIO_GIT_WEBHOOK_SECRET`. A push to the template's `develop` of one of the
  repos reads them again, in the background; the repo is known by its URL (`git@github.com:org/repo.git`,
  `https://…/org/repo.git`) or, for one cloned from a folder, by the `repo` of its `gitHost`. The webhook
  needs no session - its signature is all it is asked for, and all it can do is make the studio read the
  repos it reads anyway. The studio must be reachable for the Git platform: locally that is a tunnel
  (e.g. `smee`), so there «Neu lesen» is the way. `GET /platform/config` names the last reading
  (`discovery`: `readAt`, `problems`, `push`).

```bash
npm run platform -- test --project democompany-customer --spec <folder of orch-spec> --work termin-filiale \
  --summary "Feld Filiale" --author "Rita RE <re@democompany.ch>"
npm run platform -- continue  --project democompany-customer   # after the fix on the work branch
npm run platform -- cancel    --project democompany-customer
npm run platform -- status    --project democompany-customer   # the status.json orch-spec will read
npm run platform -- hand-over --project democompany-customer
npm run platform -- release   --project democompany-customer   # «Freigeben»
```

Exit 0: ok, 2: the run waits, 1: it did not start, or «Freigeben» failed. It needs `git` and what the commands need (`sbt`,
`scala-cli`, `node`, Docker) - so it runs on the host, not in the image.

| Setting | Default | |
|---|---|---|
| `STUDIO_PROJECTS` | – (the runs are off) | the projects of the company, or where the studio finds them (`discover`) (or `--projects <file>`) - the switch of the buttons in orch-spec; a file that is wrong ends the start |
| `STUDIO_WORKSPACE` | `~/.orch-platform/workspaces` | the clones, worktrees and runs: `<repo>/repo`, `<repo>/work/<project>`, `<repo>/runs/<project>/status.json`, `…/<runId>/<step>.log` |
| `STUDIO_GIT_NAME`, `STUDIO_GIT_EMAIL` | `Orch Studio`, `orch-studio@localhost` | who commits for the studio |
| `STUDIO_GIT_TOKEN` | – | the token of the Git platform for «Übergeben» and «Freigeben» - pull requests of this repo only (with `autoMerge` or `masterPullRequest` also its contents); never in orch-spec, never logged. Without it orch-spec offers neither (the start log says so) |
| `STUDIO_GIT_WEBHOOK_SECRET` | – (no push is taken) | with `discover`: the secret of the webhook - a push it signs reads the repos again (`POST /platform/push`); never logged |

- **Who wins:** first files in memory (the folders of orch-spec and orch-ops, `spec/folder.json`,
  `ops/folder.json`), then the apps - the version the studio is built with, also when the company's
  documentation still has an older copy -, then the company's documentation. The apps never bring
  data of the company (`*.generated.json`, `folder.json`), and with their index `files.txt` only
  the files listed there.
- **Login:** none by default - the server listens on `localhost` only, and whoever reaches it uses
  its AI key. With `STUDIO_AUTH_ISSUER` every path asks for a session and a role, see
  [Login and roles](#login-and-roles-srcauthts). Later the AI per person.
- **License:** Business Source License 1.1, like orch-doc (see `LICENSE`).

## The spec in the studio (`src/spec`)

Besides a local folder and SharePoint, the spec can lie in the studio (P15): everybody works on the same
state, without a folder on their machine. A studio keeps exactly **one** spec - as one folder does: one
`config/model.json`, and every entry (process, service, service orchestration, page) names its project, so
the projects of several companies or of one mono-repo live side by side. orch-spec offers it as a third
storage, «Studio», and reads and writes the files over `/spec/…` - the same files as in a folder
(`config/model.json`, `processes/`, `pages/`, `services/`, …).

- **Per project:** `"spec": "studio"` in `STUDIO_PROJECTS` - the project keeps its spec in the one spec of
  the studio. A project without `spec` stays where it is - in a folder or on SharePoint. Any other value
  ends the start with a line that names the project. `GET /platform/config` names the projects in
  `"studioSpec": {"projects": […]}` - orch-spec shows «Studio» only then; without such a project the
  routes answer 404. Both go by the projects as they are now: with projects from Git (`discover`) a found
  project with `"spec": "studio"` (e.g. from the template) has the spec without a restart - the store is
  then made at the start, also before such a project is found. Where a project's code is (`repo`, `path`,
  `gitHost`, `releaseTag`) stays per project.
- **Where - a setting of the studio:** files in a folder, or Postgres.
  - Files: `STUDIO_SPEC_STORE_DIR` names the folder - it can be the spec folder of a repo as it is
    (`<repo>/<spec>/config/model.json`, …), nothing to migrate. Without it: `<STUDIO_WORKSPACE>/_spec`.
    A folder that is named must exist - also later: gone, the routes answer 500 instead of an empty spec.
    Hidden files and folders (`.git`, `.DS_Store`) and links are no part of the spec - not listed, not
    read, not written (a link could lead out of the folder; checked before each access, best effort).
    The versions (`If-Match`) guard the writes of the studio against each other; another tool that writes
    in the folder meanwhile (a `git checkout`, an editor) is not guarded against - give the studio a folder
    of its own, or one nobody else writes to while it runs.
  - Postgres: `STUDIO_DB_URL` - one table, `orch_spec_file` (a row per file, key `path`), made at the start;
    a database that is not there ends the start. A table of an older studio (with a column `folder`) is
    made anew when it is empty; with rows the start ends with a line that says so - nothing is dropped
    without a word.
  - Both set: the start ends - the one spec is in one place. Text files only, up to 8 MB each.
- **Versions:** `GET /spec/file` answers with the version as `ETag`; `PUT` with `If-Match` writes only over
  that version (409 with `reason: "conflict"` and the `currentVersion` otherwise), with `If-None-Match: *`
  only a new file (409, `reason: "exists"`). So two people do not write over each other - as in a folder.
- **The lock of a run** is the studio's: while a run of a project is open (`running` or `waiting`), a
  write or delete of a file of that project answers 423 - also for whoever did not start the run. What
  belongs to a project: its entries (`processes|pages|services/<name>.json` name their project) and
  what lies next to them; other projects and the shared files (`config/…`) stay free.
- **Roles:** as everywhere - reading needs `spec.view`, writing `spec.edit`. Who wrote a file is kept
  with it (Postgres: `updated_by`).
- **«Ins Studio»** in orch-spec copies the open folder (local or SharePoint) into the spec of the studio:
  every text file, of all its projects. A spec of the studio that has files is only replaced when asked.
  The way back is the export of orch-spec.

| Setting | Default | |
|---|---|---|
| `STUDIO_SPEC_STORE_DIR` | `<STUDIO_WORKSPACE>/_spec` | the folder of the spec in files - e.g. the spec folder of a repo. Not with `STUDIO_DB_URL`. Only used with a project that has `spec` |
| `STUDIO_DB_URL` | – (files) | the Postgres of the spec, `postgres://user:password@host:5432/db` - a secret, never in a file of the repo. Not with `STUDIO_SPEC_STORE_DIR`. Only used with a project that has `spec` |

The tests of the Postgres store run with `STUDIO_TEST_DB_URL` (CI: a Postgres next to the job); without it
they are skipped.

## The documentation from its jar (`src/docs.ts`)

The company publishes its documentation site - the data of orch-doc, the APIs of its projects at their
released versions, the catalog of orch-spec - as a jar of its own: the module `docs` of its company
project, with `./helper.scala publishDocsJar` (a version by time, `2026.1214.073455`), into its repository
like every other artifact. The studio **loads** it from there; nobody pushes anything to the studio:

- **Where:** `STUDIO_SITE_JAR` is the folder of the artifact -
  - a URL in a Maven repository (`https://<repository>/<organisation>/<company>-orchescala-docs`): its
    `maven-metadata.xml` names the versions (Artifactory and Nexus write it), the jar is
    `<version>/<artifact>-<version>.jar`. For a repository that asks: `STUDIO_SITE_JAR_USER` and
    `STUDIO_SITE_JAR_PASSWORD` (https only, never logged);
  - or a folder on disk with a folder per version, e.g. `~/.ivy2/local/<organisation>/<company>-orchescala-docs`
    after `./helper.scala publishDocsJar local` - a company without a repository, the demo.
- **When:** at the start of the studio - it does not wait for the repository: it serves the version it
  unpacked before and looks for a newer one once it listens - and in the step «Doku und Katalog» of «Freigeben». After a release
  from the command line (`npm run platform -- release`), or one of the company's own pipeline, the studio
  has the new documentation with its next start.
- **How:** the newest version (part by part, numbers as numbers; `1.0-SNAPSHOT` is before `1.0`) is unpacked once into
  `<STUDIO_WORKSPACE>/_site/<version>` and served from there - before `STUDIO_SITE_DIR`, after the apps
  of the studio. The site is the jar itself or its folder `site/`; never `META-INF`, never a path out of
  it. The version before is removed.
- **What fails** - the repository does not answer (within 15 seconds for its versions, 2 minutes for a
  jar), a version without a jar, a jar that is no site -
  leaves the studio with what it has: the version before (also after a new start: what is unpacked),
  else `STUDIO_SITE_DIR`. The log says so in one line; in «Freigeben» it is a warning of the status.

## Login and roles (`src/auth.ts`)

OpenID Connect against the identity provider of the company (P9, step 6.5 of the
[plan](https://github.com/z9nai/orch-platform/blob/develop/docs/export-pipeline.md)): the identity broker,
Entra directly, locally a Keycloak - it is a setting. **The studio signs in itself** (Authorization Code
with PKCE, as a client with its secret): the browser only gets a session cookie it cannot read
(`HttpOnly`, `SameSite=Lax`), and no token reaches orch-spec.

- **Two roles**, read from the ID token: `spec.view` reads - the pages, the status of a run, and the
  comment to development in orch-spec -, `spec.edit` does everything else: the runs and the AI. Who
  has `spec.edit` may read too. A page without a session goes to the login and comes back; a call
  answers 401, without the role 403 - with a text for the RE. An account without a role of the studio
  gets a page that says so and offers to sign out.
- **The author of a commit** is who is signed in - not whom the request names.
- **A call that changes something** must come from the studio's own pages (`Origin`).
- **orch-spec** asks `GET /auth/me` and shows who is signed in and the role; with `spec.view` it is
  read only. Its own sign-in (Entra, for a SharePoint folder) is another one and stays.
- **The cookies** carry the port of `STUDIO_PUBLIC_URL` in their names: two studios on one host (8880 and
  8881 on `localhost`) each keep their session. Each login has its own cookie, so two tabs can sign in
  at once.
- **A login that has begun** is kept by the browser, not by the studio: its cookie holds what the answer of
  the provider is checked against, signed with a key of this studio, for 10 minutes. However many logins
  somebody begins, nobody else loses theirs. After a restart a login in progress begins again.
- **The sessions are in memory:** after a restart of the studio everybody signs in again - with the
  session of the provider still there that is one redirect. The roles are those of the sign-in; a
  session lasts `STUDIO_AUTH_SESSION_MINUTES`. More than one instance of the studio needs a shared
  store - not built.
- **The command line** (`npm run platform`) runs on the host and asks for no login.

| Setting | Default | |
|---|---|---|
| `STUDIO_AUTH_ISSUER` | – (no login) | the issuer of the provider, as it names itself in its tokens - the switch. Keycloak: `https://<host>/realms/<realm>`, Entra: `https://login.microsoftonline.com/<tenant>/v2.0`. Its discovery document is read at the first login, not at the start |
| `STUDIO_AUTH_CLIENT_ID` | – (needed) | the client of the studio at the provider. Its redirect URI: `<STUDIO_PUBLIC_URL>/auth/callback`; after the logout the provider comes back to `<STUDIO_PUBLIC_URL>/` |
| `STUDIO_AUTH_CLIENT_SECRET` | – | its secret - never logged. Without one the client is public (PKCE alone) |
| `STUDIO_AUTH_ROLES_CLAIM` | `roles` | where the ID token has the roles: the name of a claim, or a path of claims with dots. Entra: the app roles are in `roles`. Keycloak: a mapper of the client that writes its client roles to `roles` of the ID token - or `resource_access.<client>.roles` with the roles in the ID token |
| `STUDIO_AUTH_SCOPES` | `openid profile email` | |
| `STUDIO_AUTH_SESSION_MINUTES` | `480` | how long a session lasts |
| `STUDIO_PUBLIC_URL` | `http://localhost:<port>` | the address people reach the studio at - the provider answers there, and the cookie belongs to it. A page without a session goes to the login at this address, whatever name it was opened under |

A setting of the login without `STUDIO_AUTH_ISSUER` ends the start - the studio would run open without
a word. With a login `STUDIO_HOST` may be `0.0.0.0`.

## The image

From the root of Orchescala, after the apps are built:

```bash
sbt orchDocClient/bundleDocClient                                  # 04-orch-doc/bundle/orch-doc-site
npm --prefix 06-orch-studio run core                               # 06-orch-studio/core/orch-spec-core.mjs
docker build -f 06-orch-studio/Dockerfile -t orch-studio:local .
```

The company runs it with its folders mounted (the stack `studio/` of orch-platform does it for the
democompany):

```bash
docker run -p 127.0.0.1:8881:8880 \
  -v <company>/00-docs/site:/company/site:ro -e STUDIO_SITE_DIR=/company/site \
  -e STUDIO_AI_ANTHROPIC_API_KEY \
  orch-studio:local
```

| Variable | Default | |
|---|---|---|
| `STUDIO_PORT` | `8880` | next to the gateways of the demo (8889) and the preview (8890); the stack `studio/` of orch-platform maps it to 8881 |
| `STUDIO_HOST` | `localhost` (in the image `0.0.0.0`) | |
| `STUDIO_APPS_DIR` | `apps/` next to `src/` (in the image) | orch-doc, orch-spec and orch-ops as Orchescala builds them |
| `STUDIO_SITE_DIR` | – | the company's documentation as a folder, e.g. `00-docs/site` after `prepareDocs` |
| `STUDIO_SITE_JAR` | – | the company's documentation as the jar it publishes: the URL of the artifact in its repository, or its folder on disk - the newest version wins over `STUDIO_SITE_DIR` |
| `STUDIO_SITE_JAR_USER`, `STUDIO_SITE_JAR_PASSWORD` | – | for a repository that asks (https) |
| `STUDIO_SPEC_DIR`, `STUDIO_OPS_DIR` | – | the folders orch-spec and orch-ops show at the start - the path as the person sees it (a hint only; the spec the studio keeps itself is `STUDIO_SPEC_STORE_DIR`) |
| `STUDIO_SKILLS_DIR` | – | the company's skills, `<task>/<provider>/SKILL.md` |
| `STUDIO_AI_ANTHROPIC_API_KEY` | – (AI off) | the key of the Claude API - the switch of the AI in orch-spec; it stays on the server |
| `STUDIO_AI_ANTHROPIC_WORKSPACE_ID` | – | only if the API asks for it (a key without a workspace) |
| `STUDIO_AI_MODEL` | `claude-opus-5-5` | the model of a skill that names none - whatever orch-spec sends |
| `STUDIO_AI_ANTHROPIC_URL` | `https://api.anthropic.com` | e.g. a gateway of the company |

A wrong setting - also a folder of the company that is set but not there, or a port that is taken -
ends the start with one line that names it. `docker stop` ends the studio at once (SIGTERM).

## Without an image

```bash
npm ci
STUDIO_APPS_DIR=../04-orch-doc/bundle/orch-doc-site STUDIO_SITE_DIR=<company>/00-docs/site npm start
```

`npm run lint` checks the types, `npm test` runs the tests (`node --test`, without a port of the
studio - the Claude API is a fake on a free port). Node runs the TypeScript as it is (type
stripping, Node 22.18 or later) - there is no build.

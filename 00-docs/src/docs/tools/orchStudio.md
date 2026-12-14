# Orch Studio

Orch Studio is the app with which the business side describes an app and brings it to a test
environment: one server that serves Orch Doc, Orch Spec and Orch Ops with the company's documentation,
runs the AI of Orch Spec with the company's key, and runs the merge, build and deploy of a spec on a
branch. It lives in `06-orch-studio` - a TypeScript server on Node 22, shipped as one Docker image for
every company.

> [!NOTE]
> Orch Studio is licensed under the
> [Business Source License 1.1](https://github.com/pme123/orchescala/blob/master/06-orch-studio/LICENSE) -
> unlike the rest of Orchescala (MIT). Non-production use is free; production use needs a license from
> z9nai GmbH. Four years after a version is published, it becomes MIT.

> [!WARNING]
> Orch Studio is a proof of concept: there is no login. The server listens on `localhost` only, and
> whoever reaches it uses its AI key.

## What it serves

| Path | What |
| --- | --- |
| `/site/` | [Orch Doc](orchDoc.md) with the company's documentation (`STUDIO_SITE_DIR`) |
| `/site/spec/` | [Orch Spec](orchSpec.md), with the catalog of the company's documentation |
| `/site/ops/` | [Orch Ops](orchOps.md) |
| `/`, `/spec`, `/ops` | redirect to the paths above |
| `GET /ai/config`, `POST /ai/<task>/turn` | the AI of Orch Spec: whether it is on (never the key), and one turn of the agent for a task |
| `/platform/…` | the runs behind the buttons of Orch Spec: «Auf Testumgebung», «Übergeben», «Freigeben» |

The apps are the version the studio is built with; the company's documentation and its folders for
Orch Spec and Orch Ops are mounted. The studio builds nothing of its own.

## The AI

A task of the AI (e.g. `uiCreator`, `processCreator`, `serviceOrchestrator`) is offered in Orch Spec only
if there is a skill for it: `<skills>/<task>/<provider>/SKILL.md` - its instructions for the model, the
model, the request settings, the allowed tools and limits per turn (steps, corrections, costs). The studio
brings skills for `anthropic` (`skills/`); a company adds or replaces one in its own folder
(`STUDIO_SKILLS_DIR`), which comes first. A task without a skill is refused, and so is a tool the skill
does not allow. The loop of the agent and its tools are the code of Orch Spec (`04-orch-spec/src/core`).
The log has one line per request - skill, model, status, time and tokens - never the content.

## «Auf Testumgebung» - the runs

With projects configured (`STUDIO_PROJECTS`, a JSON file), Orch Spec shows buttons that bring a spec to the
test environment. A run works in a clone of the project's repo in the studio's workspace (never in a
developer's checkout):

1. a work branch `orch-spec/<project>/<work>` from develop
2. the spec merged into the code - `./helper.scala processFromSpec --merge …` - committed and pushed
3. compile and test (`sbt … worker/test`)
4. a release `x.y.z-<runId>` (`./helper.scala publish`) and the company's deploy command
5. the simulations (`sbt simulation/testFull`)

A step that fails makes the run wait: development fixes it on the work branch, and the run goes on.
«Übergeben» opens the pull request of the work branch into develop (GitHub for now, with
`STUDIO_GIT_TOKEN`); «Freigeben» releases the merged work as `x.y.z` and closes it. The runs need `git`,
`sbt`, `scala-cli` and what the company's commands need - so they run on the host, not in the image
(`npm run platform -- test|continue|cancel|status|hand-over|release --project <name>`).

## Run it

Build the image from the root of Orchescala, after the apps are built:

```bash
sbt orchDocClient/bundleDocClient            # the apps: 04-orch-doc/bundle/orch-doc-site
npm --prefix 06-orch-studio run core         # the core of Orch Spec for the agent
docker build -f 06-orch-studio/Dockerfile -t orch-studio:local .
docker run -p 127.0.0.1:8881:8880 \
  -v <company>/00-docs/site:/company/site:ro -e STUDIO_SITE_DIR=/company/site \
  -e STUDIO_AI_ANTHROPIC_API_KEY \
  orch-studio:local
```

Without an image (Node 22.18 or later runs the TypeScript as it is):

```bash
cd 06-orch-studio
npm ci
STUDIO_APPS_DIR=../04-orch-doc/bundle/orch-doc-site STUDIO_SITE_DIR=<company>/00-docs/site npm start
```

| Variable | Default | |
| --- | --- | --- |
| `STUDIO_PORT` | `8880` | |
| `STUDIO_HOST` | `localhost` (in the image `0.0.0.0`) | |
| `STUDIO_APPS_DIR` | `apps/` (in the image) | Orch Doc, Orch Spec and Orch Ops as Orchescala builds them |
| `STUDIO_SITE_DIR` | - | the company's documentation as a folder, e.g. `00-docs/site` after `prepareDocs` |
| `STUDIO_SITE_JAR`, `STUDIO_SITE_JAR_USER`, `STUDIO_SITE_JAR_PASSWORD` | - | the company's documentation as the jar it publishes (`./helper.scala publishDocsJar`): the URL of the artifact in its repository, or its folder on disk. The studio loads the newest version at its start and after a «Freigeben» |
| `STUDIO_SPEC_DIR`, `STUDIO_OPS_DIR` | - | the folders Orch Spec and Orch Ops show at the start |
| `STUDIO_SKILLS_DIR` | - | the company's skills |
| `STUDIO_AI_ANTHROPIC_API_KEY` | - (AI off) | the key of the Claude API - it stays on the server |
| `STUDIO_AI_MODEL` | `claude-opus-5-5` | the model of a skill that names none |
| `STUDIO_AI_ANTHROPIC_URL`, `STUDIO_AI_ANTHROPIC_WORKSPACE_ID` | `https://api.anthropic.com`, - | e.g. a gateway of the company |
| `STUDIO_PROJECTS`, `STUDIO_WORKSPACE` | -, `~/.orch-platform/workspaces` | the projects of the runs - configured one by one, or found in the company's repos with a template (`discover`); without them the buttons are off - and where the runs work |
| `STUDIO_GIT_NAME`, `STUDIO_GIT_EMAIL`, `STUDIO_GIT_TOKEN` | `Orch Studio`, … , - | who commits; the token for «Übergeben» and «Freigeben» |
| `STUDIO_SPEC_STORE_DIR` or `STUDIO_DB_URL` | `<STUDIO_WORKSPACE>/_spec` | the one spec of the studio, for the projects with `"spec": "studio"`: a folder (also the spec folder of a repo as it is) or Postgres |

A wrong setting ends the start with one line that names it. All details are in the
[README of the module](https://github.com/pme123/orchescala/blob/master/06-orch-studio/README.md).

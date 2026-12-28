
![orchescala](00-docs/src/docs/images/orchescala.png)

[![GitHub Workflow Status](https://img.shields.io/github/actions/workflow/status/pme123/orchescala/ci.yml)](https://github.com//pme123/orchescala/actions/workflows/ci.yml)


## Description
See [Documentation](https://pme123.github.io/orchescala/)

For details on Bearer token authentication, see the [Gateway README](06-gateway/README.md#authentication).

Test your DMN tables with the [DMN Tester](04-dmntester-server/README.md) -
`sbt dmnTester` starts it with the examples of this repository.

# Development

## Update Dependencies

Use https://github.com/kitlangton/given

## Security Patches
Every night [security.yml](.github/workflows/security.yml) scans the libraries of `develop` for known
vulnerabilities (CRITICAL / HIGH). If there is a fix in the same major version, it raises the library in
[project/security-patches.txt](project/security-patches.txt) and opens a pull request, on which CI runs all tests.
Merging and releasing stays with you.

The run also scans the latest release: what the applications have today, with the modules that bring a library in. The
report is in the summary of the run and its artifact `security-report`:
`gh run download --name security-report <run id>`.

- **CI is red:** fix it on the branch of the pull request - the next nights only add to it.
- **Only fixed in another major version:** reported under «By hand». Update the library that brings it - or add a line to
  the file, if it works without a change of the code.
- **A finding does not concern us:** add its id to `.trivyignore`, with the reason.

The lines are normal dependencies of the module, so the companies get the patched version through the pom.

### Patch the latest release
If a finding concerns the worker apps, start the workflow with `release`:
```bash
gh workflow run security.yml --ref develop -f release=true
```
It raises the libraries of the latest release, counts up the patch version (1.2.3 -> 1.2.4), runs CI and releases it,
without anything of `develop`. If there is nothing to raise, or a finding with a fix is left, it releases nothing.
If CI is red, there is no tag, and the branch `security/release` shows what does not fit. If only the release fails,
start `release.yml` again on the tag.

Try it locally (needs [Trivy](https://trivy.dev)): `sbt securityLibraries` and
`python3 .github/security/security.py check`.

## Releasing
Just run `./helper.scala VERSION`.

## Local publish

`sbt publishLocal`

## Tests with Docker

`persistencePostgres/test` runs the store against Postgres with [Testcontainers](https://java.testcontainers.org).
Without Docker these tests are ignored locally (on CI they fail).
With [Colima](https://github.com/abiosoft/colima) Testcontainers does not find the Docker socket by itself:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
sbt persistencePostgres/test
```

## Documentation
The pages are markdown files in [00-docs/src/docs](00-docs/src/docs). A small Vite/React app in
[00-docs](00-docs) renders them - see [00-docs/README.md](00-docs/README.md).

Preview:  `cd 00-docs && npm install && npm run dev` - then http://localhost:3020/orchescala/

We use [mdoc](https://scalameta.org/mdoc/) to compile the Scala snippets (` ```scala mdoc `): `sbt docs/mdoc`

## License
This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

Exception: the documentation apps **Orch Doc** (`04-orch-doc`), **Orch Spec** (`04-orch-spec`) and **Orch Ops** (`04-orch-ops`)
- and the `orchescala-orch-doc` artifact built from them - are licensed under the
[Business Source License 1.1](04-orch-doc/LICENSE) by z9nai GmbH: free for non-production use,
production use with a license from z9nai GmbH.
# 04-helper

## CompanyDevHelper
With the `CompanyDevHelper` you can customize  the development process for each project.

```scala 
case object CompanyDevHelper
  extends DevHelper:

lazy val apiConfig: ApiConfig = CompanyApiCreator.apiConfig
lazy val devConfig: DevConfig = CompanyDevConfig.config

end CompanyDevHelper
```
### ApiConfig
Taken from `CompanyApiCreator.apiConfig`, see [CompanyApiCreator](03-api.md#companyapicreator).

### DevConfig
Taken from `CompanyDevConfig.config`, see [CompanyDevConfig](#companydevconfig).

## CompanyDevConfig
The `CompanyDevConfig` is a helper to create the `DevConfig` for the `CompanyDevHelper`.

```scala
object CompanyDevConfig:

    lazy val companyConfig =
      DevConfig(
        ApiProjectConfig(
          projectName = BuildInfo.name,
          projectVersion = BuildInfo.version
        ),
        sbtConfig = companySbtConfig
      )
    
    lazy val config: DevConfig =
      config(ApiProjectConfig())
    
    def config(apiProjectConfig: ApiProjectConfig) =
      DevConfig(
        apiProjectConfig,
        sbtConfig = companySbtConfig,
        //versionConfig = companyVersionConfig,
        //publishConfig = Some(companyPublishConfig),
        //postmanConfig = Some(companyPostmanConfig),
        //dockerConfig = companyDockerConfig
      )

    // the registry, base image and Maven repos of project/ProjectDef.scala
    private lazy val companySbtConfig = SbtConfig(
      reposConfig = ReposConfig.artifactory(
        "mycompany",
        BuildInfo.artifactoryUrl,
        BuildInfo.releaseRepoName,
        BuildInfo.dependencyRepoName
      ),
      dockerRepository = BuildInfo.dockerRepository,
      dockerBaseImage = BuildInfo.dockerBaseImage
    )

    private lazy val companyVersionConfig = CompanyVersionConfig(
      scalaVersion = BuildInfo.scalaVersion,
      orchescalaVersion = BuildInfo.orchescalaV,
      companyOrchescalaVersion = BuildInfo.version,
      // no sbtVersion: the default is the one of orchescala
      otherVersions = Map()
    )
end CompanyDevConfig
```
Here the default values for `DevConfig`:
```scala
case class DevConfig(
  // project configuration taken from the PROJECT.conf
  apiProjectConfig: ApiProjectConfig,
  // additional sbt configuration for sbt generation
  sbtConfig: SbtConfig = SbtConfig(),
  // versions used for generators
  versionConfig: CompanyVersionConfig = CompanyVersionConfig(),
  // If you have a Postman account, add the config here (used for ./helper.scala deploy..)
  postmanConfig: Option[PostmanConfig] = None,
  // Adjust the DockerConfig (used for ./helper.scala deploy../ docker..)
  dockerConfig: DockerConfig = DockerConfig(),
  // If you have a webdav server to publish the docs, add the config here (used in ./helper.scala publish..)
  publishConfig: Option[PublishConfig] = None,
  // general project structure -  do not change if possible -
  modules: Seq[ModuleConfig] = DevConfig.modules,
  // processType to create new BPMN diagrams - default is Camunda 7
  // (the company's default - a project can set its own with `engineType` in its PROJECT.conf)
  bpmnProcessType: BpmnProcessType = BpmnProcessType.C7(),
  // GitLab pipeline config
  pipelineConfig: Option[PipelineConfig] = None
)
```

### SbtConfig
The `sbtConfig` is generated into `project/Settings.scala` of each project by `./helper.scala update` -
so configure it here, in `CompanyDevConfig.scala`, where the update does not touch it.

#### Registry, base image and Maven repos: `project/ProjectDef.scala`
The registry, the base image and the Maven repos of the company are defined in **one place**: the
constants of the company's `project/ProjectDef.scala`. No environment variable is read for them -
only the credentials are: `{COMPANY}_MVN_REPOSITORY_USERNAME` / `_PASSWORD`.

```scala
object ProjectDef {
  // ...
  // docker - the registry the images are pushed to (empty: the one of sbt-native-packager)
  val dockerRepository = "registry.mycompany.com"
  // the base image - empty: the one of orchescala (recommended)
  val dockerBaseImage = ""

  // Maven repos (Artifactory) - without releaseRepoName: no repo (nothing is published)
  val artifactoryUrl = "https://artifactory.mycompany.com/artifactory" // the credentials are for its host
  val releaseRepoName = "releases"
  val dependencyRepoName = "dependencies"

  def additionalBuildInfoKeys = Seq[BuildInfoKey](
    BuildInfoKey("dockerRepository", dockerRepository),
    BuildInfoKey("dockerBaseImage", dockerBaseImage),
    BuildInfoKey("artifactoryUrl", artifactoryUrl),
    BuildInfoKey("releaseRepoName", releaseRepoName),
    BuildInfoKey("dependencyRepoName", dependencyRepoName)
  )
  // ...
}
```
- The build of the `company-orchescala` project reads them directly: `releaseRepo` / `publishTo`
  (`<artifactoryUrl>/<releaseRepoName>`), the credentials for the host of `artifactoryUrl` and - with
  `dockerGatewaySettings` - the `dockerRepository` / `dockerBaseImage` of the gateway image.
- The helper gets them through `BuildInfo`: the generated `CompanyDevConfig` passes them to the
  `SbtConfig` (see above), and `./helper.scala update` writes them as plain values into the
  `project/Settings.scala` of each project.

#### Base image
With an empty `dockerBaseImage` the images are built on the
[orchescala-base-image](https://github.com/pme123/orchescala-base-image): Java 21 on Red Hat UBI 9,
with a health check, a heap limit and the certificates of the company. The build then also sets what
this image needs - its entrypoint, and the port of the health check for the gateway.

> [!IMPORTANT]
> The deployment must provide the CA certificates of the company, else the worker cannot connect to
> internal services (_PKIX path building failed_, no token from the identity provider). Mount them and
> set `EXTRA_CA_CERTS` to the file or directory - `STS_TRUSTSTORE` works as well, see the
> [settings of the image](https://github.com/pme123/orchescala-base-image#settings).

Its version belongs to the orchescala version, together with its digest: so every build gets exactly
this image, even if somebody moved the tag. Both are raised with the security patches. So a new base
image comes with the normal update:
1. Raise orchescala in the company project and release it.
2. Run `./helper.scala update` in the projects - it writes the image into `project/Settings.scala`.

If it is urgent, do not wait for orchescala: set the image with its version in `ProjectDef.scala`,
release the company project and patch the released versions with
[`./helper.scala patch`](../development/projectDev.md#patch). Empty it again with the next orchescala version.

For an image of your own set it the same way, e.g. `registry.mycompany.com/openjdk-21-runtime:1.0.0`.
Then only your `dockerSettings` apply (see below). The build server needs access to `ghcr.io` or a
mirror of it - for a mirror set the whole name of the image. As long as it ends with
`/orchescala-base-image:<version>`, the build sets the entrypoint and the port as well.

> [!WARNING]
> A `dockerEntrypoint := Seq("/opt/sbin/entrypoint.sh")` of your own has no app to start - the container
> stops with _no command to start_. Remove it, the build sets the entrypoint.

The generator creates `ProjectDef.scala` once - a new `./helperCompany.scala init` does not overwrite it.

All of them are plain strings, an empty one means _none_. Without `releaseRepoName` the projects get
the dummy repo (and the company build has no resolver and publishes nowhere) - an error, if
`artifactoryUrl` or `dependencyRepoName` is set (no silent dummy repo).

With a `releaseRepoName`, an empty or invalid `artifactoryUrl` - no `http(s)://<host>/...`, with a query, a fragment or user info (`user:password@`) - fails with an
error naming the constant (a password masked). That is on purpose: the company config reads it, so
every command of the helper stops (with the message, no stack trace), instead of publishing to or
resolving from the dummy repo. The credentials belong in the `..._MVN_REPOSITORY_USERNAME` /
`_PASSWORD` variables, not in a url.

Both repos are on the Artifactory of `artifactoryUrl`, with the same credentials - a dependency repo
on another host is not supported. The dependency repo must not be the release repo (that one is a
resolver already).

The dependency repo gets its own resolver name `Artifactory Realm 2` (the name of the sbt resolver,
not the auth realm) - sbt does not load from two resolvers of the same host with the same name
(_unauthorized_ / _forbidden_).

The generated `.gitlab-ci.yml` routes coursier through the same repos (their urls) and sets
`COURSIER_CREDENTIALS` for the host of `artifactoryUrl` - the pipeline sets only the username and password.

The env names of the credentials are upper case, other characters than letters and digits become
`_` (`acme-bank` → `ACME_BANK_...`).

#### More settings of the images
```scala
private lazy val companySbtConfig = SbtConfig(
  reposConfig = ReposConfig.artifactory(/* see above */),
  dockerRepository = BuildInfo.dockerRepository,
  dockerBaseImage = BuildInfo.dockerBaseImage,
  // further sbt settings of the worker images, after the repository and the base image -
  // e.g. for a base image with its own entrypoint script
  // (the one of orchescala needs none of this)
  dockerSettings = Seq("""dockerEntrypoint := "/opt/sbin/entrypoint.sh" +: dockerEntrypoint.value"""),
  // the gateway is a docker image only with these: its further settings
  // (Some(Seq.empty): only the repository and the base image)
  dockerGatewaySettings = Some(Seq("dockerExposedPorts := Seq(8888)")),
  // the options of `docker build` - generated as `dockerBuildSettings`.
  // OpenShift runs amd64 images only, while Apple Silicon (e.g. Colima) builds arm64 by default -
  // so the platform is fixed (the default). `Seq.empty` builds for the platform of the machine.
  dockerBuildOptions = Seq("--platform", "linux/amd64"),
  // the options of the sbt runs of `./helper.scala publish` - a runner with less memory sets its own.
  // With `-Xmx` also set `-Xss`: else the stack is the 1 MB of Java, too small for the compiler in some projects
  publishSbtOptions = Seq("-J-Xmx3G", "-J-Xss16M")
)
```
Without `dockerBaseImage` the images are built on `SbtConfig.defaultBaseImage`
(the [orchescala-base-image](https://github.com/pme123/orchescala-base-image)) - not on the default of
sbt-native-packager (`openjdk:8`), which is no longer on Docker Hub.

> [!WARNING]
> The default builds **every** image for `linux/amd64` - on an amd64 machine nothing changes, on
> Apple Silicon the images are amd64 from the next `./helper.scala update` on (as OpenShift needs them).
> For arm64 images set `dockerBuildOptions = Seq.empty` (the machine's platform) or your own platform.

`dockerBuildSettings` appends to `dockerBuildOptions` (`++=`) and comes after your `dockerSettings` in
the build - so a `dockerBuildOptions := Seq(...)` of yours keeps the platform. An own `dockerBuildCommand`
replaces the whole command, the platform included - then add `--platform` there yourself.

> [!NOTE]
> `--platform` needs BuildKit, i.e. the `buildx` plugin of the Docker CLI - the legacy builder of
> Docker 29 (e.g. Colima) fails with _does not provide the specified platform (linux/amd64)_.
> With Homebrew the plugin is installed but not linked:
>
> ```
> brew install docker-buildx
> mkdir -p ~/.docker/cli-plugins
> ln -sfn $(brew --prefix)/opt/docker-buildx/bin/docker-buildx ~/.docker/cli-plugins/docker-buildx
> docker buildx version
> ```
> The `RUN` steps of the image are emulated (Rosetta or QEMU, Colima registers both) - no x86_64 VM is needed.

### PipelineConfig
With a `pipelineConfig`, `./helper.scala update` generates the `.gitlab-ci.yml` - for the worker apps and for the
`company-orchescala` project.

#### Security patches: `patch-release`
With `patchRelease` the pipelines release security patches by themselves:

```scala
pipelineConfig = Some(PipelineConfig(
  baseImage = "sbtscala/scala-sbt:...",
  baseProxy = "http://proxy.mycompany.com:8080",
  patchRelease = Some(PatchReleaseConfig(
    runnerTag = "docker", // runners that can run a Docker daemon as a service
    dockerDaemonFlags = Seq("--tls=false"),
    // optional: an issue in the company project with the new versions of the worker apps
    versionsIssue = Some(VersionsIssueConfig(mentions = Seq("@mycompany/developers"), ticketPrefixes = Seq("SHOP")))
  ))
))
```
1. Every night the job `patch-release` of the company project looks for a new **patch** of orchescala and of the base
   image. Is there a **security update**, it raises them, updates the generated files as `./helper.scala update`
   does (also the pipeline itself), runs the tests and releases the next patch version.
   A security update has the section `### Security` in the changelog of
   [orchescala](https://github.com/pme123/orchescala/blob/master/CHANGELOG.md) or of the
   [base image](https://github.com/pme123/orchescala-base-image/blob/main/CHANGELOG.md), in one of the versions that are new.
   After a normal update nothing happens: the apps get it with their next release, or by hand.
2. Then it starts `patch-release` in all worker apps of `apiConfig` that have this job on `develop` - three at a time, the variable `APPS_PARALLEL` changes that. The limit counts for all pipelines of the company project together.
   An app takes the newest company project; the versions of the other apps it uses stay as they are.
3. With `versionsIssue`, the job `versions-issue` then opens an issue in the company project, also if some apps failed:
   the worker versions as they are in `VERSIONS.conf`, the processes that changed since production (the files in
   `src/main/resources/camunda`, `camunda8` and `operaton`), the apps that were not
   released, what was fixed for security, and a checkbox for each environment. GitLab sends a mail to everybody in `mentions`.
   With `ticketPrefixes`, the Jira tickets that are new since production are next to each worker version. They come from the
   CHANGELOG of the app, the versions in production from `VERSIONS.conf` (`VERSIONS_PREVIOUS.conf`, as long as
   `released = false` in `CONFIG.conf`). The comments of `VERSIONS.conf` are not taken over.

A release stops, if
- orchescala or the company project has a new **minor** version - raise it by hand, the apps in their order.
- there are commits on `develop` that are not released yet.

A job that failed for another reason, e.g. a lost connection: _Retry_ of the job. It goes on from the commit it has pushed
before. If somebody else has pushed to `develop` in the meantime, start a new pipeline on `develop`.

At night the job of the company project is also red, if there is a security update only in a newer **minor** version: it is
not raised automatically, but should not stay unnoticed. The same if a changelog cannot be read.

To set up in GitLab:
- `PATCH_TOKEN`: a group access token (`write_repository`, Maintainer), as a CI variable of the group - masked and protected.
- `ISSUE_TOKEN`: only with `versionsIssue`, a project access token of the company project (`api`, Reporter), as a CI variable
  of this project - masked and protected.
- The variables with the credentials of the documentation (`publishConfig`), if there is one.
- `develop` and `master` of every project: protected branches the Maintainers may push to.
- A pipeline schedule on `develop` of the company project - its owner has to be Maintainer of all worker apps.

By hand: _New pipeline_ on `develop`, then start the job - it takes every new patch, also without a security update. In the company project, `START_APPS` = `true` in the form starts the apps
also if there is nothing new. On another branch it is a rehearsal and releases nothing.

#### Release by hand in GitLab: `release-prepare`, `release-publish`
With `patchRelease` a project can also be released in GitLab, instead of `./helper.scala publish` on your machine - only
from `develop`:

1. _New pipeline_ on `develop` with the `RELEASE_TYPE` `patch`, `minor` or `major`.
2. The job `release-prepare` runs the tests. Are they green, it creates a merge request
   _Release 1.2.4 (last release: 1.2.3)_ with the CHANGELOG from the commits, and assigns it to you.
3. Adjust the CHANGELOG in the merge request, if needed.
4. The **merge releases** the version: the job `release-publish` runs `./helper.scala publish` - the libraries, the image, the
   docs, the tag and `master`. It runs the tests again only with `publish` (see below), if there is newer code than the one
   that was tested. Do not squash: the check for newer commits needs the commit of the draft, without
   it the job stops.

No release? Close the merge request and delete its branch - `develop` is not changed.

- A release that failed: _Retry_ of the job. If there are new commits on `develop` in the meantime, start a pipeline with the
  `RELEASE_TYPE` `publish` - it releases the newest version of the CHANGELOG.
- It failed during the upload of the libraries? Then a part of them can be there already, and the next try refuses the
  version. The log lists them: remove them in the repository before.
- Nothing started after the merge? Without a merge commit (fast-forward), a changed CHANGELOG has another message than the
  one the job starts with. Start a pipeline with `publish`.
- Commits that came to `develop` after the draft stop the release: they have no entry in the CHANGELOG. Add them, then
  start a pipeline with `publish`.
- It releases what is on `develop`, it does not raise any versions. The company project does not start the apps with it:
  start its pipeline with `START_APPS` = `true` and the `RELEASE_TYPE` `none` for that, then the job `patch-release`.
- **The form _New pipeline_ starts with the default branch of the project, often `master`: change it to `develop`.** A link can do
  that: `.../-/pipelines/new?ref=develop&var[START_APPS]=true`.

It needs the same runner and variables as `patch-release`, and never runs at the same time.

A release does not scan and test the same code again and again:

| Pipeline | `worker-test` | Scans |
|---|---|---|
| form with a `RELEASE_TYPE` | - | - |
| branch `release/1.2.4` | - | only the secret detection |
| its merge to `develop` | - (tested by `release-prepare`) | all |
| commit with the next version, tag | no pipeline | no pipeline |
| `master` after a release of the pipeline | - | all |

All other pushes are tested and scanned as before.

The scripts of all these jobs are generated in the folder `.gitlab`.

## CompanyOrchescalaDevHelper
The `CompanyOrchescalaDevHelper` is a helper dedicated for the `company-orchescala` project.

See [Development](development.md).

```scala
object CompanyOrchescalaDevHelper
  extends DevCompanyOrchescalaHelper:

lazy val apiConfig: ApiConfig = CompanyApiCreator.apiConfig
  .copy(
    basePath = os.pwd / "00-docs",
    tempGitDir = os.pwd / os.up / os.up / "git-temp"
  )

lazy val engineConfig: EngineConfig = CompanyEngineC7Config.engineConfig
lazy val devConfig: DevConfig       = CompanyDevConfig.companyConfig

end CompanyOrchescalaDevHelper
```

### apiConfig
The `apiConfig` is taken from `CompanyApiCreator.apiConfig` and can be customized.
The `basePath` and the `tempGitDir` must be adjusted, as `company-orchescala` 
has a different file structure, compared to a project.

### engineConfig
The `EngineConfig` of the company's first engine (`CompanyEngine{C7,C8,Op}Config`).

### devConfig
`CompanyDevConfig.companyConfig` - a `DevConfig` with the name and version of the `company-orchescala` project.
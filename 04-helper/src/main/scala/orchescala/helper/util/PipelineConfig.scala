package orchescala.helper.util

import sttp.tapir.Schema.annotations.description

case class PipelineConfig(
    // GitLab CI configs
    @description("The base image the pipeline runs in GitLab.")
    baseImage: String,
    @description(
      "The base proxy url for the pipeline to access the internet. If not set, the pipeline will not use a proxy."
    )
    baseProxy: String,
    @description(
      "The Env Variable of the Library Repo User (Artifactory). Default is '{COMPANY}_MVN_REPOSITORY_USERNAME'."
    )
    companyMVNUserEnv: Option[String] = None,
    @description(
      "The Env Variable of the Library Repo Password (Artifactory). Default is '{COMPANY}_MVN_REPOSITORY_PASSWORD'."
    )
    companyMVNPasswordEnv: Option[String] = None,
    @description(
      "The job that releases security patches by itself (`patch-release`). If not set, the pipeline has no such job."
    )
    patchRelease: Option[PatchReleaseConfig] = None
)

/** The job `patch-release`: the company project looks every night (pipeline schedule) for a new
  * patch of orchescala and of the base image, releases itself and starts the job in the worker apps.
  *
  * Needs in GitLab: the CI variable `PATCH_TOKEN` - a group access token (`write_repository`,
  * Maintainer), masked and protected - and `develop` and `master` as protected branches the
  * Maintainers may push to.
  */
case class PatchReleaseConfig(
    @description(
      "The tag of the runners that can run a Docker daemon as a service (`docker:dind`). They reach the internet without a proxy."
    )
    runnerTag: String,
    @description("The flags of the Docker daemon, e.g. `--registry-mirror=..` of these runners.")
    dockerDaemonFlags: Seq[String] = Seq("--tls=false"),
    @description("The image of the job: with git, curl, Java and sbt. The job installs docker, coursier and the Scala CLI.")
    image: String = "sbtscala/scala-sbt:graalvm-community-21.0.2_1.12.2_3.8.1",
    @description("The image of the Docker daemon.")
    dockerImage: String = "docker:29-dind",
    @description("The timeout of the job.")
    timeout: String = "45 minutes",
    @description(
      "Only in the company project: after the apps, an issue lists their new versions. If not set, there is no issue."
    )
    versionsIssue: Option[VersionsIssueConfig] = None
)

/** The issue with the new versions of the worker apps, for the config of the environments.
  *
  * Needs in GitLab: the CI variable `ISSUE_TOKEN` of the company project - a project access token
  * (`api`, Reporter), masked and protected.
  */
case class VersionsIssueConfig(
    @description("Who is informed with the issue, e.g. `@acme/developers` - GitLab sends them a mail.")
    mentions: Seq[String] = Seq.empty,
    @description(
      "The prefixes of the Jira tickets, e.g. `SHOP` for `SHOP-123`: the tickets that are new since production are next to " +
        "the version of the app, from its CHANGELOG. If not set, there are no tickets."
    )
    ticketPrefixes: Seq[String] = Seq.empty
):
  // they are part of a regular expression in versions-issue.sh
  ticketPrefixes.foreach: p =>
    require(p.matches("[A-Z][A-Z0-9_]*"), s"ticketPrefixes: '$p' is no key of a Jira project, e.g. SHOP")
end VersionsIssueConfig

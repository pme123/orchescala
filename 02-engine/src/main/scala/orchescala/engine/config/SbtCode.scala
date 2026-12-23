package orchescala.engine.config

import java.util.Locale

/** Pieces of the sbt code the helper generates (`project/Settings.scala`) - shared, so every
  * generator escapes and names the same way.
  */
object SbtCode:

  // public: the generated company build trims its url with it as well (CompanySbtGenerator)
  val trailingSlashes = "/+$"
  // the host of an authority `user@host:port` - for a host that java.net.URI does not accept as
  // one (e.g. with `_`, then `getHost` is null) - the generated company build uses it as well
  val authorityToHost = "^.*@|:[0-9]*$"
  // the name of a repo - one segment of the url: no `/`, `..`, `%`, spaces or control characters.
  // Public: the generated company build checks its release repo with it as well.
  val repoNamePattern = "[A-Za-z0-9][A-Za-z0-9._-]*"
  val repoNameRule    = "letters, digits and . _ -, starting with a letter or digit"

  /** The message if `value` is no single repo name - empty is none, no error. */
  def repoNameError(name: String, value: String): Option[String] =
    Option.when(value.nonEmpty && !value.matches(repoNamePattern))(
      s"$name must be one repo name - $repoNameRule: '$value'"
    )
  // everything up to the last `@` (after the scheme, if there is one) - user info may have a
  // password, also one with a `/`, or a url without `//`
  private val userInfo            = "^([a-zA-Z][a-zA-Z0-9+.-]*://)?.*@"
  private val userInfoMasked      = "$1***@"

  /** A Scala string literal of `value` - quotes and backslashes escaped. */
  def literal(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

  /** A url without spaces around and without the slashes at the end. */
  def trimUrl(url: String): String = url.trim.replaceAll(trailingSlashes, "")

  /** A url for a message - the user info masked: the part up to the last `@` becomes `***@`. */
  def maskUserInfo(url: String): String = url.replaceAll(userInfo, userInfoMasked)

  /** The prefix of the env variables of a company: upper case (independent of the locale), every
    * character other than a letter or digit as `_` - e.g. `acme-bank` -> `ACME_BANK`.
    */
  def companyEnvPrefix(companyName: String): String =
    companyName.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "_")

  /** The env variable `{COMPANY}_{suffix}`, e.g. `ACME_MVN_REPOSITORY_USERNAME`. */
  def companyEnvName(companyName: String, suffix: String): String =
    s"${companyEnvPrefix(companyName)}_$suffix"

  /** The start of a Scala identifier: lower case, only letters and digits - prefixed with `repo`
    * if that is empty or starts with a digit (`3m` -> `repo3m`).
    */
  def identifier(name: String): String =
    val id = name.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "")
    if id.isEmpty || id.head.isDigit then s"repo$id" else id

end SbtCode

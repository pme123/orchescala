package orchescala.helper.dev.update.merge

/** The examples and mocks of a ServiceTask are the developer's: Orch Spec only knows the type of
  * the bodies, not the mock a service needs (`mock201` with its `Location` header).
  *
  * So before the merge the export takes from the code - as long as the type of the body
  * (`type ServiceIn = …`, `type ServiceOut = …`) is the same in both:
  *   - `object ServiceIn` and `object ServiceOut` as they are
  *   - in `example` and `exampleMinimal` the arguments `ServiceOut.…` (the mock) and `ServiceIn.…`
  *
  * With another type of the body the export's stay: the example has to follow the type.
  */
object ServiceExamples:

  def keep(code: String, spec: String): String =
    val c = code.split("\n", -1).toSeq
    val s = spec.split("\n", -1).toSeq
    if !c.exists(isAlias(_, "ServiceOut")) || !s.exists(isAlias(_, "ServiceOut")) then spec
    else
      val unchanged = Names.filter(n => alias(c, n).nonEmpty && alias(c, n) == alias(s, n))
      val arguments = Seq("example", "exampleMinimal").foldLeft(s): (lines, member) =>
        (block(lines, _.trim == s"lazy val $member ="), block(c, _.trim == s"lazy val $member =")) match
          case (Some((from, until)), Some((cFrom, cUntil))) =>
            val ofCode = c.slice(cFrom, cUntil)
            lines.zipWithIndex.map: (line, i) =>
              val kept = unchanged.collectFirst:
                case n if i >= from && i < until && line.trim.startsWith(s"$n.") => ofCode.filter(_.trim.startsWith(s"$n."))
              kept match
                case Some(Seq(one)) if only(lines.slice(from, until), line) => one
                case _                                                     => line
          case _                                            => lines
      unchanged.foldLeft(arguments): (lines, name) =>
        (block(lines, _.trim == s"object $name:"), block(c, _.trim == s"object $name:")) match
          case (Some((from, until)), Some((cFrom, cUntil))) => lines.take(from) ++ c.slice(cFrom, cUntil) ++ lines.drop(until)
          case _                                            => lines
      .mkString("\n")
  end keep

  private val Names = Seq("ServiceIn", "ServiceOut")

  private def isAlias(line: String, name: String) = line.trim.startsWith(s"type $name =")

  private def alias(lines: Seq[String], name: String): String =
    lines.find(isAlias(_, name)).map(_.filterNot(_.isWhitespace)).getOrElse("")

  // the only argument of its kind (`ServiceOut.…`) in the member
  private def only(member: Seq[String], line: String): Boolean =
    val prefix = line.trim.takeWhile(_ != '.')
    member.count(_.trim.startsWith(s"$prefix.")) == 1

  private def indent(line: String) = line.takeWhile(_ == ' ').length

  /** From the head to the end of its body (exclusive): the next line of its level - its `end X` belongs to it. */
  private def block(lines: Seq[String], head: String => Boolean): Option[(Int, Int)] =
    val from = lines.indexWhere(head)
    Option.when(from >= 0):
      val level = indent(lines(from))
      val next  = lines.indexWhere(l => l.trim.nonEmpty && indent(l) <= level, from + 1)
      val until =
        if next < 0 then lines.size
        else if lines(next).trim.startsWith("end ") then next + 1
        else
          // the blank lines before the next part are not the block's
          next - lines.slice(from, next).reverse.takeWhile(_.isBlank).size
      from -> until
end ServiceExamples

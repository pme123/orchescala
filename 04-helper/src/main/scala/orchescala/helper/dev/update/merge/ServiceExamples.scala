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
    if sameApiTrait(code, spec) then code else keepExamples(code, spec)

  /** The super trait of an API (`object ClientV1` and `trait ClientV1 extends …Dsl`) says the same
    * in the code and in the export - label, version, description and URL: the code stays as it is,
    * also in an older form (`description = Some(…)`, the version in the trait).
    */
  private[merge] def sameApiTrait(code: String, spec: String): Boolean =
    def isApiTrait(text: String) = ApiTrait.findFirstIn(text).nonEmpty
    isApiTrait(code) && isApiTrait(spec) && onlyApiTrait(code) && onlyApiTrait(spec) &&
    Seq("serviceLabel", "serviceVersion", "description", "externalUrl").forall(n => apiValue(code, n) == apiValue(spec, n))

  // nothing but the object and its trait: with more in the file (a class, a type) it is merged as any other
  private def onlyApiTrait(text: String): Boolean =
    TopLevel.findAllMatchIn(text).map(_.group(1)).toSeq.sorted == Seq("object", "trait")

  private val TopLevel = """(?m)^(?:(?:private|protected|final|lazy|inline|opaque|sealed|abstract|case)\s+)*(val|def|var|given|type|object|class|trait|enum)\s""".r

  private val ApiTrait = """(?m)^trait\s+\w+\s*\n?\s*extends\b.*Dsl\b""".r

  // the text a value of the super trait is set to - a reference (`= ClientV1.serviceLabel`) is none;
  // a value the file does not set is empty, as an empty text
  private def apiValue(text: String, name: String): String =
    val Value = s"""(?s)\\b(?:val|def)\\s+$name\\b[^=\\n]*=\\s*(?:Some\\s*\\(\\s*)?(?:s?\"\"\"(.*?)\"\"\"|"((?:[^"\\\\\\n]|\\\\.)*)")""".r
    Value.findFirstMatchIn(text).map: m =>
      Option(m.group(1)) match
        case Some(block) => block.linesIterator.map(_.replaceFirst("""^\s*\|""", "").stripTrailing).mkString("\n").trim
        case None        => m.group(2).trim
    .getOrElse("")

  private def keepExamples(code: String, spec: String): String =
    val c = code.split("\n", -1).toSeq
    keepArguments(c, keepTasks(c, spec.split("\n", -1).toSeq))

  /** `example` and `exampleMinimal` of the service as the code writes them
    * (`in = In.Create.example.asInstanceOf[In]`, `.withEnumInExamples(a, b)`), as long as they say
    * what the export's say: the same bodies, an In and an Out where the export has one, and every
    * case of an enum the export names.
    */
  private def keepTasks(c: Seq[String], s: Seq[String]): Seq[String] =
    // only in the file of a service: it names the type of a body
    if Names.forall(n => alias(c, n).isEmpty) || Names.exists(n => alias(c, n) != alias(s, n)) then s
    else
      Seq("example", "exampleMinimal").foldLeft(s): (lines, member) =>
        (block(lines, isTask(member)), block(c, isTask(member))) match
          case (Some((from, until)), Some((cFrom, cUntil))) =>
            val ofSpec = lines.slice(from, until).mkString("\n")
            val ofCode = c.slice(cFrom, cUntil).mkString("\n")
            // the cases the code names in either member: the worker knows them from the example
            val named  = Seq("example", "exampleMinimal").flatMap(m => block(c, isTask(m))).flatMap((a, b) => cases(c.slice(a, b).mkString("\n"))).toSet
            // an In or an Out of its own in both or in neither (`in = ServiceIn.example` is none)
            val same   = Seq("""\bin\s*=\s*In\b""", """\bout\s*=\s*Out\b""").forall(n => n.r.findFirstIn(ofSpec).nonEmpty == n.r.findFirstIn(ofCode).nonEmpty) &&
              cases(ofSpec).subsetOf(named)
            if same then lines.take(from) ++ c.slice(cFrom, cUntil) ++ lines.drop(until) else lines
          case _                                            => lines

  // the cases of the In and the Out a member names: `In.Create.example` -> `In.Create`
  private def cases(member: String): Set[String] =
    CaseExample.findAllMatchIn(member).map(m => s"${m.group(1)}.${m.group(2)}").toSet

  private val CaseExample = """\b(In|Out)\.(`[^`]+`|\w+)\.example""".r

  private def keepArguments(c: Seq[String], s: Seq[String]): String =
    if !c.exists(isAlias(_, "ServiceOut")) || !s.exists(isAlias(_, "ServiceOut")) then s.mkString("\n")
    else
      val unchanged = Names.filter(n => alias(c, n).nonEmpty && alias(c, n) == alias(s, n))
      val arguments = Seq("example", "exampleMinimal").foldLeft(s): (lines, member) =>
        (block(lines, isTask(member)), block(c, isTask(member))) match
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
  end keepArguments

  // `lazy val example =` of the service object itself, with or without its type - not the one of a class in it
  private def isTask(member: String)(line: String) = line.matches(s"  lazy val $member(?:\\s*:[^=]+)?\\s*=\\s*")

  private val Names = Seq("ServiceIn", "ServiceOut")

  // also aligned: `type ServiceIn  = NoInput`
  private def isAlias(line: String, name: String) = line.trim.matches(s"type\\s+$name\\s*=.*")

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

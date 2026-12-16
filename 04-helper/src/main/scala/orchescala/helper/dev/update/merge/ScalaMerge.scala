package orchescala.helper.dev.update.merge

import orchescala.helper.dev.update.OrchSpecImports

/** The merge of a generated Scala file into the code - by structure, and the code is the basis.
  *
  * Both files are split by their indentation into their parts: classes, objects, the cases of an
  * enum and the members (`val`, `def`, `given`, `type`) - each with its doc comment and annotations.
  * Then, part by part:
  *
  * | the part                       | in the result                                                  |
  * |--------------------------------|----------------------------------------------------------------|
  * | the imports                    | those of the code, the ones of the spec it does not cover added |
  * | a class, object, enum in both  | the head (parameters, `extends`) of the spec, the body merged   |
  * | a member or case in both       | the spec's - the code's when the spec has a placeholder there   |
  * |                                | (`???`, a `TODO`): that is the developer's to implement         |
  * | only in the spec               | added - after the part it follows in the spec                   |
  * | a member only in the code      | stays - it is implementation                                    |
  * | a class, object, case or a     | stays - and is `removable`: the caller asks whether it goes     |
  * | declared field (`def x: T`, the |                                                                 |
  * | shared field of an enum) only  |                                                                 |
  * | in the code                    |                                                                 |
  *
  * What differs only in its form (indentation, line breaks) stays as the code has it.
  *
  * No parser: it reads the code as the generator writes it and a developer extends it - every
  * definition on a line of its own, a body indented deeper than its head, ending at the next line
  * of its level (or its `end X`). Known are `class`, `trait`, `enum`, `object`, `case`, `val`,
  * `var`, `def`, `given`, `type`, `extension`, `import` and `export`, each after modifiers and annotations; a
  * head over several lines (parameters, `extends`/`with`/`derives`) belongs to it. Another line of
  * a level continues the definition before it.
  */
object ScalaMerge:

  /** @param text      the code with what the spec generates - what only the code has stays
    * @param removable the classes, objects and cases only the code has (`Out.Legacy`) - in `text`
    * @param without   `text` without them
    * @param kept      the classes and objects only the code has that are kept because something
    *                  still uses them (see `stillUsed`) - nobody is asked, the report names them
    */
  case class Result(text: String, removable: Seq[String], without: String, kept: Seq[String] = Seq.empty)

  def merge(code: String, spec: String): Result =
    val c                    = code.split("\n", -1).toSeq
    val s                    = casePerLine(c, spec.split("\n", -1).toSeq)
    val (_, candidates)      = file(c, s, drop = false, keep = Set.empty)
    // what the merge leaves without any of them - the code that surely stays
    val (bare, _)            = file(c, s, drop = true, keep = Set.empty)
    val keep                 = stillUsed(c, s, bare, candidates)
    val (text, removable)    = file(c, s, drop = false, keep)
    val (without, _)         = file(c, s, drop = true, keep)
    Result(text.mkString("\n"), removable.map(_.name), without.mkString("\n"), candidates.map(_.name).filter(keep).distinct)

  /** A part only the code has: its qualified name, its own name, kind and lines. */
  private case class Gone(name: String, own: String, kind: Kind, from: Int, until: Int)

  /** The classes and objects only the code has that something still uses - the spec (a field typed
    * `InfoDmn.Behavior`, a case `DATA: Docs.Contract.Data`), the code that stays or another of
    * them that is used (`Data` uses `Rec`): the spec refers to
    * them from the catalog and does not generate them - they stay, nobody is asked.
    *
    * By the simple name (`Data`), not the path: a `Data` of another object, a local value or a
    * parameter of that name keeps it too. That errs on the side of keeping - a class that goes
    * would break the build, one that stays only waits to be removed by hand.
    */
  private def stillUsed(c: Seq[String], s: Seq[String], bare: Seq[String], gone: Seq[Gone]): Set[String] =
    val types  = gone.filter(g => g.kind == Kind.Type || g.kind == Kind.Obj)
    if types.isEmpty then Set.empty
    else
      // what is used, and what it uses in turn - until nothing more is added
      @scala.annotation.tailrec
      def kept(used: Set[String], keep: Set[Gone]): Set[Gone] =
        val next = types.filter(g => !keep(g) && used(g.own))
        if next.isEmpty then keep
        else kept(used ++ next.flatMap(g => referenced(c.slice(g.from, g.until))), keep ++ next)
      kept(referenced(s) ++ referenced(bare), Set.empty).map(_.name)

  // the names the lines use - not the ones they define (`object In:`, `type In = NoInput`)
  private def referenced(lines: Seq[String]): Set[String] =
    val text = withoutComments(lines).replaceAll(s"""\\b(?:class|trait|enum|object|type)\\s+$ident""", "")
    s"""`[^`]+`|[A-Za-z_]\\w*""".r.findAllIn(text).toSet

  /** A list of cases of the spec (`case a, b, c`) as one case per line where the code writes them
    * so - each case is then found in the code, a new one comes as a line of its own.
    */
  private def casePerLine(c: Seq[String], s: Seq[String]): Seq[String] =
    // per enum: another enum of the file may write its cases another way
    val ofCode = c.zip(enumOf(c)).collect { case (l, Some(e)) => e -> l }.groupMap(_._1)(_._2)
    if !c.exists(LoneCase.matches) then s
    else
      s.zip(enumOf(s)).flatMap:
        case (CaseList(indent, list), Some(e)) =>
          val lines         = ofCode.getOrElse(e, Seq.empty)
          val alone         = lines.collect { case LoneCase(_, n) => n }.toSet
          // the code has lists too (`case a` and `case b, c`): what it lists stays a list
          val listed        = lines.exists(l => start(l.trim).exists(_._3 == caseListKey))
          val names         = list.split(",").toSeq.map(_.trim)
          val (lone, other) = if alone.isEmpty then (Seq.empty, names) else if listed then names.partition(alone) else (names, Seq.empty)
          lone.map(n => s"${indent}case $n") ++ Option.when(other.nonEmpty)(s"${indent}case ${other.mkString(", ")}")
        case (l, _)                            => Seq(l)

  // per line the enum it is in - by indentation: up to the next line that is not deeper than `enum X:`
  private def enumOf(lines: Seq[String]): Seq[Option[String]] =
    lines.scanLeft(Option.empty[(String, Int)] -> Option.empty[String]):
      case ((current, _), l) =>
        val still = current.filter((_, indent) => l.isBlank || indentOf(l) > indent)
        l match
          case EnumLine(indent, n) => Some(n -> indent.length) -> None
          case _                   => still                    -> still.map(_._1)
    .tail.map(_._2)

  /** @param names the classes and objects of a file Orch Spec does not give (any more)
    * @param rest  the file without them - None when nothing else is in it (only the package, the
    *              imports and comments): the file can go
    */
  case class Orphaned(names: Seq[String], rest: Option[String])

  /** What goes of a file Orch Spec does not give: its classes and objects - not what else is in it
    * (top-level `def`s, `given`s, extensions): with that the file stays, without them.
    */
  def orphaned(code: String): Orphaned =
    val c             = code.split("\n", -1).toSeq
    val first         = firstPart(c)
    val (body, gone)  = level(c, first, c.size, 0, Seq.empty, 0, 0, 0, "", drop = true, keep = Set.empty)
    val code_         = body.map(_.trim).filterNot(l => l.isEmpty || isAttachment(l))
    // the gap before a class that goes stays with the header
    Orphaned(gone.map(_.name), Option.when(code_.nonEmpty)((c.take(first) ++ body.dropWhile(_.isBlank)).mkString("\n")))

  /** Code in the form it reads: indented with blanks, no class, object or extension with a body in
    * braces. Otherwise the caller merges it as text.
    */
  def readable(code: String): Boolean =
    val lines  = code.split("\n", -1).toSeq
    val inside = continued(lines)
    !lines.indices.exists: i =>
      val l = lines(i)
      !inside(i) && (l.takeWhile(_.isWhitespace).contains('\t') ||
        l.trim.endsWith("{") && start(l.trim).exists((kind, name, _) => kind == Kind.Type || kind == Kind.Obj || name == "extension"))

  /** The brackets close - `(`, `[`, `{` outside strings, characters and comments; what the merge
    * writes is checked with it.
    */
  def balanced(code: String): Boolean =
    val pairs = Map(')' -> '(', ']' -> '[', '}' -> '{')
    @annotation.tailrec
    def go(i: Int, open: List[Char]): Boolean =
      if i >= code.length then open.isEmpty
      else if code.startsWith("//", i) then go(code.indexOf('\n', i) match { case -1 => code.length; case j => j }, open)
      else if code.startsWith("/*", i) then go(commentEnd(code, i + 2, 1), open)
      else if code.startsWith("\"\"\"", i) then go(code.indexOf("\"\"\"", i + 3) match { case -1 => code.length; case j => j + 3 }, open)
      else if code(i) == '"' then go(stringEnd(code, i + 1), open)
      else if code(i) == '\'' && i + 2 < code.length && code(i + 2) == '\'' then go(i + 3, open)
      else if "([{".contains(code(i)) then go(i + 1, code(i) :: open)
      else if pairs.contains(code(i)) then open.headOption.contains(pairs(code(i))) && go(i + 1, open.tail)
      else go(i + 1, open)
    go(0, Nil)

  // the index after the `*/` closing a (nested) block comment
  @annotation.tailrec
  private def commentEnd(code: String, i: Int, depth: Int): Int =
    if i >= code.length then code.length
    else if code.startsWith("*/", i) then (if depth == 1 then i + 2 else commentEnd(code, i + 2, depth - 1))
    else if code.startsWith("/*", i) then commentEnd(code, i + 2, depth + 1)
    else commentEnd(code, i + 1, depth)

  /** Equal but for blanks and line breaks. */
  def sameStructure(a: String, b: String): Boolean = compact(a) == compact(b)

  // ── the parts ───────────────────────────────────────────────────────────────────────────

  private enum Kind:
    case Type, Obj, Case, Member

  /** A part from `from` (its doc comment and annotations) to `until` (exclusive, its last code
    * line); `at` is the line that defines it.
    */
  private case class Part(kind: Kind, name: String, key: String, from: Int, at: Int, until: Int)

  private val mods       =
    """(?:(?:override|private|protected|final|implicit|lazy|sealed|abstract|inline|transparent|open|opaque|case)(?:\[[\w.]+\])?\s+)*"""
  // a name, also one in backticks (`Letter-A`)
  private val ident      = """(?:\w+|`[^`]+`)"""
  private val TypeStart  = s"""$mods(?:class|trait|enum)\\s+($ident).*""".r
  private val ObjStart   = s"""$mods(?:object)\\s+($ident).*""".r
  // a list of cases may go on in the next lines (`case a, b,` ⏎ `c`)
  private val CaseStart  = s"""case\\s+($ident(?:\\s*,\\s*$ident)*)\\s*,?\\s*(?:\\(.*|extends\\b.*|:.*|//.*)?""".r
  private val caseListKey = "case (list)"
  private val EnumLine    = s"""(\\s*)(?:(?:private|protected|final)\\s+)*enum\\s+($ident).*""".r
  private val LoneCase   = s"""(\\s*)case\\s+($ident)\\s*(?://.*)?""".r
  private val CaseList   = s"""(\\s*)case\\s+($ident(?:\\s*,\\s*$ident)+)\\s*""".r
  private val ValStart   = s"""$mods(?:val|var|def)\\s+($ident).*""".r
  private val GivenStart = s"""$mods(?:given)\\s+(?:\\w+\\s*:\\s*)?(.+?)\\s*(?:=|\\bwith\\b).*""".r
  private val AliasStart = s"""$mods(?:type)\\s+(\\w+).*""".r
  private val ExtStart   = """extension\b\s*(.*?):?""".r
  private val ImportLine = """import\s+(.+)""".r
  private val ExportLine = """export\s+(.+)""".r
  // `@description("…") def x` - the definition behind annotations on its line; an annotation
  // whose arguments do not end on the line is one alone
  private def definition(trimmed: String): String =
    if !trimmed.startsWith("@") then trimmed
    else
      val name = trimmed.drop(1).takeWhile(ch => ch.isLetterOrDigit || ch == '_' || ch == '.')
      val rest = trimmed.drop(1 + name.length)
      val next = if rest.startsWith("(") then argumentsEnd(rest).map(rest.drop) else Some(rest)
      next match
        case Some(r) if name.nonEmpty && r.nonEmpty && r.head.isWhitespace && r.trim.nonEmpty => definition(r.trim)
        case _                                                                               => trimmed

  // the index after the `)` closing the `(` at 0 - outside strings; None when it is not on the line
  private def argumentsEnd(s: String): Option[Int] =
    @annotation.tailrec
    def go(i: Int, depth: Int, inString: Boolean): Option[Int] =
      if i >= s.length then None
      else
        val ch = s(i)
        if inString then
          if ch == '\\' then go(i + 2, depth, true) else go(i + 1, depth, ch != '"')
        else if ch == '"' then go(i + 1, depth, true)
        else if ch == '(' then go(i + 1, depth + 1, false)
        else if ch == ')' then (if depth == 1 then Some(i + 1) else go(i + 1, depth - 1, false))
        else go(i + 1, depth, false)
    go(0, 0, false)

  /** Per line: does it start inside a `"""` string or a block comment? Such a line is no definition. */
  private def continued(lines: Seq[String]): IndexedSeq[Boolean] =
    enum In:
      case Code, Text, Comment
    // the state at the end of a line from the one at its start - (state, depth of nested comments)
    def scan(l: String, start: (In, Int)): (In, Int) =
      @annotation.tailrec
      def go(i: Int, in: In, depth: Int): (In, Int) =
        if i >= l.length then (in, depth)
        else
          in match
            case In.Text    => if l.startsWith("\"\"\"", i) then go(i + 3, In.Code, 0) else go(i + 1, in, depth)
            case In.Comment =>
              if l.startsWith("*/", i) then (if depth == 1 then go(i + 2, In.Code, 0) else go(i + 2, in, depth - 1))
              else if l.startsWith("/*", i) then go(i + 2, in, depth + 1)
              else go(i + 1, in, depth)
            case In.Code    =>
              if l.startsWith("//", i) then (in, depth)
              else if l.startsWith("/*", i) then go(i + 2, In.Comment, 1)
              else if l.startsWith("\"\"\"", i) then go(i + 3, In.Text, 0)
              else if l(i) == '"' then go(stringEnd(l, i + 1), in, depth)
              else if l(i) == '\'' && i + 2 < l.length && l(i + 2) == '\'' then go(i + 3, in, depth)
              else go(i + 1, in, depth)
      go(0, start._1, start._2)
    lines.scanLeft((In.Code, 0))((state, l) => scan(l, state)).init.map(_._1 != In.Code).toIndexedSeq

  // the index after the `"` closing a string that starts before `from`
  @annotation.tailrec
  private def stringEnd(l: String, from: Int): Int =
    if from >= l.length then l.length
    else if l(from) == '\\' then stringEnd(l, from + 2)
    else if l(from) == '"' then from + 1
    else stringEnd(l, from + 1)

  private def start(trimmed: String): Option[(Kind, String, String)] =
    definition(trimmed) match
      case TypeStart(n)  => Some((Kind.Type, n, s"type $n"))
      case ObjStart(n)   => Some((Kind.Obj, n, s"object $n"))
      case GivenStart(t) => Some((Kind.Member, t, s"given ${t.replaceAll("\\s+", "")}"))
      case AliasStart(n) => Some((Kind.Member, n, s"type $n"))
      case ExtStart(on)  => Some((Kind.Member, "extension", s"extension ${on.replaceAll("\\s+", "")}"))
      case ImportLine(i) => Some((Kind.Member, "import", s"import ${i.replaceAll("\\s+", "")}"))
      case ExportLine(e) => Some((Kind.Member, "export", s"export ${e.replaceAll("\\s+", "")}"))
      case ValStart(n)   => Some((Kind.Member, n, n))
      // a list of cases is found as the list of its enum - whatever it names first and however
      // its lines are broken; a case on a line of its own by its name
      case CaseStart(n)  =>
        val name = n.split(",").head.trim
        val list = n.contains(",") || definition(trimmed).replaceFirst("""\s*//.*$""", "").trim.endsWith(",")
        Some((Kind.Case, name, if list then caseListKey else s"case $name"))
      case _             => None

  private def isAttachment(trimmed: String) =
    trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("@")

  private def indentOf(l: String) = l.indexWhere(_ != ' ') match
    case -1 => l.length
    case i  => i

  /** The parts of the lines `from` until `until` whose definitions start at `level`. */
  private def parts(lines: Seq[String], from: Int, until: Int, level: Int): Seq[Part] =
    val out     = Seq.newBuilder[Part]
    var current = Option.empty[(Kind, String, String, Int, Int)]
    var pending = -1
    def close(end: Int): Unit =
      current.foreach: (kind, name, key, first, at) =>
        val last = (end - 1 to at by -1).find(j => !lines(j).isBlank).getOrElse(at)
        out += Part(kind, name, key, first, at, last + 1)
      current = None
    val inside  = continued(lines)
    for i <- from until until do
      val l = lines(i)
      if !l.isBlank && !inside(i) && indentOf(l) == level then
        val t = l.trim
        // `) case A(` - the definition behind the `)` that closes its annotation
        val definedHere =
          if pending >= 0 && t.startsWith(")") then Some(t.drop(1).trim).filter(_.nonEmpty).flatMap(start) else start(t)
        definedHere match
          case Some((kind, name, key)) =>
            val first = if pending >= 0 then pending else i
            close(first)
            current = Some((kind, name, key, first, i))
            pending = -1
          case None                    =>
            if current.exists((_, name, _, _, _) => t == s"end $name") then
              pending = -1
              close(i + 1)
            else if isAttachment(t) then
              if pending < 0 then pending = i
            else if pending >= 0 && t.startsWith(")") then () // the end of a multi-line annotation
            else pending = -1 // a line of the current part (`)`, `extends …`)
    close(if pending >= 0 then pending else until)
    // the same key twice (overloaded `def`s): numbered
    out.result().foldLeft((Vector.empty[Part], Map.empty[String, Int])): (acc, p) =>
      val (done, seen) = acc
      val n            = seen.getOrElse(p.key, 0)
      (done :+ (if n == 0 then p else p.copy(key = s"${p.key}#$n")), seen.updated(p.key, n + 1))
    ._1
  end parts

  /** The lines that close a head: `:` at the end, outside the parameters. */
  private def headEnd(lines: Seq[String], p: Part): Int =
    val level = indentOf(lines(p.at))
    val open  = balance(lines(p.at)) > 0
    val close =
      if !open then p.at
      else (p.at + 1 until p.until).find(j => indentOf(lines(j)) == level && lines(j).trim.startsWith(")")).getOrElse(p.at)
    // `trait X` + `  extends Dsl:` - a continuation of the head
    def continues(j: Int) =
      indentOf(lines(j)) > level && Seq("extends", "with", "derives").exists(w => lines(j).trim.startsWith(s"$w "))
    @annotation.tailrec
    def headUntil(end: Int): Int =
      if lines(end).trim.endsWith(":") then end
      else (end + 1 until p.until).find(j => !lines(j).isBlank) match
        case Some(j) if continues(j) => headUntil(j)
        case _                       => end
    headUntil(close)

  /** A container: its head, its body (from, until) and its `end X` line. */
  private case class Split(head: Seq[String], body: Option[(Int, Int)], foot: Option[String])

  private def split(lines: Seq[String], p: Part): Split =
    val end   = headEnd(lines, p)
    val level = indentOf(lines(p.at))
    if !lines(end).trim.endsWith(":") || p.kind == Kind.Case || p.kind == Kind.Member then
      Split(lines.slice(p.from, p.until), None, None)
    else
      val last = lines(p.until - 1)
      val foot = Option.when(indentOf(last) == level && last.trim == s"end ${p.name}")(last)
      Split(lines.slice(p.from, end + 1), Some(end + 1 -> (if foot.isDefined then p.until - 1 else p.until)), foot)

  private def levelOf(lines: Seq[String], from: Int, until: Int): Option[Int] =
    (from until until).find(j => !lines(j).isBlank && !isAttachment(lines(j).trim)).map(j => indentOf(lines(j)))

  // ── the merge ───────────────────────────────────────────────────────────────────────────

  private def file(c: Seq[String], s: Seq[String], drop: Boolean, keep: Set[String]): (Seq[String], Seq[Gone]) =
    val cFirst = firstPart(c)
    val sFirst = firstPart(s)
    val header = withImports(c.take(cFirst), s.take(sFirst))
    val (body, removable) = level(c, cFirst, c.size, 0, s, sFirst, s.size, 0, "", drop, keep)
    (header ++ body, removable)

  // the first line at the top level that is a definition (or its doc comment) - before it the
  // package clauses, the imports and the comments of the file
  private def firstPart(lines: Seq[String]): Int =
    parts(lines, 0, lines.size, 0).find(_.name != "import").map(_.from).getOrElse(lines.size)

  /** The header of the code with the imports of the spec it does not cover - after its last import. */
  private def withImports(code: Seq[String], spec: Seq[String]): Seq[String] =
    val missing = OrchSpecImports.missing(code, spec.filter(_.startsWith("import ")))
    if missing.isEmpty then code
    else
      val after = OrchSpecImports.afterImports(code)
      if after >= 0 then code.patch(after, missing, 0)
      else
        val pkg = code.lastIndexWhere(_.startsWith("package "))
        code.patch(pkg + 1, "" +: missing, 0)

  /** The parts of one level of the code (`cFrom` until `cUntil`, indented by `cLevel`) with those of
    * the spec - see the table above.
    */
  private def level(
      c: Seq[String], cFrom: Int, cUntil: Int, cLevel: Int,
      s: Seq[String], sFrom: Int, sUntil: Int, sLevel: Int,
      owner: String, drop: Boolean, keep: Set[String]
  ): (Seq[String], Seq[Gone]) =
    val cParts    = parts(c, cFrom, cUntil, cLevel)
    val sParts    = parts(s, sFrom, sUntil, sLevel)
    val shift     = cLevel - sLevel
    val sKeys     = sParts.map(_.key).toSet
    val cKeys     = cParts.map(_.key).toSet
    val names     = (sParts ++ cParts).filter(p => p.kind == Kind.Type && sKeys(p.key)).map(_.name).toSet
    val out       = Seq.newBuilder[String]
    val removable = Seq.newBuilder[Gone]
    // a class, object, case or declared field (a shared field of an enum) only the code has - an
    // object of a type that stays is its companion; not of one that is `NoInput` / `NoOutput` now
    // (`type In = NoInput`): its `In()` is no example of it any more - only an alias on one line, as
    // the generator writes it; one over several lines keeps the companion (it stays, nobody is asked)
    def nothing(name: String) = sParts.find(_.key == s"type $name").exists: p =>
      // the name as it is - a name in backticks (`In-A`) is no pattern
      val quoted = java.util.regex.Pattern.quote(name)
      s.slice(p.from, p.until).exists(_.matches(s"""\\s*type\\s+$quoted\\s*=\\s*(?:\\w+\\.)*No(?:Input|Output)\\s*"""))
    def removableCode(p: Part) =
      !sKeys(p.key) && !keep(qualified(p)) && (p.kind == Kind.Type || p.kind == Kind.Case || declaration(c, p) ||
        // a class and an alias have the same key (`type In`): the class the code had is the alias now
        (p.kind == Kind.Obj && (nothing(p.name) || !names(p.name) && !sKeys(s"type ${p.name}"))))
    def qualified(p: Part) = if owner.isEmpty then p.name else s"$owner.${p.name}"
    // the spec parts only it has, after the spec part they follow that the code has too (None: before all)
    val anchored  = sParts.zipWithIndex.filterNot((p, _) => cKeys(p.key)).groupBy: (_, i) =>
      sParts.take(i).reverse.find(p => cKeys(p.key)).map(_.key)
    def added(anchor: Option[String]): Seq[String] =
      anchored.getOrElse(anchor, Seq.empty).sortBy(_._2).flatMap: (p, i) =>
        val ls = reindent(s.slice(p.from, p.until), shift)
        // before the first part of the code: with the gap that follows it in the spec - otherwise
        // with the one before it
        if anchor.isEmpty && cParts.nonEmpty then ls ++ (if i + 1 < sParts.size then s.slice(p.until, sParts(i + 1).from) else Seq(""))
        else (if i == 0 then Seq.empty else s.slice(sParts(i - 1).until, p.from)) ++ ls
    val first     = cParts.headOption.map(_.from).getOrElse(cUntil)
    // what comes before the first part of the code (blank lines after the head)
    out ++= c.slice(cFrom, first)
    out ++= added(None)
    var prevEnd   = first
    cParts.foreach: p =>
      if removableCode(p) then removable += Gone(qualified(p), p.name, p.kind, p.from, p.until)
      // a part that goes takes the gap before it with it
      if !(drop && removableCode(p)) then
        out ++= c.slice(prevEnd, p.from)
        val (lines, inner) = both(c, p, s, sParts.find(_.key == p.key), shift, qualified(p), drop, keep)
        out ++= lines
        removable ++= inner
        out ++= added(Some(p.key))
      prevEnd = p.until
    // after the last part: blank lines, the end of the file
    out ++= c.slice(prevEnd, cUntil)
    (out.result(), removable.result().distinctBy(_.name))
  end level

  /** One part of the code with the one of the spec of the same key - if there is one. */
  private def both(
      c: Seq[String], cp: Part, s: Seq[String], sp: Option[Part], shift: Int, name: String, drop: Boolean,
      keep: Set[String]
  ): (Seq[String], Seq[Gone]) =
    val code = c.slice(cp.from, cp.until)
    sp match
      case None                                                => code -> Seq.empty
      case Some(p) if sameForm(code, s.slice(p.from, p.until)) => code -> Seq.empty
      case Some(p) if cp.kind == Kind.Member || cp.kind == Kind.Case || p.kind == Kind.Member || p.kind == Kind.Case =>
        val spec = s.slice(p.from, p.until)
        (if placeholder(spec) then code
         else if cp.kind == Kind.Case && p.kind == Kind.Case then parameters(code, reindent(spec, shift))
         else reindent(spec, shift)) -> Seq.empty
      case Some(p)                                             =>
        val cs = split(c, cp)
        val ss = split(s, p)
        // a note of the developer above it (`// as the one before`) is no difference
        def note(l: String) = l.trim.startsWith("//")
        val head = if sameForm(cs.head.filterNot(note), ss.head.filterNot(note)) then cs.head else parameters(cs.head, reindent(ss.head, shift))
        (cs.body, ss.body) match
          case (None, None)                       => head -> Seq.empty
          case (None, Some((from, until)))        =>
            (head ++ reindent(s.slice(from, until), shift) ++ ss.foot.map(f => reindent(Seq(f), shift)).getOrElse(Seq.empty)) -> Seq.empty
          case (Some((from, until)), None)        =>
            // a body of its own (own `def`s) - the head of the spec needs the colon for it
            val withColon = if head.last.trim.endsWith(":") then head else head.init :+ s"${head.last}:"
            (withColon ++ c.slice(from, until) ++ cs.foot.toSeq) -> Seq.empty
          case (Some((cFrom, cUntil)), Some((sFrom, sUntil))) =>
            val cLevel       = levelOf(c, cFrom, cUntil)
            val sLevel       = levelOf(s, sFrom, sUntil)
            val bodyLevel    = cLevel.getOrElse(sLevel.map(_ + shift).getOrElse(0))
            val specLevel    = sLevel.getOrElse(bodyLevel - shift)
            val (body, more) = level(c, cFrom, cUntil, bodyLevel, s, sFrom, sUntil, specLevel, name, drop, keep)
            // the `end X` as the code has it - or not: its body ends by its indentation
            (head ++ body ++ cs.foot.toSeq) -> more
        end match
    end match
  end both

  /** A `def` or `val` without a value - `def readFromFcs: Option[Boolean]`, the shared field of an
    * enum: what the spec declares, no implementation.
    */
  private def declaration(lines: Seq[String], p: Part): Boolean =
    p.kind == Kind.Member && (definition(lines(p.at).trim) match
      // a value is an `=` outside of strings and comments - not one of `=>`, `==`, `!=`, `<=`, `>=`
      case ValStart(_) => !"(?<![=!<>])=(?![=>])".r.findFirstIn(withoutComments(lines.slice(p.at, p.until))).isDefined
      case _           => false)

  // the lines without their strings and comments
  private def withoutComments(lines: Seq[String]): String =
    lines.mkString("\n")
      .replaceAll("\"(?:[^\"\\\\]|\\\\.)*\"", "\"\"")
      .replaceAll("(?s)/\\*.*?\\*/", "")
      .replaceAll("//[^\n]*", "")

  // `???` or a `TODO` of the generator: the code has its implementation there - not a `???` in a string
  private def placeholder(spec: Seq[String]): Boolean =
    spec.exists(l => l.replaceAll("\"(?:[^\"\\\\]|\\\\.)*\"", "\"\"").contains("???") || l.trim.startsWith("// TODO") || l.contains("/* TODO"))

  private def reindent(lines: Seq[String], shift: Int): Seq[String] =
    if shift == 0 then lines
    else if shift > 0 then lines.map(l => if l.isBlank then l else " " * shift + l)
    else lines.map(l => l.drop(math.min(-shift, indentOf(l))))

  /** Equal but for the form - blanks and line breaks outside of texts, how a text is written
    * (`"a\nb"`, a `"""…"""` over several lines with or without `stripMargin`: its words count, not the blanks and line breaks between them),
    * and whether a value names its type (`val descr: String = "…"`, `lazy val example: In = In(…)`).
    */
  private def sameForm(a: Seq[String], b: Seq[String]): Boolean =
    val (ca, cb) = (compact(a), compact(b))
    // another type is a change - only that one of them names none is form
    ca == cb || (untyped(ca) == untyped(cb) && (untyped(ca) == ca || untyped(cb) == cb)) ||
    loneCase(a).exists(loneCase(b).contains)

  // `case A` on a line of its own, whatever the code notes behind it (`case A // the usual one`)
  private def loneCase(lines: Seq[String]): Option[String] =
    lines.filterNot(_.isBlank) match
      case Seq(l) => Some(l.replaceFirst("""\s*//.*$""", "").trim).filter(LoneCase.matches)
      case _      => None

  // any type up to the `=` of the value: `Map[String,Int]`, `String:|MinLength[1]`, `Int=>Int`
  private def untyped(compacted: String): String =
    compacted.replaceFirst("""^((?:lazy)?val\w+):(?:[^="]|=>|=:=)+=(?![>=:])""", "$1=")

  /** The head of a class or a case with the parameters of the spec - a parameter that only differs
    * in its form stays as the code has it, with its comments. Only for heads in the form the
    * generator writes: the name with `(` on the first line, a parameter (with its annotations
    * above it) per line, the `)` on a line of its own.
    */
  private def parameters(code: Seq[String], spec: Seq[String]): Seq[String] =
    (parameterList(code), parameterList(spec)) match
      case (Some((cBefore, cParams, cAfter)), Some((sBefore, sParams, sAfter))) =>
        // what is around the parameters stays the code's where it says the same: its annotation in
        // another form (`@description(` ⏎ `"…"` ⏎ `) case A(`), a case that names its enum (`) extends E`)
        // - the comments of the code above it stay either way
        def comment(l: String) = l.trim.startsWith("//")
        val before = if sameForm(cBefore.filterNot(comment), sBefore.filterNot(comment)) then cBefore else cBefore.takeWhile(comment) ++ sBefore
        val after  = if compact(cAfter).replaceFirst("""^\)extends[\w.]+""", ")") == compact(sAfter) then cAfter else sAfter
        val ofCode = cParams.map(p => p.name -> p).toMap
        val merged = sParams.map: sp =>
          ofCode.get(sp.name) match
            case Some(cp) if sameForm(bare(cp.lines), bare(sp.lines)) => cp.lines
            // the comments of the code above it stay
            case Some(cp)                                              => cp.lines.takeWhile(_.trim.startsWith("//")) ++ sp.lines
            case None                                                  => sp.lines
        // a comma after each but the last
        // - and after the last where the code writes one
        val trailing   = cParams.lastOption.exists(_.lines.last.stripTrailing.endsWith(","))
        val withCommas = merged.zipWithIndex.map: (ls, i) =>
          val last = ls.last.stripTrailing.stripSuffix(",")
          ls.init :+ (if i < merged.size - 1 || trailing then s"$last," else last)
        before ++ withCommas.flatten ++ after
      case _                                                             => spec

  private case class Parameter(name: String, lines: Seq[String])

  private val ParamStart = """(?:(?:override|private|protected|final)\s+)*(?:val\s+|var\s+)?(`[^`]+`|\w+)\s*:.*""".r

  // without comments and the comma at the end
  private def bare(lines: Seq[String]): Seq[String] =
    val code = lines.filterNot(_.trim.startsWith("//"))
    if code.isEmpty then code else code.init :+ code.last.stripTrailing.stripSuffix(",")

  // the lines before the parameters, the parameters, the lines from the closing `)` on
  private def parameterList(lines: Seq[String]): Option[(Seq[String], Seq[Parameter], Seq[String])] =
    // the line that names the class or the case - also behind the `)` of its annotation (`) case A(`)
    def names(l: String) =
      val t = l.trim
      start(t).orElse(Option.when(t.startsWith(")"))(t.drop(1).trim).filter(_.nonEmpty).flatMap(start))
        .exists(d => d._1 == Kind.Type || d._1 == Kind.Case)
    val open = lines.indexWhere(names)
    if open < 0 || !lines(open).stripTrailing.endsWith("(") then None
    else
      val level = indentOf(lines(open))
      val close = lines.indexWhere(l => indentOf(l) == level && l.trim.startsWith(")"), open + 1)
      val body  = if close < 0 then Seq.empty else lines.slice(open + 1, close)
      if close < 0 || body.forall(_.isBlank) then None
      else
        val inner  = body.filterNot(_.isBlank).map(indentOf).min
        val inside = continued(body)
        // a parameter starts on a line of the level of the parameters that names it
        val starts = body.indices.filter: i =>
          !inside(i) && indentOf(body(i)) == inner && (definition(body(i).trim) match
            case ParamStart(_) => !isAttachment(body(i).trim)
            case _             => false)
        if starts.isEmpty then None
        else
          // with what is above it (its annotations and comments): from the line after the parameter
          // before it. A parameter over several lines is not in this form
          val froms  = starts.indices.map(n => if n == 0 then 0 else starts(n - 1) + 1)
          val params = starts.indices.map: n =>
            val name = definition(body(starts(n)).trim) match { case ParamStart(x) => x; case _ => "" }
            Parameter(name, body.slice(froms(n), starts(n) + 1).dropWhile(_.isBlank))
          val oneLine = body.drop(starts.last + 1).forall(_.isBlank)
          Option.when(oneLine)((lines.take(open + 1), params, lines.drop(close)))
  end parameterList

  private def compact(lines: Seq[String]): String = compact(lines.mkString("\n"))

  /** The text without what is only form. Outside of texts: no blanks and line breaks, a comma
    * after the last argument is none, `deriveInOutCodec(discriminator = "kind")` is
    * `deriveInOutCodec("kind")`. A text is its words, however it is written - what it says is
    * never form.
    */
  private def compact(text: String): String =
    val out  = StringBuilder()
    val code = StringBuilder()
    def flush(beforeText: Boolean): Unit =
      val c = code.toString.replaceAll("\\s+", "").replace(",)", ")")
      out ++= (if beforeText && c.endsWith("(discriminator=") then c.dropRight("discriminator=".length) else c)
      code.clear()
    def copy(until: Int, from: Int): Int =
      val end = if until < 0 then text.length else until
      code ++= text.substring(from, end)
      end
    // a text as the argument of a type (`Match["a\tb"]`) is taken as it is written
    def typeArgument = code.reverseIterator.find(!_.isWhitespace).contains('[')
    var i    = 0
    while i < text.length do
      if text.startsWith("\"\"\"", i) then
        val closing = text.indexOf("\"\"\"", i + 3)
        if closing < 0 then i = copy(-1, i)
        else
          // quotes right before the end belong to the text
          var end    = closing
          while text.startsWith("\"", end + 3) do end += 1
          val raw    = text.substring(i + 3, end)
          val margin = StripMargin.findPrefixOf(text.substring(end + 3))
          val asWritten = typeArgument
          flush(beforeText = true)
          out ++= (if asWritten then text.substring(i, end + 3) else quoted(margin.fold(raw)(_ => raw.stripMargin)))
          i = end + 3 + margin.fold(0)(_.length)
      else if text(i) == '"' then
        // an interpolated text: the quotes in a `${…}` are not its end
        val interpolated = i > 0 && text(i - 1).isLetter
        var end          = i + 1
        var depth        = 0
        while end < text.length && (depth > 0 || text(end) != '"') && text(end) != '\n' do
          if interpolated && text.startsWith("${", end) then
            depth += 1
            end += 2
          else if depth > 0 && text(end) == '{' then
            depth += 1
            end += 1
          else if depth > 0 && text(end) == '}' then
            depth -= 1
            end += 1
          else end += (if depth == 0 && text(end) == '\\' then 2 else 1)
        end = math.min(end + 1, text.length)
        val asWritten = typeArgument || interpolated
        flush(beforeText = true)
        out ++= (if asWritten then text.substring(i, end) else trimmed(text.substring(i, end)))
        i = end
      else if text.startsWith("//", i) then i = copy(text.indexOf('\n', i), i)
      else if text.startsWith("/*", i) then
        val close = text.indexOf("*/", i + 2)
        i = copy(if close < 0 then -1 else close + 2, i)
      else if text.startsWith("'\"'", i) then i = copy(i + 3, i)
      else if text.startsWith("'\\\"'", i) then i = copy(i + 4, i)
      else
        code += text(i)
        i += 1
    flush(beforeText = false)
    out.toString
  end compact

  private val StripMargin = """\s*\.stripMargin\b""".r

  // the value of a `"""…"""` as a text on one line - a `\n` written in it counts as the line break
  // it is meant as (a description read from the code and written again)
  private def quoted(value: String): String =
    trimmed("\"" + value.replace("\r", "").replace("\"", "\\\"").replace("\n", "\\n").replace("\t", "\\t") + "\"")

  // how the words of a text are set apart is form - blanks, line breaks and indents count as one blank,
  // none around the text. That they are set apart is not: `"ab"` is not `"a b"`
  private def trimmed(literal: String): String =
    if literal.length < 2 || !literal.endsWith("\"") then literal
    else "\"" + literal.substring(1, literal.length - 1).replaceAll("""(?:\s|(?<!\\)\\[nt])+""", " ").strip + "\""

  // parentheses outside of strings and line comments
  private def balance(l: String): Int =
    l.replaceAll("\"(?:[^\"\\\\]|\\\\.)*\"", "").split("//").headOption.getOrElse("")
      .foldLeft(0)((d, ch) => if ch == '(' then d + 1 else if ch == ')' then d - 1 else d)

end ScalaMerge

package orchescala.helper.dev.update.merge

import munit.FunSuite

class ScalaMergeTest extends FunSuite:

  private val code =
    """package acme.crm.domain
      |package client.v1
      |
      |import acme.crm.domain.schema.*
      |
      |/** A client. */
      |case class Client(
      |    name: String
      |):
      |  def display: String = name.toUpperCase
      |end Client
      |
      |object Client:
      |  given ApiSchema[Client]  = deriveApiSchema
      |  given InOutCodec[Client] = deriveInOutCodec
      |  // own: the client of the tests
      |  lazy val ofTests = Client("test")
      |
      |  lazy val example = Client(
      |    name = "Peter"
      |  )
      |end Client
      |
      |case class Legacy(id: Long)
      |
      |object Legacy:
      |  lazy val example = Legacy(1L)
      |end Legacy
      |""".stripMargin

  private val spec =
    """package acme.crm.domain
      |package client.v1
      |
      |import acme.crm.domain.schema.Gender
      |import acme.other.Address
      |
      |/** A client of the bank. */
      |case class Client(
      |    name: String,
      |    gender: Gender
      |)
      |
      |object Client:
      |  given ApiSchema[Client]  = deriveApiSchema
      |  given InOutCodec[Client] = deriveInOutCodec
      |
      |  lazy val example = Client(
      |    name = "Peter",
      |    gender = Gender.Male
      |  )
      |  lazy val exampleMinimal = example
      |end Client
      |""".stripMargin

  test("the code is the basis: the spec's parameters and examples, the own members stay, a class only the code has is removable"):
    val r = ScalaMerge.merge(code, spec)
    assertEquals(
      r.text,
      """package acme.crm.domain
        |package client.v1
        |
        |import acme.crm.domain.schema.*
        |import acme.other.Address
        |
        |/** A client of the bank. */
        |case class Client(
        |    name: String,
        |    gender: Gender
        |):
        |  def display: String = name.toUpperCase
        |end Client
        |
        |object Client:
        |  given ApiSchema[Client]  = deriveApiSchema
        |  given InOutCodec[Client] = deriveInOutCodec
        |  // own: the client of the tests
        |  lazy val ofTests = Client("test")
        |
        |  lazy val example = Client(
        |    name = "Peter",
        |    gender = Gender.Male
        |  )
        |  lazy val exampleMinimal = example
        |end Client
        |
        |case class Legacy(id: Long)
        |
        |object Legacy:
        |  lazy val example = Legacy(1L)
        |end Legacy
        |""".stripMargin
    )
    assertEquals(r.removable, Seq("Legacy"))
    assert(!r.without.contains("Legacy"), r.without)
    assert(r.without.endsWith("end Client\n"), r.without)
    // without them, but with what the spec changed - a yes does not undo the merge
    assertEquals(r.without, r.text.replace("\ncase class Legacy(id: Long)\n\nobject Legacy:\n  lazy val example = Legacy(1L)\nend Legacy\n", ""))

  test("the same in another form: unchanged"):
    val reformatted = spec.replace("  given ApiSchema[Client]  = deriveApiSchema", "  given ApiSchema[Client] =\n    deriveApiSchema")
    val r           = ScalaMerge.merge(reformatted, spec)
    assertEquals(r.text, reformatted)
    assertEquals(r.removable, Seq.empty)

  test("In becomes NoInput: its companion of the code is removable - that of another alias stays"):
    val code =
      """package acme
        |
        |object CancelSE extends CompanyBpmnSignalEventDsl:
        |  val messageName = "cancel"
        |
        |  case class In()
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example        = In()
        |    lazy val exampleMinimal = example
        |  end In
        |
        |  lazy val example = signalEvent(In.example)
        |end CancelSE
        |""".stripMargin
    val spec =
      """package acme
        |
        |object CancelSE extends CompanyBpmnSignalEventDsl:
        |  val messageName = "cancel"
        |
        |  type In = NoInput
        |
        |  lazy val example = signalEvent(NoInput())
        |end CancelSE
        |""".stripMargin
    val r = ScalaMerge.merge(code, spec)
    assert(r.removable.contains("CancelSE.In"), r.removable.toString)
    assert(!r.without.contains("object In"), r.without)
    assert(r.without.contains("  type In = NoInput\n"), r.without)
    // another alias with a companion of the code (`type Status = String | Int`): it stays
    val other = ScalaMerge.merge(code.replace("case class In()", "type In = Option[String]"), spec.replace("type In = NoInput", "type In = Option[String]"))
    assert(!other.removable.contains("CancelSE.In"), other.removable.toString)
    // a name in backticks with characters of a pattern (`In(x)`) - no exception, the same answer
    val odd = ScalaMerge.merge(
      code.replace("case class In()", "case class `In(x)`()").replace("object In:", "object `In(x)`:").replace("end In\n", "end `In(x)`\n"),
      spec.replace("type In = NoInput", "type `In(x)` = NoInput")
    )
    assert(odd.removable.contains("CancelSE.`In(x)`"), odd.removable.toString)

  test("a class only the code has that the spec or the code that stays still uses - it stays, nobody is asked"):
    val code =
      """package acme
        |
        |object InfoDmn extends CompanyBpmnDecisionDsl:
        |  val decisionId = "acme-info"
        |
        |  case class Out(
        |      behavior: InfoDmn.Behavior
        |  )
        |
        |  enum Behavior:
        |    case always, never
        |  object Behavior:
        |    given InOutCodec[Behavior] = deriveEnumInOutCodec
        |
        |  case class Legacy(a: String)
        |  object Legacy:
        |    lazy val example = Legacy("x")
        |end InfoDmn
        |
        |enum Docs:
        |  case Plain(DATA: Docs.Plain.Data)
        |end Docs
        |
        |object Docs:
        |  case class Address(street: String)
        |
        |  object Plain:
        |    case class Data(REC: Rec)
        |    case class Rec(address: Address)
        |    case class Old(x: Int)
        |
        |    lazy val example: Plain = Plain(Data(Rec(Address("x"))))
        |  end Plain
        |end Docs
        |""".stripMargin
    val spec =
      """package acme
        |
        |object InfoDmn extends CompanyBpmnDecisionDsl:
        |  val decisionId = "acme-info"
        |
        |  case class Out(
        |      behavior: InfoDmn.Behavior
        |  )
        |end InfoDmn
        |
        |enum Docs:
        |  case Plain(DATA: Docs.Plain.Data)
        |end Docs
        |
        |object Docs:
        |  object Plain:
        |    lazy val example: Plain = Plain(Data(Rec(Address("x"))))
        |  end Plain
        |end Docs
        |""".stripMargin
    val r = ScalaMerge.merge(code, spec)
    // used: by the spec (Behavior, Data), by a used one (Rec, Address) - with their companions
    for name <- Seq("InfoDmn.Behavior", "Docs.Plain.Data", "Docs.Plain.Rec", "Docs.Address") do
      assert(!r.removable.contains(name), s"$name: ${r.removable}")
      assert(r.without.contains(name.split('.').last), r.without)
    // by the simple name: an `Old` the spec names in another object keeps this one too - it errs on
    // keeping (and the plan names it as kept)
    val pinned = ScalaMerge.merge(code, spec.replace("end InfoDmn", "  val note = Old\nend InfoDmn"))
    assert(pinned.kept.contains("Docs.Plain.Old"), pinned.kept.toString)
    assert(!pinned.removable.contains("Docs.Plain.Old"), pinned.removable.toString)
    // a mention only in a string or a comment does not keep it
    val mentioned = ScalaMerge.merge(code, spec.replace("end InfoDmn", "  val note = \"Old\" // Old\nend InfoDmn"))
    assert(mentioned.removable.contains("Docs.Plain.Old"), mentioned.removable.toString)
    assert(!mentioned.kept.contains("Docs.Plain.Old"), mentioned.kept.toString)
    // the kept ones are named - the report shows them, nothing goes unseen
    assertEquals(r.kept.toSet, Set("InfoDmn.Behavior", "Docs.Plain.Data", "Docs.Plain.Rec", "Docs.Address"))
    // used by nobody: asked
    assert(r.removable.contains("InfoDmn.Legacy"), r.removable.toString)
    assert(r.removable.contains("Docs.Plain.Old"), r.removable.toString)
    assert(!r.without.contains("Legacy"), r.without)
    assert(!r.without.contains("case class Old"), r.without)

  private val enumCode =
    """package acme
      |
      |object GetClient extends ClientV1:
      |
      |  final val topicName = "acme-clientV1.GetClient"
      |
      |  enum Out:
      |    case Standard(
      |        clients: Seq[Client]
      |    )
      |    case ClientKey(
      |        client: Client
      |    )
      |    case Legacy
      |  end Out
      |
      |  object Out:
      |    private lazy val decoder: InOutDecoder[Out] = (c: HCursor) =>
      |      customDecodeAccumulating[Out.ClientKey](c).orElse:
      |        customDecodeAccumulating[Out.Standard](c)
      |  end Out
      |
      |  def helper(x: Int): Int = x + 1
      |end GetClient
      |""".stripMargin

  private val enumSpec =
    """package acme
      |
      |object GetClient extends ClientV1:
      |
      |  final val topicName = "acme-clientV1.GetClient"
      |  val path = "GET: /clients"
      |
      |  enum Out:
      |    case Standard(
      |        clients: Seq[Client]
      |    )
      |    @description("For one client")
      |    case ClientKey(
      |        client: Client,
      |        found: Boolean
      |    )
      |  end Out
      |
      |  object Out:
      |    private lazy val decoder: InOutDecoder[Out] = (c: HCursor) =>
      |      // TODO the JSON names no case: the first case that reads it wins
      |      customDecodeAccumulating[Out.Standard](c)
      |        .orElse(customDecodeAccumulating[Out.ClientKey](c))
      |  end Out
      |end GetClient
      |""".stripMargin

  test("an enum: the cases of the spec, a case only the code has is removable, the own decoder and def stay"):
    val r = ScalaMerge.merge(enumCode, enumSpec)
    assertEquals(
      r.text,
      """package acme
        |
        |object GetClient extends ClientV1:
        |
        |  final val topicName = "acme-clientV1.GetClient"
        |  val path = "GET: /clients"
        |
        |  enum Out:
        |    case Standard(
        |        clients: Seq[Client]
        |    )
        |    @description("For one client")
        |    case ClientKey(
        |        client: Client,
        |        found: Boolean
        |    )
        |    case Legacy
        |  end Out
        |
        |  object Out:
        |    private lazy val decoder: InOutDecoder[Out] = (c: HCursor) =>
        |      customDecodeAccumulating[Out.ClientKey](c).orElse:
        |        customDecodeAccumulating[Out.Standard](c)
        |  end Out
        |
        |  def helper(x: Int): Int = x + 1
        |end GetClient
        |""".stripMargin
    )
    assertEquals(r.removable, Seq("GetClient.Out.Legacy"))
    assert(!r.without.contains("case Legacy"), r.without)
    assert(r.without.contains("def helper"), r.without)

  test("indented otherwise than the spec: what is added gets the indentation of the code"):
    val code4 = enumCode.linesIterator.map(l => if l.startsWith("  ") then "  " + l else l).mkString("\n") + "\n"
    val r     = ScalaMerge.merge(code4, enumSpec)
    assert(r.text.contains("\n    val path = \"GET: /clients\"\n"), r.text)
    assert(r.text.contains("\n      @description(\"For one client\")\n      case ClientKey("), r.text)

  test("a class only the spec has: added after the one it follows"):
    val r = ScalaMerge.merge(spec, spec + "\ncase class Address(street: String)\n")
    assert(r.text.endsWith("end Client\n\ncase class Address(street: String)\n"), r.text)
    assertEquals(r.removable, Seq.empty)

  test("a shared field of an enum Orch Spec no longer has: removable like a case - an own def with a value stays"):
    val code = """object GetClient:
                 |  enum In:
                 |    @description("From the source of truth")
                 |    def readFromFcs: Option[Boolean]
                 |    def dummy: Seq[String]
                 |    def label: String = readFromFcs.toString
                 |
                 |    case Standard(
                 |        readFromFcs: Option[Boolean],
                 |        dummy: Seq[String]
                 |    )
                 |  end In
                 |end GetClient
                 |""".stripMargin
    val spec = """object GetClient:
                 |  enum In:
                 |    @description("From the source of truth")
                 |    def readFromFcs: Option[Boolean]
                 |
                 |    case Standard(
                 |        readFromFcs: Option[Boolean]
                 |    )
                 |  end In
                 |end GetClient
                 |""".stripMargin
    val r    = ScalaMerge.merge(code, spec)
    assertEquals(r.removable, Seq("GetClient.In.dummy"))
    assert(r.text.contains("    def dummy: Seq[String]\n"), r.text)
    assert(!r.without.contains("dummy"), r.without)
    assert(r.without.contains("    def readFromFcs: Option[Boolean]\n    def label: String = readFromFcs.toString\n"), r.without)

  test("a declared field: a function type or a comment with = is no value - a value outside a comment is"):
    val code = """object GetClient:
                 |  enum In:
                 |    def onDone: String => Unit
                 |    def kind: Option[String] // e.g. x = 1
                 |    def label: String = "a = b"
                 |    def same(a: Int): Boolean =
                 |      a == 1
                 |
                 |    case Standard(
                 |        kind: Option[String]
                 |    )
                 |  end In
                 |end GetClient
                 |""".stripMargin
    val spec = """object GetClient:
                 |  enum In:
                 |    case Standard(
                 |        kind: Option[String]
                 |    )
                 |  end In
                 |end GetClient
                 |""".stripMargin
    assertEquals(ScalaMerge.merge(code, spec).removable, Seq("GetClient.In.onDone", "GetClient.In.kind"))

  test("overloaded defs: each with the one of the spec in its order; end X and a multi-line annotation stay with their part"):
    val code = """object Codec:
                 |  def of(x: Int): String = x.toString
                 |  def of(x: Long): String = x.toString
                 |
                 |  @description(
                 |    "For one client"
                 |  )
                 |  case class Legacy(
                 |      id: Long
                 |  ):
                 |    def short = id
                 |  end Legacy
                 |
                 |  def own: Int = 1
                 |end Codec
                 |""".stripMargin
    val spec = """object Codec:
                 |  def of(x: Int): String = s"int $x"
                 |  def of(x: Long): String = s"long $x"
                 |end Codec
                 |""".stripMargin
    val r    = ScalaMerge.merge(code, spec)
    assert(r.text.contains("  def of(x: Int): String = s\"int $x\"\n  def of(x: Long): String = s\"long $x\"\n"), r.text)
    assertEquals(r.removable, Seq("Codec.Legacy"))
    assertEquals(
      r.without,
      """object Codec:
        |  def of(x: Int): String = s"int $x"
        |  def of(x: Long): String = s"long $x"
        |
        |  def own: Int = 1
        |end Codec
        |""".stripMargin
    )

  test("a file Orch Spec does not give: its classes go - an extension or a top-level def of its own stays"):
    val code = """package acme
                 |
                 |import acme.schema.*
                 |
                 |/** gone */
                 |case class Old(x: Int)
                 |
                 |object Old:
                 |  lazy val example = Old(1)
                 |
                 |extension (o: Old)
                 |  def y: Int = o.x
                 |
                 |def twice(x: Int): Int = 2 * x
                 |""".stripMargin
    val r    = ScalaMerge.orphaned(code)
    assertEquals(r.names, Seq("Old"))
    assertEquals(r.rest, Some("package acme\n\nimport acme.schema.*\n\nextension (o: Old)\n  def y: Int = o.x\n\ndef twice(x: Int): Int = 2 * x\n"))
    // only classes: the file goes
    assertEquals(ScalaMerge.orphaned("package acme\n\nimport acme.schema.*\n\n// a class\ncase class Old(x: Int)\n").rest, None)

  test("properties: a file merged with itself stays as it is; what is left without the removable has nothing removable"):
    for (c, sp) <- Seq(code -> spec, enumCode -> enumSpec, spec -> spec) do
      assertEquals(ScalaMerge.merge(c, c).text, c)
      assertEquals(ScalaMerge.merge(c, c).removable, Seq.empty)
      val r = ScalaMerge.merge(c, sp)
      assertEquals(ScalaMerge.merge(r.without, sp).removable, Seq.empty)
      assertEquals(ScalaMerge.merge(r.text, sp).text, r.text)

  test("a ??? in a string of the spec is no placeholder; an export is a part of its own"):
    val code = """object Texts:
                 |  val hint: String = "old"
                 |  export Other.*
                 |  def own: Int = 1
                 |end Texts
                 |""".stripMargin
    val spec = """object Texts:
                 |  val hint: String = "what ???"
                 |end Texts
                 |""".stripMargin
    val r    = ScalaMerge.merge(code, spec)
    assert(r.text.contains("  val hint: String = \"what ???\"\n  export Other.*\n  def own: Int = 1\n"), r.text)
    assertEquals(r.removable, Seq.empty)

  test("the question whether what only the code has goes: it names the files - y, yes, j, ja are a yes; anything else and no answer a no"):
    import orchescala.helper.dev.update.MergeReport
    val plan  = MergePlan("demo", Seq(
      PlannedFile("a/Old.scala", Owner.generated, Action.unchanged, removal = Some(Removal(Seq("Old"), None))),
      PlannedFile("a/In.scala", Owner.generated, Action.merged, removal = Some(Removal(Seq("In.Legacy", "In.dummy"), Some("x"))))
    ))
    var asked = Seq.empty[String]
    def answer(as: Option[String]*) =
      val left = Iterator(as*)
      asked = Seq.empty
      MergeReport.askRemoval(plan, q => { asked :+= q; if left.hasNext then left.next() else None })
    val all = Set("a/Old.scala", "a/In.scala")
    for a <- Seq("y", "yes", "J", " ja ") do assertEquals(answer(Some(a)), all, a)
    for a <- Seq("n", "", "no", "later") do assertEquals(answer(Some(a)), Set.empty[String], a)
    assertEquals(answer(None), Set.empty[String])
    assert(asked.head.contains("the file a/Old.scala (Old)") && asked.head.contains("In.Legacy, In.dummy in a/In.scala"), asked)
    assert(asked.head.contains("Delete these 3 class(es), object(s) and case(s) only the code has, 1 of the 2 file(s) as a whole? [y = all / e = each / N = none]"), asked)
    // each on its own: the one with a yes
    assertEquals(answer(Some("e"), Some("n"), Some("y")), Set("a/In.scala"))
    assertEquals(asked.tail, Seq("Delete the file a/Old.scala (Old)? [y/N] ", "Delete In.Legacy, In.dummy in a/In.scala? [y/N] "))
    // one file: yes or no
    val one = MergePlan("demo", plan.files.take(1))
    assertEquals(MergeReport.askRemoval(one, q => { asked = Seq(q); Some("e") }), Set.empty[String])
    assert(asked.head.endsWith("[y/N] "), asked)
    assertEquals(MergeReport.askRemoval(MergePlan("demo", Seq.empty), _ => fail("asked without a removal")), Set.empty[String])

  test("the report: a binary file is not diffed as text"):
    import orchescala.helper.dev.update.MergeReport
    val project = os.temp.dir()
    try
      os.write(project / "logo.png", Array[Byte](-119, 80, 78, 71, 0, 1, 2, 3))
      val neu     = java.util.Base64.getEncoder.encodeToString(Array[Byte](-119, 80, 78, 71, 9, 9))
      val plan    = MergePlan("demo", Seq(PlannedFile("logo.png", Owner.spec, Action.update, content = Some(neu), binary = true)))
      val out     = new java.io.ByteArrayOutputStream()
      Console.withOut(out)(MergeReport.printPlan(plan, project))
      val printed = out.toString.replaceAll("\u001b\\[[0-9;]*m", "")
      assert(printed.contains("a binary file - its changes are not shown"), printed)
      assert(!printed.contains(neu) && !printed.contains("PNG"), printed)
      assertEquals(MergeReport.before(project, plan), Map.empty)
    finally os.remove.all(project)

  test("an annotation with parentheses in its text: the member behind it on its line, matched with the spec's"):
    val code = """object Client:
                 |  @description("Name (optional)") def name: String = "old"
                 |  def own: Int = 1
                 |end Client
                 |""".stripMargin
    val spec = """object Client:
                 |  @description("Name (optional)") def name: String = "new"
                 |end Client
                 |""".stripMargin
    val r    = ScalaMerge.merge(code, spec)
    assertEquals(r.text, code.replace("\"old\"", "\"new\""))
    assertEquals(r.removable, Seq.empty)

  test("a multi-line string or block comment: a line in it that looks like a definition is none"):
    val code = "object Texts:\n  val help: String = \"\"\"\n  case Legacy\n  def fake: Int\n  \"\"\".stripMargin\n  /* old:\n  case Gone\n  */\n  def own: Int = 1\nend Texts\n"
    val spec = "object Texts:\n  val help: String = \"\"\"\n  case Legacy\n  def fake: Int\n  \"\"\".stripMargin\nend Texts\n"
    val r    = ScalaMerge.merge(code, spec)
    assertEquals(r.removable, Seq.empty)
    assertEquals(r.text, code)
    assertEquals(r.without, code)

  test("the summary after the merge: each file in its group, what stays only in the code kept - the END line with the numbers"):
    import orchescala.helper.dev.update.MergeReport
    val plan    = MergePlan("demo", Seq(
      PlannedFile("a/New.scala", Owner.generated, Action.create, content = Some("x")),
      PlannedFile("a/In.scala", Owner.generated, Action.merged, content = Some("y"), removal = Some(Removal(Seq("In.Legacy"), Some("z")))),
      PlannedFile("a/Old.scala", Owner.generated, Action.unchanged, removal = Some(Removal(Seq("Old"), None))),
      PlannedFile("a/Same.scala", Owner.generated, Action.unchanged)
    ))
    // `Old` went from a/Old.scala - a/In.scala removes a name of its own, it stays
    val result  = MergeResult(Seq("a/New.scala", "a/In.scala"), Seq("a/Old.scala"), Seq.empty, Seq("Old"), Seq("a/Old.scala"))
    val out     = new java.io.ByteArrayOutputStream()
    Console.withOut(out)(MergeReport.printMerged(plan, result, os.temp.dir()))
    val printed = out.toString.replaceAll("\u001b\\[[0-9;]*m", "")
    for line <- Seq(
        "Created (1):\n- a/New.scala", "Merged (1):\n- a/In.scala", "Removed - only in the code (1):\n- the file a/Old.scala (Old)",
        "Only in the code - kept (1):\n- In.Legacy in a/In.scala", "Unchanged (1):\n- a/Same.scala",
        "END Merge from Orch Spec - demo: 1 created · 1 merged · 1 removed · 1 kept · 1 unchanged"
      )
    do assert(printed.contains(line), s"$line\n---\n$printed")

  test("code it does not read - tabs, a body in braces - or a result with open brackets: merged as text, a conflict where it differs"):
    assert(ScalaMerge.readable(code) && ScalaMerge.readable(enumCode))
    assert(!ScalaMerge.readable("object A:\n\tval x = 1\n"))
    assert(!ScalaMerge.readable("class A {\n  def own = 1\n}\n"))
    // braces of a member or in a string are fine
    assert(ScalaMerge.readable("object A:\n  def f = {\n    1\n  }\n  val s = \"class B {\"\n"))
    assert(ScalaMerge.balanced(code) && ScalaMerge.balanced("val s = \")\" // (\n/* ( */ val c = '('"))
    assert(!ScalaMerge.balanced("case class A(\n  x: Int\n") && !ScalaMerge.balanced("f(]"))
    val braces = "package acme\n\nclass Client {\n  def own: Int = 1\n}\n"
    val neu    = GeneratedFile(os.RelPath("a/Client.scala"), FileKind.Export, "package acme\n\ncase class Client(name: String)\n")
    val f      = SpecMerge.decide(os.RelPath("a/Client.scala"), None, Some(neu), Some(braces), None).get
    assertEquals(f.action, Action.conflict)
    assert(f.note.exists(_.contains("only the form merged, what differs is a conflict")), f.note)
    assert(f.content.exists(t => t.contains("def own: Int = 1") && t.contains("case class Client(name: String)")), f.content)

  test("the report: each change with the line of the code and two lines around it - near ones in one block"):
    import orchescala.helper.dev.update.MergeReport
    val code    = (1 to 12).map(i => s"  line$i").mkString("\n")
    val neu     = code.replace("line3", "line3 changed").replace("  line11", "    line11")
    val plain   = MergeReport.changes(code, neu).map(_.replaceAll("\u001b\\[[0-9;]*m", ""))
    assertEquals(
      plain,
      Seq(
        "    line 3:",
        "        line1",
        "        line2",
        "    -   line3",
        "    +   line3 changed",
        "        line4",
        "        line5",
        "    line 11:",
        "        line9",
        "        line10",
        "    ~     line11",
        "        line12"
      )
    )

  test("a class head: parameter by parameter - what only differs in its form stays, with its comments"):
    val ofCode =
      """case class Person(
        |    // the key of the person
        |    @description(
        |      "The key."
        |    )
        |    key: Long,
        |    @description(QQQThe name
        |        of the personQQQ)
        |    name: String,
        |    age: Int
        |)
        |""".stripMargin.replace("QQQ", "\"\"\"")
    val ofSpec =
      """case class Person(
        |    @description("The key.")
        |    key: Long,
        |    @description(
        |      QQQThe name
        |      |of the person
        |      |QQQ.stripMargin
        |    )
        |    name: String,
        |    age: Option[Int],
        |    city: String
        |)
        |""".stripMargin.replace("QQQ", "\"\"\"")
    val merged = ScalaMerge.merge(ofCode, ofSpec).text
    assertEquals(
      merged,
      """case class Person(
        |    // the key of the person
        |    @description(
        |      "The key."
        |    )
        |    key: Long,
        |    @description(QQQThe name
        |        of the personQQQ)
        |    name: String,
        |    age: Option[Int],
        |    city: String
        |)
        |""".stripMargin.replace("QQQ", "\"\"\"")
    )
    // nothing changed but the form: the code as it is
    assertEquals(ScalaMerge.merge(ofCode, ofSpec.replace("age: Option[Int],\n    city: String", "age: Int")).text, ofCode)

  test("a case of an enum behind its annotation: found, its form, its comment and a comma after the last parameter stay"):
    val ofCode =
      """enum Change:
        |  def note: Option[String]
        |
        |  // lower case, as the API names it
        |  @description(
        |    "A new client. "
        |  ) case create(
        |      name: String,
        |      note: Option[String],
        |  ) extends Change
        |  case update(id: Long, note: Option[String])
        |end Change
        |""".stripMargin
    def ofSpec(more: String) =
      s"""enum Change:
         |  def note: Option[String]
         |
         |  @description("A new client.")
         |  case create(
         |      name: String,
         |      note: Option[String]$more
         |  )
         |  case update(id: Long, note: Option[String])
         |end Change
         |""".stripMargin
    assertEquals(ScalaMerge.merge(ofCode, ofSpec("")).text, ofCode)
    // a parameter more: added to the case the code has - not a second case of that name
    val merged = ScalaMerge.merge(ofCode, ofSpec(",\n      city: String")).text
    assertEquals(merged, ofCode.replace("note: Option[String],\n  ) extends", "note: Option[String],\n      city: String,\n  ) extends"))

  test("a text is never form: another text of the export comes, however alike - the same value in another form stays"):
    def obj(value: String) =
      s"""object Client:
         |  lazy val descr = $value
         |end Client
         |""".stripMargin
    val q        = "\"\"\""
    val twoLines = obj(s"${q}one\n      |two$q.stripMargin")
    // the same value: on one line or over several
    assertEquals(ScalaMerge.merge(twoLines, obj("\"one\\ntwo\"")).text, twoLines)
    assertEquals(ScalaMerge.merge(obj("\"one\\ntwo\""), twoLines).text, obj("\"one\\ntwo\""))
    // another value that only differs in a line break, a blank or a comma before a bracket
    assertEquals(ScalaMerge.merge(twoLines, obj("\"onetwo\"")).text, obj("\"onetwo\""))
    assertEquals(ScalaMerge.merge(obj("\"one two\""), obj("\"onetwo\"")).text, obj("\"onetwo\""))
    assertEquals(ScalaMerge.merge(obj("\"(a,)\""), obj("\"(a)\"")).text, obj("\"(a)\""))

  test("a value that names its type: form also for a type with a comma or a constraint"):
    def obj(member: String) =
      s"""object Client:
         |  $member
         |end Client
         |""".stripMargin
    for tpe <- Seq("Map[String, Int]", "String :| MinLength[1]", "Seq[A | B]") do
      val ofCode = obj(s"lazy val example: $tpe = make(1)")
      assertEquals(ScalaMerge.merge(ofCode, obj("lazy val example = make(1)")).text, ofCode)
      assertEquals(ScalaMerge.merge(ofCode, obj("lazy val example = make(2)")).text, obj("lazy val example = make(2)"))

  test("how the words of a text are set apart is form - the code's stays; not in a constraint, an interpolated text or next to a comment"):
    def obj(member: String) =
      s"""object Client:
         |  $member
         |end Client
         |""".stripMargin
    val q = "\"\"\""
    // a line break against a blank, quotes at the end of the text
    assertEquals(ScalaMerge.merge(obj("lazy val descr = \"one\\ntwo\""), obj("lazy val descr = \"one two\"")).text, obj("lazy val descr = \"one\\ntwo\""))
    assertEquals(ScalaMerge.merge(obj(s"lazy val descr = ${q}say \"one\"$q"), obj("lazy val descr = \"say \\\"one\\\"\"")).text, obj(s"lazy val descr = ${q}say \"one\"$q"))
    // the text of a constraint is taken as written
    assertEquals(ScalaMerge.merge(obj("type Code = String :| Match[\"a\\tb\"]"), obj("type Code = String :| Match[\"a b\"]")).text, obj("type Code = String :| Match[\"a b\"]"))
    // an interpolated text with quotes in it: read to its end
    val interpolated = obj("def label(m: Map[String, String]) = s\"${m(\"key\")} of  it\"")
    assertEquals(ScalaMerge.merge(interpolated, obj("def label(m: Map[String, String]) = s\"${m(\"key\")} of it\"")).text, obj("def label(m: Map[String, String]) = s\"${m(\"key\")} of it\""))
    assertEquals(ScalaMerge.merge(interpolated, interpolated.replace(" = s", " =  s")).text, interpolated)
    // a block comment with a quote in it
    val commented = obj("lazy val size = /* the \"size\" */ 1")
    assertEquals(ScalaMerge.merge(commented, obj("lazy val size = /* the \"size\" */ 2")).text, obj("lazy val size = /* the \"size\" */ 2"))

  test("a value with a function type: whether it names the type is form"):
    def obj(member: String) =
      s"""object Client:
         |  $member
         |end Client
         |""".stripMargin
    // another type is a change
    assertEquals(ScalaMerge.merge(obj("val count: Int = 1"), obj("val count: Long = 1")).text, obj("val count: Long = 1"))
    val ofCode = obj("val twice: Int => Int = x => x * 2")
    assertEquals(ScalaMerge.merge(ofCode, obj("val twice = x => x * 2")).text, ofCode)
    assertEquals(ScalaMerge.merge(ofCode, obj("val twice = x => x * 3")).text, obj("val twice = x => x * 3"))

  test("a list of cases over several lines, names in backticks: found in the code - nothing twice"):
    val ofCode =
      """enum Owner:
        |  case main, mainAndOthers,
        |    others
        |
        |enum Doc:
        |  case `Letter-A`(
        |      title: String
        |  )
        |  case Plain(name: String)
        |end Doc
        |
        |object Doc:
        |  object Plain:
        |    lazy val example: Doc.Plain = Doc.Plain("x")
        |  end Plain
        |
        |  object `Letter-A`:
        |    lazy val example: Doc.`Letter-A` =
        |      Doc.`Letter-A`(
        |        title = "Dear"
        |      )
        |  end `Letter-A`
        |end Doc
        |""".stripMargin
    def ofSpec(cases: String, title: String) =
      s"""enum Owner:
         |  case $cases
         |
         |enum Doc:
         |  case `Letter-A`(
         |      title: String
         |  )
         |  case Plain(name: String)
         |end Doc
         |
         |object Doc:
         |  object `Letter-A`:
         |    lazy val example: Doc.`Letter-A` = Doc.`Letter-A`(
         |      title = "$title"
         |    )
         |  end `Letter-A`
         |
         |  object Plain:
         |    lazy val example: Doc.Plain = Doc.Plain("x")
         |  end Plain
         |end Doc
         |""".stripMargin
    assertEquals(ScalaMerge.merge(ofCode, ofSpec("main, mainAndOthers, others", "Dear")).text, ofCode)
    // a case more, another example: in the list and in the object the code has
    val merged = ScalaMerge.merge(ofCode, ofSpec("main, mainAndOthers, others, none", "Hello")).text
    assertEquals(merged.linesIterator.count(_.trim.startsWith("case main")), 1)
    assert(merged.contains("case main, mainAndOthers, others, none"), merged)
    assertEquals(merged.linesIterator.count(_.trim == "object `Letter-A`:"), 1)
    // a case in front, another order: still the one list
    val front = ScalaMerge.merge(ofCode, ofSpec("none, others, main, mainAndOthers", "Dear")).text
    assertEquals(front.linesIterator.count(_.trim.startsWith("case ")), 3, front)
    assert(front.contains("  case none, others, main, mainAndOthers\n"), front)
    assert(merged.contains("title = \"Hello\""), merged)

  test("one case per line in the code, a list in the spec: each case found - a new one as a line of its own"):
    val ofCode =
      """enum DocId:
        |  case Contract
        |  case Profile // the usual one
        |  case `Request-A`
        |
        |object DocId:
        |  lazy val example = DocId.Contract
        |""".stripMargin
    def ofSpec(cases: String) =
      s"""enum DocId:
         |  case $cases
         |
         |object DocId:
         |  lazy val example = DocId.Contract
         |""".stripMargin
    assertEquals(ScalaMerge.merge(ofCode, ofSpec("Contract, Profile, `Request-A`")).text, ofCode)
    assertEquals(
      ScalaMerge.merge(ofCode, ofSpec("Contract, Profile, `Request-A`, Letter")).text,
      ofCode.replace("  case `Request-A`\n", "  case `Request-A`\n  case Letter\n")
    )
    // another enum of the file with a case of the same name in a list: its list stays one
    val two     = ofCode + "\nenum Kind:\n  case Contract, Other\n"
    val twoSpec = ofSpec("Contract, Profile, `Request-A`") + "\nenum Kind:\n  case Contract, Other\n"
    assertEquals(ScalaMerge.merge(two, twoSpec).text, two)
    // single cases and a list in the code: each stays what it is, a new case joins the list
    val mixed = ofCode.replace("  case `Request-A`\n", "  case `Request-A`\n  case Letter, Bill\n")
    assertEquals(ScalaMerge.merge(mixed, ofSpec("Contract, Profile, `Request-A`, Letter, Bill")).text, mixed)
    assertEquals(
      ScalaMerge.merge(mixed, ofSpec("Note, Contract, Profile, `Request-A`, Letter, Bill")).text,
      mixed.replace("case Letter, Bill", "case Note, Letter, Bill")
    )

  test("a note above an object whose body is merged stays"):
    val ofCode =
      """object Doc:
        |  // as the one before
        |  object Plain:
        |    lazy val example = Plain("x")
        |    def own = 1
        |  end Plain
        |end Doc
        |""".stripMargin
    val ofSpec =
      """object Doc:
        |  object Plain:
        |    lazy val example = Plain("y")
        |  end Plain
        |end Doc
        |""".stripMargin
    assertEquals(ScalaMerge.merge(ofCode, ofSpec).text, ofCode.replace("Plain(\"x\")", "Plain(\"y\")"))
end ScalaMergeTest

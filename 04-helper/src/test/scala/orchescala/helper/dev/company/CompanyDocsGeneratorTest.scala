package orchescala.helper.dev.company

import munit.FunSuite

class CompanyDocsGeneratorTest extends FunSuite:

  test("the update keeps the directory.conf of prepareDocs - only the legacy navigation files are removed"):
    val dir = os.temp.dir(prefix = "company-docs-")
    try
      val docsSrc    = dir / "00-docs" / "src" / "docs"
      val generated  = docsSrc / "directory.conf"
      val content    = "// auto generated - do not change!\nrelease.tag = \"2026-11\"\ncreated.day = \"18.12.2026\"\n"
      val navigation = docsSrc / "development" / "directory.conf"
      os.write(generated, content, createFolders = true)
      os.write(navigation, "laika.navigationOrder = []", createFolders = true)
      os.write(docsSrc / "style.css", "")
      // each `update` runs it
      (1 to 2).foreach: _ =>
        CompanyDocsGenerator("democompany", dir).generate
      assertEquals(os.read(generated), content)
      assert(!os.exists(navigation))
      assert(!os.exists(docsSrc / "style.css"))
    finally os.remove.all(dir)

end CompanyDocsGeneratorTest

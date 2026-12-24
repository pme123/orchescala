"""Tests of security.py - `python3 -m unittest -v test_security` in this directory. No trivy, no network."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import security
from security import (
    Finding,
    align,
    find_patches,
    findings_table,
    lowest_modules,
    raised_base_image,
    raised_table,
    read_modules,
    read_patches,
    resolved_libraries,
    scan,
    smallest_fix,
    updated_patches_file,
)


def module(libraries, depends_on=()):
    return {"artifact": "x", "dependsOn": list(depends_on), "libraries": dict(libraries)}


def scanner(*known):
    """A scan that knows: library, first version with a fix per major version."""

    def scan(modules):
        found = []
        for library, cve, fixed in known:
            for version in {m["libraries"][library] for m in modules.values() if library in m["libraries"]}:
                key = security.version_key(version)
                same = [f for f in fixed if security.version_key(f)[0] == key[0]]
                if not same or key < security.version_key(same[0]):
                    found.append(Finding(library, version, fixed, cve, "HIGH"))
        return found

    return scan


class BaseImage(unittest.TestCase):
    TEXT = '  val a = "1.0.0"\n  val baseImageVersion      = "1.0.9@sha256:old"\n  val b = "1.0.9"\n'

    @staticmethod
    def digest(tag):
        return f"sha256:of-{tag}"

    def test_raises_a_version_without_digest(self):
        text, version = raised_base_image('val baseImageVersion = "1.0.0"', ["1.0.1"], self.digest)
        self.assertEqual(text, 'val baseImageVersion = "1.0.1@sha256:of-1.0.1"')

    def test_computes_the_digest_of_the_manifest(self):
        with mock.patch("security.registry", return_value=(b"abc", {})):
            self.assertEqual(
                security.base_image_digest("1.0.0"),
                "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            )

    def test_takes_the_newest_version_and_changes_nothing_else(self):
        text, version = raised_base_image(self.TEXT, ["1.0.10", "1.0.2", "1.0.9", "latest", "1.1.0-rc1"], self.digest)
        self.assertEqual(version, "1.0.10@sha256:of-1.0.10")
        self.assertEqual(text, self.TEXT.replace("1.0.9@sha256:old", "1.0.10@sha256:of-1.0.10"))

    def test_never_goes_back(self):
        self.assertEqual(raised_base_image(self.TEXT, ["1.0.8", "1.0.9"], self.digest), (self.TEXT, None))

    def test_leaves_a_major_version_to_a_person(self):
        self.assertEqual(raised_base_image(self.TEXT, ["2.0.0"], self.digest), (self.TEXT, None))

    def test_reads_all_pages_of_the_registry(self):
        first = "https://ghcr.io/v2/pme123/orchescala-base-image/tags/list?n=1000"
        pages = {
            "https://ghcr.io/token?scope=repository:pme123/orchescala-base-image:pull": ({"token": "t"}, None),
            first: ({"tags": ["1.0.0"]}, '</v2/pme123/orchescala-base-image/tags/list?last=1.0.0&n=1000>; rel="next"'),
            first.replace("?", "?last=1.0.0&"): ({"tags": ["1.0.1"]}, None),
        }

        def urlopen(request, timeout):
            content, link = pages[request.full_url]
            response = mock.MagicMock(headers={"Link": link} if link else {})
            response.read.return_value = json.dumps(content).encode()
            response.__enter__.return_value = response
            return response

        with mock.patch("urllib.request.urlopen", urlopen):
            self.assertEqual(security.base_image_tags(), ["1.0.0", "1.0.1"])

    def test_fails_without_the_setting(self):
        with self.assertRaises(SystemExit):
            raised_base_image("val other = 1", ["1.0.0"], self.digest)


class Versions(unittest.TestCase):
    def test_takes_the_smallest_newer_version_of_the_same_major(self):
        self.assertEqual(smallest_fix("4.1.60.Final", ("4.2.17.Final", "4.1.137.Final")), "4.1.137.Final")
        self.assertEqual(smallest_fix("4.2.15.Final", ("4.2.16.Final", "4.1.136.Final")), "4.2.16.Final")
        self.assertEqual(smallest_fix("2.22.1", ("2.18.11", "2.21.7", "2.22.3")), "2.22.3")

    def test_compares_numbers_and_not_texts(self):
        self.assertEqual(smallest_fix("2.9.0", ("2.10.1",)), "2.10.1")
        self.assertIsNone(smallest_fix("2.10.0", ("2.9.5",)))
        self.assertIsNone(smallest_fix("1.5.0", ("1.5",)))

    def test_leaves_a_major_version_to_a_person(self):
        self.assertIsNone(smallest_fix("2.12.4", ("3.0.14",)))

    def test_ignores_versions_that_are_not_released(self):
        self.assertIsNone(smallest_fix("5.4.3", ("5.5-beta2",)))
        self.assertIsNone(smallest_fix("4.1.0", ("4.2.0.RC3", "4.2.0-M1")))
        self.assertEqual(smallest_fix("33.0.0-android", ("33.7.2-android",)), "33.7.2-android")

    def test_keeps_the_flavor(self):
        fixed = ("33.7.2-android", "33.7.2-jre")
        self.assertEqual(smallest_fix("33.4.0-jre", fixed), "33.7.2-jre")
        self.assertEqual(smallest_fix("33.4.0-android", fixed), "33.7.2-android")

    def test_leaves_a_version_without_a_number_to_a_person(self):
        self.assertIsNone(smallest_fix("r938", ("1.2.3",)))
        self.assertIsNone(smallest_fix("1.2.3", ("r938",)))

    def test_nothing_without_a_fix(self):
        self.assertIsNone(smallest_fix("1.0", ()))


class Scan(unittest.TestCase):
    """No finding must mean "nothing found", never "nothing understood"."""

    modules = {"engine": module({"a:x": "1.0.0", "b:y": "2"})}

    def scan(self, *packages, vulnerabilities=()):
        report = {"Results": [{"Packages": list(packages), "Vulnerabilities": list(vulnerabilities)}]}
        with mock.patch.object(security, "run", return_value=json.dumps(report)):
            return scan(self.modules)

    def test_reads_the_findings(self):
        found = {"PkgName": "a:x", "InstalledVersion": "1.0.0", "VulnerabilityID": "CVE-1", "Severity": "HIGH"}
        self.assertEqual(
            self.scan({}, {}, vulnerabilities=[{**found, "FixedVersion": "1.0.5, 2.0.0"}, found]),
            [Finding("a:x", "1.0.0", ("1.0.5", "2.0.0"), "CVE-1", "HIGH"), Finding("a:x", "1.0.0", (), "CVE-1", "HIGH")],
        )

    def test_fails_if_a_library_was_not_read(self):
        with self.assertRaisesRegex(SystemExit, "read 1 of 2 libraries"):
            self.scan({})

    def test_reads_only_the_modules_of_the_jvm(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(SystemExit, "No modules"):
                read_modules(Path(tmp))
            for name, platform in (("engine", "jvm"), ("client", "sjs1")):
                data = {"module": name, "artifact": name, "platform": platform, "dependsOn": [], "libraries": ["a:x:1"]}
                (Path(tmp) / f"{name}.json").write_text(json.dumps(data))
            self.assertEqual(
                read_modules(Path(tmp)), {"engine": {"artifact": "engine", "dependsOn": [], "libraries": {"a:x": "1"}}}
            )

    def test_reads_the_libraries_of_a_release(self):
        text = "a:x:1.0.0:default\nio.github.pme123:orchescala-domain_3:0.12.0:default\n"
        self.assertEqual(resolved_libraries(text), {"a:x": "1.0.0"})


class Patches(unittest.TestCase):
    def test_raises_a_library_only_where_it_comes_in(self):
        modules = {
            "engine": module({"a:x": "1.0.0"}),
            "worker": module({"a:x": "1.0.0"}, ["engine"]),
            "gateway": module({"a:x": "1.0.0"}, ["worker"]),
            "helper": module({"a:x": "1.0.0"}),
        }
        self.assertEqual(lowest_modules(modules, "a:x", "1.0.0"), ["engine", "helper"])
        patches = find_patches(modules, scanner(("a:x", "CVE-1", ("1.0.5",))))
        self.assertEqual(patches, {("engine", "a:x"): ("1.0.5", ["CVE-1"]), ("helper", "a:x"): ("1.0.5", ["CVE-1"])})

    def test_another_version_in_a_dependent_module_is_raised_there(self):
        modules = {
            "engine": module({"a:x": "4.1.1"}),
            "worker": module({"a:x": "4.2.1"}, ["engine"]),
        }
        patches = find_patches(modules, scanner(("a:x", "CVE-1", ("4.2.9",))))
        self.assertEqual({key: version for key, (version, _) in patches.items()},
                         {("engine", "a:x"): "4.2.9", ("worker", "a:x"): "4.2.9"})

    def test_raises_the_libraries_released_together(self):
        modules = {"engine": module({"n:codec": "4.1.1", "n:handler": "4.1.1", "n:native": "2.0.1", "o:y": "4.1.1"})}
        patches = find_patches(modules, scanner(("n:codec", "CVE-1", ("4.1.9",))))
        self.assertEqual(patches, {("engine", "n:codec"): ("4.1.9", ["CVE-1"]), ("engine", "n:handler"): ("4.1.9", [])})

    def test_takes_the_highest_of_several_fixes(self):
        modules = {"engine": module({"a:x": "1.0.0"})}
        scan = scanner(("a:x", "CVE-1", ("1.0.5",)), ("a:x", "CVE-2", ("1.0.7",)), ("a:x", "CVE-3", ("1.0.6",)))
        self.assertEqual(find_patches(modules, scan), {("engine", "a:x"): ("1.0.7", ["CVE-1", "CVE-2", "CVE-3"])})

    def test_scans_the_raised_version_again(self):
        def scan(modules):
            version = modules["engine"]["libraries"]["a:x"]
            fixes = {"1.0.0": ("CVE-1", "1.1.0"), "1.1.0": ("CVE-2", "1.1.1")}
            return [Finding("a:x", version, (fixes[version][1],), fixes[version][0], "HIGH")] if version in fixes else []

        patches = find_patches({"engine": module({"a:x": "1.0.0"})}, scan)
        self.assertEqual(patches, {("engine", "a:x"): ("1.1.1", ["CVE-1", "CVE-2"])})

    def test_nothing_to_patch(self):
        self.assertEqual(find_patches({"engine": module({"a:x": "1.0.0"})}, scanner()), {})


class Align(unittest.TestCase):
    PATCHES = [("engine", "n:codec", "4.1.137"), ("engine", "n:http", "4.1.137"), ("engine", "o:y", "1.0")]

    def test_raises_what_stays_behind_in_a_dependent_module(self):
        # n:codec came to worker only by our patch in engine - the rest is raised by another library
        modules = {
            "engine": module({"n:codec": "4.1.137", "n:http": "4.1.137", "o:y": "1.0"}),
            "worker": module({"n:codec": "4.1.137", "n:http": "4.2.18", "o:y": "1.0"}, ["engine"]),
            "gateway": module({"n:codec": "4.1.137", "n:http": "4.2.18", "o:y": "1.0"}, ["worker"]),
        }
        self.assertEqual(align(modules, self.PATCHES), {("worker", "n:codec"): ("4.2.18", [])})
        self.assertEqual(modules["gateway"]["libraries"]["n:codec"], "4.2.18")

    def test_leaves_modules_alone_that_do_not_get_the_patch(self):
        modules = {
            "engine": module({"n:codec": "4.1.137", "n:http": "4.1.137"}),
            "other": module({"n:codec": "4.1.1", "n:http": "4.2.18"}),
        }
        self.assertEqual(align(modules, self.PATCHES), {})


class PatchesFile(unittest.TestCase):
    TEXT = "# header\nengine  a:x:1.0.5  # CVE-1\nhelper  b:y:2.0.0  # by hand\n"

    def test_replaces_a_line_and_adds_the_new_ones(self):
        text = updated_patches_file(
            self.TEXT,
            {
                ("engine", "a:x"): ("1.0.7", ["CVE-9"]),
                ("helper", "b:y"): ("2.0.1", []),
                ("api", "c:z"): ("3.0.1", []),
                ("engine", "a:w"): ("1.0.7", []),
            },
        )
        self.assertEqual(
            [" ".join(line.split()) for line in text.splitlines()],
            [
                "# header",
                "engine a:x:1.0.7 # CVE-1, CVE-9",
                "engine a:w:1.0.7 # together with its group",
                "helper b:y:2.0.1 # by hand",
                "api c:z:3.0.1 # together with its group",
            ],
        )

    def test_reads_the_lines(self):
        self.assertEqual(read_patches(self.TEXT), [("engine", "a:x", "1.0.5"), ("helper", "b:y", "2.0.0")])

    def test_keeps_the_file_without_patches(self):
        self.assertEqual(updated_patches_file(self.TEXT, {}), self.TEXT)


class Report(unittest.TestCase):
    def test_shows_what_changed_the_fixes_first(self):
        before = {"engine": module({"a:a": "1", "a:x": "1.0.0", "b:y": "2"})}
        after = {"engine": module({"a:a": "2", "a:x": "1.0.5", "b:y": "2", "c:z": "3"})}
        rows = raised_table(before, after, scanner(("a:x", "CVE-1", ("1.0.5",)))).splitlines()[2:]
        self.assertEqual(
            rows,
            [
                "| `a:x` | 1.0.0 | 1.0.5 | engine | [CVE-1](https://nvd.nist.gov/vuln/detail/CVE-1) HIGH |",
                "| `a:a` | 1 | 2 | engine |  |",
                "| `c:z` | - | 3 | engine |  |",
            ],
        )

    def test_shows_the_module_that_brings_a_library_in(self):
        modules = {
            "engine": module({"a:x": "1.0.0"}),
            "worker": module({"a:x": "1.0.0"}, ["engine"]),
            "helper": module({"b:y": "2"}),
        }
        findings = [Finding("a:x", "1.0.0", ("1.0.5",), "CVE-1", "HIGH"), Finding("b:y", "2", (), "CVE-2", "CRITICAL")]
        self.assertEqual(
            findings_table(findings, modules).splitlines()[2:],
            [
                "| `b:y` | 2 | - | helper | [CVE-2](https://nvd.nist.gov/vuln/detail/CVE-2) CRITICAL |",
                "| `a:x` | 1.0.0 | 1.0.5 | engine | [CVE-1](https://nvd.nist.gov/vuln/detail/CVE-1) HIGH |",
            ],
        )


if __name__ == "__main__":
    unittest.main()
